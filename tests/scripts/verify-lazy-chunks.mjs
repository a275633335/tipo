import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// 校验生产构建产物中 CodeMirror 6、KaTeX、Mermaid、refractor 未进入首屏同步加载闭包。
// 运行前提：已执行 npm run build（生成 dist/.vite/manifest.json）。

const root = process.cwd();
const manifestPath = join(root, 'dist/.vite/manifest.json');
if (!existsSync(manifestPath)) {
  console.error('未找到 dist/.vite/manifest.json，请先运行 npm run build');
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const entry = manifest['index.html'];
if (!entry) {
  console.error('manifest 中缺少 index.html 入口');
  process.exit(1);
}

// 收集入口及其所有静态 imports 闭包（非 dynamicImports）
const closureKeys = new Set();
const queue = ['index.html'];
while (queue.length) {
  const key = queue.pop();
  if (closureKeys.has(key)) continue;
  closureKeys.add(key);
  const item = manifest[key];
  for (const imp of item?.imports ?? []) queue.push(imp);
}

const closureFiles = new Set();
for (const key of closureKeys) {
  const file = manifest[key]?.file;
  if (file) closureFiles.add(file);
}

// 找出各重型模块对应的 chunk 文件
const lazyChecks = [
  { label: 'CodeMirror 6 源码模式模块', keyPattern: /source\/sourceEditor\.ts$/ },
  { label: 'CodeMirror chunk 文件名', filePattern: /codemirror|sourceEditor/i },
  { label: 'KaTeX', filePattern: /katex/i, onlyJs: true },
  { label: 'Mermaid 核心 chunk', filePattern: /^assets\/(mermaid|dist)-/i, srcIncludes: 'node_modules/mermaid/dist/mermaid.core' },
  { label: 'refractor 语法高亮引擎', srcIncludes: 'node_modules/refractor' },
];

const failures = [];
for (const check of lazyChecks) {
  for (const [key, item] of Object.entries(manifest)) {
    const matchesSrc = check.keyPattern && check.keyPattern.test(key);
    const matchesFile = check.filePattern && item.file && check.filePattern.test(item.file) && (!check.srcIncludes || key.includes(check.srcIncludes));
    const matchesOnlySrc = !check.keyPattern && !check.filePattern && check.srcIncludes && key.includes(check.srcIncludes);
    if ((matchesSrc || matchesFile || matchesOnlySrc) && item.file) {
      if (closureFiles.has(item.file)) {
        failures.push(`${check.label} 被静态首屏加载：${item.file} (key: ${key})`);
      }
    }
  }
}

// 同时检查 dist/index.html 不 preload 重型异步 chunk
const html = readFileSync(join(root, 'dist/index.html'), 'utf8');
const modulePreloads = Array.from(html.matchAll(/rel="modulepreload"[^>]*href="([^"]+)"/g)).map((m) => m[1]);
const heavyPreloads = modulePreloads.filter((href) => /codemirror|katex|mermaid|sourceEditor/i.test(href));
if (heavyPreloads.length > 0) {
  failures.push(`index.html 预加载了重型延迟模块：${heavyPreloads.join(', ')}`);
}

// 首屏 JS 体积统计（未压缩字节）
let initialJsBytes = 0;
for (const file of closureFiles) {
  if (file.endsWith('.js')) {
    initialJsBytes += readFileSync(join(root, 'dist', file)).length;
  }
}

if (failures.length > 0) {
  console.error('按需加载分包检查未通过：\n' + failures.map((f) => '  - ' + f).join('\n'));
  process.exit(1);
}

console.log(JSON.stringify({
  ok: true,
  initialSyncChunkCount: closureFiles.size,
  initialSyncJsBytes: initialJsBytes,
  initialSyncJsKb: +(initialJsBytes / 1024).toFixed(1),
  modulePreloadCount: modulePreloads.length,
  initialEntryDynamicImports: (entry.dynamicImports ?? []).map((k) => manifest[k]?.file ?? k),
}, null, 2));
