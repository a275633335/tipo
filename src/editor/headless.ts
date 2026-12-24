import { Editor, defaultValueCtx, preserveSourceCtx, remarkStringifyOptionsCtx } from '@milkdown/core';
import { getMarkdown } from '@milkdown/utils';
import { createMilkdownBasePlugins } from './markdownCore';

export interface HeadlessEngine {
  getMarkdown: () => string;
  destroy: () => Promise<void>;
}

export async function createHeadlessEngine(
  markdown: string,
  options: { preserveSource: boolean },
): Promise<HeadlessEngine> {
  const editor = Editor.make()
    .enableView(false)
    .config((ctx) => {
      ctx.set(defaultValueCtx, markdown);
      ctx.set(preserveSourceCtx, options.preserveSource);
      ctx.set(remarkStringifyOptionsCtx, {
        bullet: '-',
        emphasis: '*',
        strong: '*',
        fence: '`',
        rule: '-',
      });
    })
    .use(createMilkdownBasePlugins(false));

  await editor.create();

  return {
    getMarkdown: () => editor.action(getMarkdown()),
    destroy: async () => {
      await editor.destroy();
    },
  };
}
