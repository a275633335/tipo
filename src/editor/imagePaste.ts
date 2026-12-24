import type { MilkdownPlugin } from '@milkdown/ctx';
import { Plugin } from '@milkdown/prose/state';
import type { EditorView } from '@milkdown/prose/view';
import { $prose } from '@milkdown/utils';

export type ImagePasteHandler = (data: Uint8Array, ext: string) => Promise<string | null>;

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
};

async function processImageFile(
  file: File,
  view: EditorView,
  handler: ImagePasteHandler,
  onError: (err: unknown) => void,
): Promise<void> {
  try {
    const ext = MIME_EXT[file.type.toLowerCase()]
      ?? (file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : 'png');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const relPath = await handler(bytes, ext);
    if (!relPath || view.isDestroyed) return;
    const imageType = view.state.schema.nodes.image;
    if (!imageType) return;
    const node = imageType.create({ src: relPath, alt: '' });
    view.dispatch(view.state.tr.replaceSelectionWith(node, false).scrollIntoView());
  } catch (err) {
    onError(err);
  }
}

export function createImagePastePlugin(
  handler: ImagePasteHandler,
  onError: (err: unknown) => void = (err) => console.warn('[image-paste]', err),
): MilkdownPlugin {
  return $prose(() =>
    new Plugin({
      props: {
        handlePaste(view, event) {
          const cd = event.clipboardData;
          if (!cd) return false;
          const candidates: File[] = [];
          for (const item of Array.from(cd.items ?? [])) {
            if (item.kind === 'file' && item.type.startsWith('image/')) {
              const f = item.getAsFile();
              if (f) candidates.push(f);
            }
          }
          if (candidates.length === 0) {
            for (const f of Array.from(cd.files ?? [])) {
              if (f.type.startsWith('image/')) candidates.push(f);
            }
          }
          if (candidates.length === 0) return false;

          event.preventDefault();
          void (async () => {
            for (const file of candidates) {
              if (view.isDestroyed) break;
              await processImageFile(file, view, handler, onError);
            }
          })();
          return true;
        },
      },
    }),
  );
}
