import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open, save } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import type { AppBridge } from './bridge';
import { normalizeIpcError } from './bridge';
import type { FileFingerprint, ReadFileResult, RecoveryDraft } from '../types/document';
import type { DraftPayload, WriteRequest } from '../document/saveCoordinator';

function wrapUnlisten(promise: Promise<UnlistenFn>): Promise<() => void> {
  return promise.then((unlisten) => () => unlisten());
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as unknown as Record<string, unknown>).__TAURI_INTERNALS__);
}

export function createTauriBridge(): AppBridge {
  return {
    isDesktop: true,
    async readFile(path) {
      try {
        return await invoke<ReadFileResult>('cmd_read_markdown_file', { path });
      } catch (err) {
        throw normalizeIpcError(err);
      }
    },
    async writeFile(req: WriteRequest) {
      try {
        return await invoke('cmd_write_markdown_file', {
          path: req.path,
          text: req.text,
          bom: req.bom,
          eol: req.eol,
          preferredEol: req.preferredEol,
          expected: req.expected,
          force: req.force,
        });
      } catch (err) {
        throw normalizeIpcError(err);
      }
    },
    async checkFingerprint(path) {
      return invoke<FileFingerprint | null>('cmd_check_file_fingerprint', { path });
    },
    async saveDraft(draft: DraftPayload) {
      await invoke('cmd_save_recovery_draft', { draft: { ...draft, updatedAtMs: Date.now() } });
    },
    async listDrafts() {
      return invoke<RecoveryDraft[]>('cmd_list_recovery_drafts');
    },
    async deleteDraft(id: string) {
      await invoke('cmd_delete_recovery_draft', { id });
    },
    async saveImage(docPath: string, data: Uint8Array, ext: string) {
      return invoke<string>('cmd_save_pasted_image', {
        docPath,
        data: Array.from(data),
        ext,
      });
    },
    async pickOpenPath() {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
      });
      return typeof selected === 'string' ? selected : null;
    },
    async pickSavePath(defaultName?: string) {
      const selected = await save({
        defaultPath: defaultName ?? '未命名.md',
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      return selected;
    },
    async openExternal(url: string) {
      await openUrl(url);
    },
    async setWindowTitle(title: string) {
      await invoke('cmd_set_window_title', { title });
    },
    async setImageRoot(path: string | null) {
      await invoke('cmd_set_image_root_dir', { path });
    },
    async drainPendingOpen() {
      return invoke<string[]>('cmd_drain_pending_open_files');
    },
    async confirmCloseWindow() {
      await invoke('cmd_confirm_close');
    },
    onMenuAction(handler) {
      return wrapUnlisten(listen<string>('menu-action', (e) => handler(e.payload)));
    },
    onOpenFilesPending(handler) {
      return wrapUnlisten(listen('open-files-pending', () => handler()));
    },
    onCloseRequested(handler) {
      return wrapUnlisten(listen('app-close-requested', () => handler()));
    },
    onDragDropPaths(handler) {
      const win = getCurrentWindow();
      return wrapUnlisten(
        win.onDragDropEvent((event) => {
          if (event.payload.type === 'drop') {
            handler(event.payload.paths);
          }
        }),
      );
    },
  };
}
