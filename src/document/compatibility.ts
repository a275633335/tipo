import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import remarkMath from 'remark-math';
import { visit } from 'unist-util-visit';
import type { Node, Parent } from 'unist';

export interface CompatibilityReport {
  safe: boolean;
  reasons: string[];
  unsupportedTypes: string[];
}

const LABELS: Record<string, string> = {
  root: '文档',
  paragraph: '段落',
  heading: '标题',
  text: '文本',
  strong: '粗体',
  emphasis: '强调',
  delete: '删除线',
  blockquote: '引用块',
  list: '列表',
  listItem: '列表项',
  code: '代码块',
  inlineCode: '行内代码',
  thematicBreak: '分隔线',
  break: '换行',
  link: '链接',
  image: '图片',
  table: '表格',
  tableRow: '表格行',
  tableCell: '表格单元格',
  html: '原始 HTML',
  yaml: 'Front Matter',
  math: '数学公式',
  inlineMath: '行内公式',
  footnoteReference: '脚注引用',
  footnoteDefinition: '脚注定义',
};

function labelOf(type: string): string {
  return LABELS[type] ?? type;
}

type Plain = Record<string, unknown>;

function canonicalizeMarkdown(markdown: string): Plain {
  const parser = unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter, ['yaml']).use(remarkMath);
  const tree = parser.parse(markdown);

  const definitions = new Map<string, { url: string; title?: string | null }>();
  visit(tree, 'definition', (node: Node) => {
    const def = node as unknown as { identifier: string; url: string; title?: string | null };
    definitions.set(def.identifier.toLowerCase(), { url: def.url, title: def.title ?? null });
  });

  // 规范化脚注编号：按引用首次出现顺序映射为 fn-0, fn-1，避免编号/大小写形式差异误判
  const footnoteIds = new Map<string, string>();
  const ensureFn = (raw: string): string => {
    const key = raw.toLowerCase();
    let id = footnoteIds.get(key);
    if (!id) {
      id = `fn-${footnoteIds.size}`;
      footnoteIds.set(key, id);
    }
    return id;
  };
  visit(tree, 'footnoteReference', (node: Node) => {
    const ref = node as unknown as { identifier: string };
    ensureFn(ref.identifier);
  });
  visit(tree, 'footnoteDefinition', (node: Node) => {
    const def = node as unknown as { identifier: string };
    ensureFn(def.identifier);
  });

  function convert(node: Node): Plain | null {
    const n = node as unknown as Plain & { type: string; children?: Node[] };
    if (n.type === 'definition') return null;

    const out: Plain = { type: n.type };
    switch (n.type) {
      case 'text':
      case 'inlineCode':
        out.value = String(n.value ?? '');
        break;
      case 'html':
        out.value = String(n.value ?? '').trim();
        break;
      case 'code':
        out.value = String(n.value ?? '');
        out.lang = n.lang == null || n.lang === '' ? null : n.lang;
        out.meta = n.meta == null || n.meta === '' ? null : n.meta;
        break;
      case 'heading':
        out.depth = n.depth;
        break;
      case 'link':
        out.url = n.url;
        out.title = n.title ?? null;
        break;
      case 'image':
        out.url = n.url;
        out.title = n.title ?? null;
        out.alt = n.alt ?? '';
        break;
      case 'linkReference': {
        const ref = n as unknown as { identifier: string };
        const def = definitions.get(ref.identifier.toLowerCase());
        out.type = 'link';
        out.url = def?.url ?? `__missing_def__:${ref.identifier}`;
        out.title = def?.title ?? null;
        break;
      }
      case 'imageReference': {
        const ref = n as unknown as { identifier: string };
        const def = definitions.get(ref.identifier.toLowerCase());
        out.type = 'image';
        out.url = def?.url ?? `__missing_def__:${ref.identifier}`;
        out.title = def?.title ?? null;
        out.alt = (n as unknown as { alt?: string }).alt ?? '';
        break;
      }
      case 'list': {
        out.ordered = Boolean(n.ordered);
        out.start = out.ordered ? (n.start ?? 1) : null;
        break;
      }
      case 'listItem':
        out.checked = n.checked ?? null;
        break;
      case 'table':
        out.align = ((n.align as Array<string | null> | undefined) ?? []).map((a) => a ?? null);
        break;
      case 'footnoteReference':
        out.identifier = ensureFn(String(n.identifier));
        break;
      case 'footnoteDefinition':
        out.identifier = ensureFn(String(n.identifier));
        break;
      case 'yaml':
        out.value = String(n.value ?? '').trim();
        break;
      case 'math':
        out.value = String(n.value ?? '').trim();
        break;
      case 'inlineMath':
        out.value = String(n.value ?? '').trim();
        break;
      case 'thematicBreak':
      case 'break':
        break;
      default: {
        // 未显式列出的节点：保留除 position/children/label 外的可序列化语义字段
        for (const key of Object.keys(n).sort()) {
          if (['type', 'position', 'children', 'label', 'spread'].includes(key)) continue;
          if (key === 'checked') continue; // 在 listItem 分支处理
          out[key] = n[key] ?? null;
        }
        break;
      }
    }

    if (Array.isArray(n.children)) {
      const children = n.children.map(convert).filter((c): c is Plain => c !== null);
      if (n.type === 'root') {
        const footnotes = children.filter((c) => c.type === 'footnoteDefinition');
        const rest = children.filter((c) => c.type !== 'footnoteDefinition');
        footnotes.sort((a, b) => String(a.identifier).localeCompare(String(b.identifier)));
        out.children = [...rest, ...footnotes];
      } else {
        out.children = children;
      }
    }
    return out;
  }

  return convert(tree) as Plain;
}

function snippet(value: unknown): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > 32 ? `${text.slice(0, 32)}…` : text;
}

function compare(a: unknown, b: unknown, pathLabel: string, reasons: string[], types: Set<string>, depthLabel?: string): void {
  if (reasons.length >= 6) return;
  if (a === b) return;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      reasons.push(`${pathLabel}结构类型改变`);
      return;
    }
    if (a.length !== b.length) {
      reasons.push(`${pathLabel}子项数量变化（原文 ${a.length} 项，往返后 ${b.length} 项，内容可能被合并或丢弃）`);
      return;
    }
    for (let i = 0; i < a.length && reasons.length < 6; i++) {
      compare(a[i], b[i], pathLabel, reasons, types);
    }
    return;
  }

  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ao = a as Plain;
    const bo = b as Plain;
    const typeA = String(ao.type ?? 'unknown');
    const typeB = String(bo.type ?? 'unknown');
    const label = depthLabel ?? labelOf(typeA);
    if (typeA !== typeB) {
      reasons.push(`${label}节点类型改变（${typeA} → ${typeB}）`);
      types.add(typeA);
      types.add(typeB);
      return;
    }
    if (typeA === 'code' && (ao.meta !== bo.meta || ao.lang !== bo.lang)) {
      if (ao.meta !== bo.meta) {
        reasons.push(`代码块 meta 信息变化或丢失（${snippet(ao.meta)} → ${snippet(bo.meta)}）`);
        types.add('code');
      }
      if (ao.lang !== bo.lang) {
        reasons.push(`代码块语言标识变化（${snippet(ao.lang)} → ${snippet(bo.lang)}）`);
        types.add('code');
      }
    }
    const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
    keys.delete('type');
    keys.delete('children');
    for (const key of keys) {
      if (key === 'meta' || key === 'lang' ? typeA !== 'code' : false) continue;
      if (ao[key] !== bo[key]) {
        // 数组属性（如 align）走值比较
        if (JSON.stringify(ao[key]) !== JSON.stringify(bo[key])) {
          if (!(typeA === 'code' && (key === 'meta' || key === 'lang'))) {
            reasons.push(`${labelOf(typeA)}的属性 ${key} 发生变化（${snippet(ao[key])} → ${snippet(bo[key])}）`);
            types.add(typeA);
          }
        }
      }
    }
    const ac = Array.isArray(ao.children) ? (ao.children as unknown[]) : [];
    const bc = Array.isArray(bo.children) ? (bo.children as unknown[]) : [];
    if (typeA === 'root' && ac.length !== bc.length) {
      reasons.push(`文档段落或块级结构数量变化（原文 ${ac.length} 个块，往返后 ${bc.length} 个块）`);
      types.add('paragraph');
      // 尽量继续找出具体差异
    }
    const len = Math.min(ac.length, bc.length);
    for (let i = 0; i < len && reasons.length < 6; i++) {
      compare(ac[i], bc[i], label, reasons, types);
    }
    return;
  }

  reasons.push(`${pathLabel}内容发生变化（${snippet(a)} → ${snippet(b)}）`);
}

export function assessRoundtrip(original: string, serialized: string): CompatibilityReport {
  let a: Plain;
  let b: Plain;
  try {
    a = canonicalizeMarkdown(original);
  } catch (err) {
    return { safe: false, reasons: [`原文 Markdown 解析失败：${String(err)}`], unsupportedTypes: [] };
  }
  try {
    b = canonicalizeMarkdown(serialized);
  } catch (err) {
    return { safe: false, reasons: [`往返结果解析失败：${String(err)}`], unsupportedTypes: [] };
  }

  const reasons: string[] = [];
  const types = new Set<string>();
  compare(a, b, '文档', reasons, types);
  return {
    safe: reasons.length === 0,
    reasons: reasons.length > 0 ? reasons : [],
    unsupportedTypes: Array.from(types),
  };
}
