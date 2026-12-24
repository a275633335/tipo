import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { writePerfReport } from './render-perf-report.mjs';

// 按规范第 6 节实测性能指标；所有数字来自真实进程与页面计时，失败或超时如实写入报告。
// 前置：
//   1) npm run tauri build -- --bundles app,dmg（默认 Release 特性，用于安装包体积与 .dmg 交付物）
//   2) cargo build --release --features perf-probe（在 target/release 生成带探针的 Release 二进制，仅用于自动读取页面内计时）

const root = process.cwd();
const releaseBin = path.join(root, 'src-tauri/target/release/markdown-editor');
const defaultBin = process.env.DEFAULT_RELEASE_BIN || releaseBin;
const bundleDir = path.join(root, 'src-tauri/target/release/bundle');
const workDir = '/tmp/md-editor-perf';
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(path.join(root, 'docs/reports'), { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function percentile(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const idx = (s.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

function stats(arr) {
  const valid = arr.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (!valid.length) return { n: 0 };
  const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
  return {
    n: valid.length,
    min: +Math.min(...valid).toFixed(2),
    p50: +percentile(valid, 0.5).toFixed(2),
    p95: +percentile(valid, 0.95).toFixed(2),
    max: +Math.max(...valid).toFixed(2),
    mean: +mean.toFixed(2),
  };
}

function dirLogicalBytes(p) {
  const st = fs.statSync(p);
  if (st.isFile()) return st.size;
  let sum = 0;
  for (const name of fs.readdirSync(p)) {
    sum += dirLogicalBytes(path.join(p, name));
  }
  return sum;
}

function sh(cmd) {
  try {
    return execSync(cmd, { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function webkitPids() {
  const out = sh('ps -axo pid=,comm=');
  const pids = [];
  for (const line of out.split('\n')) {
    if (/com\.apple\.WebKit\.(WebContent|Networking|GPU)/.test(line)) {
      const pid = parseInt(line.trim().split(/\s+/)[0], 10);
      if (Number.isFinite(pid)) pids.push(pid);
    }
  }
  return pids;
}

function rssKb(pid) {
  const s = sh(`ps -o rss= -p ${pid}`).trim();
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : 0;
}

function footprintSummary(pids) {
  let totalBytes = 0;
  let okCount = 0;
  const parseSize = (valStr, unitStr) => {
    const val = parseFloat(valStr);
    const u = (unitStr || 'B').toUpperCase();
    return val * (u.startsWith('G') ? 1024 ** 3 : u.startsWith('M') ? 1024 ** 2 : u.startsWith('K') ? 1024 : 1);
  };
  for (const pid of pids) {
    const vm = sh(`vmmap -summary ${pid} 2>/dev/null`);
    let m = vm.match(/Physical footprint:\s+([\d.]+)\s*(K|M|G)?B?/i);
    if (m) {
      totalBytes += parseSize(m[1], m[2]);
      okCount++;
      continue;
    }
    const fp = sh(`/usr/bin/footprint -p ${pid} 2>/dev/null`);
    m = fp.match(/Footprint:\s+([\d.]+)\s*(K|M|G)?B?/i);
    if (m) {
      totalBytes += parseSize(m[1], m[2]);
      okCount++;
    }
  }
  return { measuredProcesses: okCount, totalMiB: okCount ? +(totalBytes / 1024 ** 2).toFixed(1) : null };
}

async function waitFile(file, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fs.existsSync(file)) {
      const txt = fs.readFileSync(file, 'utf8');
      try {
        return JSON.parse(txt);
      } catch {
        // 继续等待完整写入
      }
    }
    await sleep(4);
  }
  throw new Error(`等待文件超时：${file}`);
}

function spawnProbe(args, extraEnv) {
  return spawn(releaseBin, args, {
    cwd: root,
    stdio: 'ignore',
    env: { ...process.env, ...extraEnv },
  });
}

async function waitExit(child, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      resolve(code);
    };
    child.once('exit', (code) => finish(code));
    setTimeout(() => {
      if (!done) {
        try { child.kill('SIGKILL'); } catch {}
        finish('timeout-killed');
      }
    }, timeoutMs);
  });
}

function makeCorpusFiles() {
  const line = '这是用于模拟纯文本文档的普通一行内容 with English words 0123456789 标点符号，不包含 Markdown 特殊语法结构。';
  let text100k = '# 100KB 普通 Markdown 基准文档\n\n';
  let n = 0;
  while (Buffer.byteLength(text100k, 'utf8') < 100 * 1024) {
    if (n % 12 === 0) text100k += `\n## 第 ${Math.floor(n / 12) + 1} 节标题\n\n`;
    text100k += `${line}（第 ${++n} 段）\n\n`;
  }
  let text1m = '';
  let m = 0;
  while (Buffer.byteLength(text1m, 'utf8') < 1024 * 1024) {
    text1m += `${line}（行 ${++m}）\n`;
  }
  const p100k = path.join(workDir, 'plain-100kb.txt.md');
  const p1m = path.join(workDir, 'plain-1mb.txt.md');
  fs.writeFileSync(p100k, text100k);
  fs.writeFileSync(p1m, text1m);

  const smallSeed = path.join(workDir, 'seed.md');
  const seedMd = ['# 启动基准文档', '', '普通段落文字，用于独立进程冷启动到可编辑测量。', '', '## 小节', '', '- 列表项一', '- 列表项二', ''].join('\n');
  fs.writeFileSync(smallSeed, seedMd);

  return {
    p100k,
    p1m,
    smallSeed,
    size100k: fs.statSync(p100k).size,
    size1m: fs.statSync(p1m).size,
  };
}

async function measureBundles() {
  const macosDir = path.join(bundleDir, 'macos');
  const dmgDir = path.join(bundleDir, 'dmg');
  const apps = fs.existsSync(macosDir) ? fs.readdirSync(macosDir).filter((n) => n.endsWith('.app')) : [];
  const dmgs = fs.existsSync(dmgDir) ? fs.readdirSync(dmgDir).filter((n) => n.endsWith('.dmg')) : [];
  const result = { apps: [], dmgs: [] };
  for (const a of apps) {
    const p = path.join(macosDir, a);
    const bytes = dirLogicalBytes(p);
    const binPath = path.join(p, 'Contents/MacOS/markdown-editor');
    result.apps.push({
      name: a,
      path: p,
      logicalBytes: bytes,
      mib: +(bytes / 1024 ** 2).toFixed(2),
      mainBinaryBytes: fs.existsSync(binPath) ? fs.statSync(binPath).size : null,
    });
  }
  for (const d of dmgs) {
    const p = path.join(dmgDir, d);
    const bytes = fs.statSync(p).size;
    result.dmgs.push({
      name: d,
      path: p,
      bytes,
      mbDecimal: +(bytes / 1_000_000).toFixed(2),
      mib: +(bytes / 1024 ** 2).toFixed(2),
    });
  }
  return result;
}

function roundFloats(v) {
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Math.round(v * 100) / 100;
  if (Array.isArray(v)) return v.map(roundFloats);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, val] of Object.entries(v)) o[k] = roundFloats(val);
    return o;
  }
  return v;
}

async function main() {
  const env = {
    measuredAt: new Date().toISOString(),
    chip: sh('sysctl -n machdep.cpu.brand_string'),
    model: sh('sysctl -n hw.model'),
    memoryBytes: Number(sh('sysctl -n hw.memsize')) || null,
    macosVersion: sh('sw_vers -productVersion'),
    macosBuild: sh('sw_vers -buildVersion'),
    safariVersion: sh("defaults read /Applications/Safari.app/Contents/Info CFBundleShortVersionString 2>/dev/null"),
    node: process.version,
    profile: 'Cargo release: opt-level="s", lto=true, codegen-units=1, strip=true, panic="abort"',
    binaryNote: '安装包体积与空闲内存取自默认特性打包出的二进制；计时样本使用同 Release profile 开启 tauri/custom-protocol,perf-probe 并链接测试专用 dist-perf 前端构建（探针通过 127.0.0.1 临时端口 Image GET 导出 performance.now() 计时）。',
  };

  const corpus = makeCorpusFiles();
  const bundles = await measureBundles();

  // 1. 冷启动 20 次独立进程（记录 OS 页缓存条件）
  console.log('[perf] 冷启动 20 次独立进程测量…');
  const coldRuns = [];
  for (let i = 0; i < 20; i++) {
    const outJson = path.join(workDir, `startup-${i}.json`);
    fs.rmSync(outJson, { force: true });
    fs.rmSync(outJson.replace(/\.json$/, '.json.partial'), { force: true });
    const t0 = performance.now();
    const child = spawnProbe([corpus.smallSeed], {
      MD_PERF_JSON: outJson,
      MD_PERF_MODE: 'startup',
      MD_PERF_EXIT: '1',
    });
    let data = null;
    let wallSpawnToJsonMs = null;
    try {
      data = await waitFile(outJson, 15000);
      wallSpawnToJsonMs = performance.now() - t0;
    } catch (err) {
      wallSpawnToJsonMs = performance.now() - t0;
      data = { error: String(err) };
    }
    const exitCode = await waitExit(child, 10000);
    coldRuns.push({
      run: i + 1,
      wallSpawnToReadyJsonMs: +wallSpawnToJsonMs.toFixed(2),
      domNavigationToEditableMs: data.domNavigationToEditableMs != null ? +data.domNavigationToEditableMs.toFixed(2) : null,
      exitCode,
      error: data.error ?? null,
    });
    console.log(`  run ${i + 1}: wall=${coldRuns[i].wallSpawnToReadyJsonMs} ms, dom=${coldRuns[i].domNavigationToEditableMs} ms, exit=${exitCode}`);
  }

  // 2. 空闲内存 5 次独立测量（应用主进程 + 本次启动新增的 WebKit 进程）
  console.log('[perf] 空闲内存 5 次独立测量…');
  const memRuns = [];
  for (let i = 0; i < 5; i++) {
    await sleep(1200);
    const beforeWk = new Set(webkitPids());
    const outJson = path.join(workDir, `idle-${i}.json`);
    fs.rmSync(outJson, { force: true });
    // 空闲内存直接测量未开启 perf-probe 的默认 Release 二进制，不做任何页面计时注入
    const child = spawn(defaultBin, [corpus.smallSeed], { cwd: root, stdio: 'ignore', env: { ...process.env } });
    try {
      await sleep(6500);
      const afterWk = webkitPids();
      const newWkPids = afterWk.filter((p) => !beforeWk.has(p));
      const mainRssKb = rssKb(child.pid);
      const wkRssKb = newWkPids.reduce((s, p) => s + rssKb(p), 0);
      const allPids = [child.pid, ...newWkPids];
      const fp = footprintSummary(allPids);
      memRuns.push({
        run: i + 1,
        mainPid: child.pid,
        mainProcessRssMiB: +(mainRssKb / 1024).toFixed(2),
        attributedWebKitPidCount: newWkPids.length,
        webKitProcessesRssMiB: +(wkRssKb / 1024).toFixed(2),
        totalRssSumMiB: +((mainRssKb + wkRssKb) / 1024).toFixed(2),
        footprint: fp,
      });
      console.log(`  mem run ${i + 1}: main RSS=${(mainRssKb / 1024).toFixed(1)} MiB, WK(${newWkPids.length}) RSS=${(wkRssKb / 1024).toFixed(1)} MiB, total RSS=${((mainRssKb + wkRssKb) / 1024).toFixed(1)} MiB, footprint=${JSON.stringify(fp)}`);
    } catch (err) {
      memRuns.push({ run: i + 1, error: String(err) });
    } finally {
      try { child.kill('SIGKILL'); } catch {}
      try { execSync(`pkill -P ${child.pid} 2>/dev/null || true`); } catch {}
    }
  }

  // 3. 交互 / 100KB / 1MB / 大纲基准
  console.log('[perf] 100KB 输入延迟、大纲更新与 1MB 打开测量…');
  const benchJson = path.join(workDir, 'bench.json');
  fs.rmSync(benchJson, { force: true });
  const benchChild = spawnProbe([corpus.smallSeed], {
    MD_PERF_JSON: benchJson,
    MD_PERF_MODE: 'bench',
    MD_PERF_EXIT: '1',
    MD_PERF_100K: corpus.p100k,
    MD_PERF_1M: corpus.p1m,
  });
  let bench = null;
  try {
    bench = await waitFile(benchJson, 120000);
  } catch (err) {
    bench = { fatal: String(err) };
  }
  await waitExit(benchChild, 20000);

  // 4. 1MB 纯文本独立冷进程打开测量（规范要求“独立测量打开与编辑就绪”）
  console.log('[perf] 1MB 纯文本 5 次独立冷进程打开测量…');
  const open1mColdRuns = [];
  for (let i = 0; i < 5; i++) {
    const outJson = path.join(workDir, `open1m-cold-${i}.json`);
    fs.rmSync(outJson, { force: true });
    const child = spawnProbe([corpus.p1m], {
      MD_PERF_JSON: outJson,
      MD_PERF_MODE: 'startup',
      MD_PERF_EXIT: '1',
      MD_PERF_EXPECT_FILE: corpus.p1m,
    });
    try {
      const data = await waitFile(outJson, 45000);
      open1mColdRuns.push({
        run: i + 1,
        navigationToBlankEditableMs: data.domNavigationToEditableMs,
        navigationTo1mFileOpenAndEditableMs: data.domNavigationToTargetFileOpenMs ?? null,
        deferredSafetyAuditDurationMs: data.safetyAuditDurationMs ?? null,
      });
    } catch (err) {
      open1mColdRuns.push({ run: i + 1, error: String(err) });
    }
    await waitExit(child, 10000);
  }
  const open1mColdStats = stats(open1mColdRuns.map((r) => r.navigationTo1mFileOpenAndEditableMs));
  console.log('  1MB 独立冷进程 stats:', JSON.stringify(open1mColdStats));

  const coldWall = stats(coldRuns.map((r) => r.wallSpawnToReadyJsonMs));
  const coldDom = stats(coldRuns.map((r) => r.domNavigationToEditableMs));
  const totalRssArr = memRuns.map((r) => r.totalRssSumMiB).filter((x) => typeof x === 'number');
  const mainRssArr = memRuns.map((r) => r.mainProcessRssMiB).filter((x) => typeof x === 'number');

  const summary = {
    coldStartWallSpawnToReady: coldWall,
    coldStartDomNavigationToEditable: coldDom,
    open1mIndependentColdProcess: open1mColdStats,
    open1mIndependentColdRuns: open1mColdRuns,
    idleMemoryTotalRssMedianMiB: totalRssArr.length ? +percentile(totalRssArr, 0.5).toFixed(2) : null,
    idleMemoryMainOnlyRssMedianMiB: mainRssArr.length ? +percentile(mainRssArr, 0.5).toFixed(2) : null,
    idleMemoryFootprintMedianMiB: (() => {
      const arr = memRuns.map((r) => r.footprint?.totalMiB).filter((x) => typeof x === 'number');
      return arr.length ? +percentile(arr, 0.5).toFixed(1) : null;
    })(),
    idleMemoryFootprintRange: (() => {
      const vals = memRuns.map((r) => r.footprint?.totalMiB).filter((x) => typeof x === 'number');
      return vals.length ? { min: Math.min(...vals), max: Math.max(...vals) } : null;
    })(),
    idleMemoryFootprintNote: 'footprint 若在 macOS TCC 下不可读则为 measuredProcesses=0',
    bundle: bundles,
    bench,
  };

  const targets = {
    coldStartWallP50Le1000: coldWall.p50 != null ? coldWall.p50 <= 1000 : false,
    coldStartWallP95Le1500: coldWall.p95 != null ? coldWall.p95 <= 1500 : false,
    coldStartDomP50Le1000: coldDom.p50 != null ? coldDom.p50 <= 1000 : false,
    coldStartDomP95Le1500: coldDom.p95 != null ? coldDom.p95 <= 1500 : false,
    dmgLe10MB: bundles.dmgs.length > 0 ? bundles.dmgs.every((d) => d.mbDecimal <= 10) : false,
    appLe10MB: bundles.apps.length > 0 ? bundles.apps.every((a) => a.mib <= 10) : false,
    idleTotalRssLe120MiB: summary.idleMemoryTotalRssMedianMiB != null ? summary.idleMemoryTotalRssMedianMiB <= 120 : false,
    idleTotalFootprintLe120MiB: summary.idleMemoryFootprintMedianMiB != null ? summary.idleMemoryFootprintMedianMiB <= 120 : false,
    input100kPaintP95Le50: bench?.input100k?.inputToPaintP95Ms != null ? bench.input100k.inputToPaintP95Ms <= 50 : false,
    open1mLe2000InSession: bench?.open1m?.openAndEditableMs != null ? bench.open1m.openAndEditableMs <= 2000 : false,
    open1mIndependentColdP95Le2000: open1mColdStats.p95 != null ? open1mColdStats.p95 <= 2000 : false,
    outlineP95Le200: bench?.outlineUpdate?.p95Ms != null ? bench.outlineUpdate.p95Ms <= 200 : false,
  };

  const full = { environment: env, corpus: { size100k: corpus.size100k, size1m: corpus.size1m }, summary, targets };
  fs.writeFileSync(path.join(root, 'docs/reports/perf-results.json'), JSON.stringify(roundFloats(full), null, 2));
  console.log('[perf] 完成，写入 docs/reports/perf-results.json');

  writePerfReport(root, roundFloats(full));
}

main().catch((err) => {
  console.error('[perf] 脚本失败：', err);
  process.exit(1);
});
