import './styles/tokens.css';
import './styles/base.css';
import './styles/typography.css';

import { AppController } from './app/controller';
import { createTauriBridge, isTauriRuntime } from './app/tauriBridge';

async function bootstrap(): Promise<void> {
  const root = document.getElementById('app') ?? document.body;

  if (!isTauriRuntime()) {
    // 本产品是纯桌面应用：非 Tauri 运行环境中不伪造文件能力
    root.innerHTML = `
      <div class="no-bridge-notice">
        <strong>Markdown Editor 桌面版</strong>
        当前页面未连接到桌面文件系统。请使用 <code>npm run tauri dev</code> 启动桌面应用，或构建后打开安装包。
      </div>
    `;
    return;
  }

  const controller = new AppController(root, { bridge: createTauriBridge() });
  await controller.start();
  (window as unknown as Record<string, unknown>).__mdStartupReadyMs = performance.now();
  if (import.meta.env.DEV || import.meta.env.VITE_PERF_PROBE === '1') {
    (window as unknown as Record<string, unknown>).__markdownEditorApp = controller;
  }
}

void bootstrap();
