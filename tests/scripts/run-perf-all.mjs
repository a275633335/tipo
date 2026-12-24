import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// 一键完整复现性能测量与最终默认交付包：默认 Release 打包 → 探针构建与测量 → 恢复干净默认产物。
const root = process.cwd();

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: root, stdio: 'inherit', ...opts });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} exited with ${code}`))));
  });
}

function sh(cmd) {
  execSync(cmd, { cwd: root, stdio: 'inherit', shell: '/bin/zsh' });
}

function ensureCargoPath() {
  const extra = '/opt/homebrew/opt/rustup/bin';
  if (!process.env.PATH.includes(extra) && fs.existsSync(extra)) {
    process.env.PATH = `${extra}:${process.env.PATH}`;
  }
}

async function main() {
  ensureCargoPath();
  const releaseBin = path.join(root, 'src-tauri/target/release/markdown-editor');
  const defaultBinCopy = '/tmp/md-editor-default-release-bin';

  console.log('=== [1/5] 构建干净默认 Release .app / .dmg ===');
  sh('npm run tauri build -- --bundles app,dmg');
  fs.copyFileSync(releaseBin, defaultBinCopy);
  fs.chmodSync(defaultBinCopy, 0o755);

  console.log('=== [2/5] 构建测试专用 dist-perf 与探针 Release 二进制 ===');
  await run('npx', ['vite', 'build', '--outDir', 'dist-perf', '--emptyOutDir'], {
    env: { ...process.env, VITE_PERF_PROBE: '1' },
  });
  await new Promise((resolve, reject) => {
    const p = spawn('cargo', ['build', '--release', '--features', 'tauri/custom-protocol,perf-probe'], {
      cwd: path.join(root, 'src-tauri'),
      stdio: 'inherit',
      env: { ...process.env, TAURI_CONFIG: '{"build":{"frontendDist":"../dist-perf"}}' },
    });
    p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`cargo probe build failed ${c}`))));
  });

  try {
    console.log('=== [3/5] 运行性能测量（安静机器自动执行） ===');
    await run('node', ['tests/scripts/perf-measure.mjs'], {
      env: { ...process.env, DEFAULT_RELEASE_BIN: defaultBinCopy },
    });
  } finally {
    console.log('=== [4/5] 清理测试专用构建并恢复干净默认 dist 与 release 二进制 ===');
    fs.rmSync(path.join(root, 'dist-perf'), { recursive: true, force: true });
    sh('npm run build');
    await run('cargo', ['build', '--release', '--features', 'tauri/custom-protocol'], {
      cwd: path.join(root, 'src-tauri'),
    });
    sh('npm run verify:chunks');
  }

  console.log('=== [5/5] 完成 ===');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
