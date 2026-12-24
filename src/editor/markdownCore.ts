import type { MilkdownPlugin } from '@milkdown/ctx';
import { commonmark } from '@milkdown/preset-commonmark';
import { gfm } from '@milkdown/preset-gfm';
import { frontmatter } from '@milkdown/plugin-frontmatter';
import { history } from '@milkdown/plugin-history';
import { indent } from '@milkdown/plugin-indent';
import { mathSchemaPlugins, mathPlugins } from './math';

export function createMilkdownBasePlugins(withMathView: boolean): MilkdownPlugin[] {
  return [
    commonmark,
    gfm,
    frontmatter,
    history,
    indent,
    withMathView ? mathPlugins : mathSchemaPlugins,
  ].flat(Infinity) as MilkdownPlugin[];
}
