const SAFE_HREF_SCHEME = /^(https?|mailto):/i;
const UNSAFE_CONTROL = /[\u0000-\u0020]+/g;

export function sanitizeHref(href: string | null | undefined): string | null {
  if (!href) return null;
  const raw = href.trim();
  if (!raw) return null;
  const compact = raw.replace(UNSAFE_CONTROL, '');
  if (!compact) return null;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(compact);
  if (schemeMatch) {
    return SAFE_HREF_SCHEME.test(compact) ? raw : null;
  }
  if (compact.startsWith('//')) return raw; // 协议相对外链（点击时才打开）
  return raw;
}

export function isRemoteImageSrc(src: string): boolean {
  const t = src.trim();
  return /^https?:\/\//i.test(t) || t.startsWith('//');
}

export function isDataImageSrc(src: string): boolean {
  return /^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(src.trim());
}

export function sanitizeImageSrc(src: string | null | undefined): string | null {
  if (!src) return null;
  const raw = src.trim();
  if (!raw) return null;
  if (isDataImageSrc(raw)) return raw;
  if (isRemoteImageSrc(raw)) return raw;
  if (/^local-img:/i.test(raw)) return raw;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw.replace(UNSAFE_CONTROL, ''))) {
    return null;
  }
  return raw;
}

function normalizePosixParts(parts: string[]): string {
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      out.pop();
    } else {
      out.push(part);
    }
  }
  return out.join('/');
}

export function toLocalImageUrl(absPath: string, isWindows: boolean): string {
  const normalized = absPath.replace(/\\/g, '/');
  const encoded = normalized
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/%3A/gi, ':'))
    .join('/');
  const scheme = isWindows ? 'http://local-img.localhost' : 'local-img://localhost';
  return `${scheme}${encoded.startsWith('/') ? '' : '/'}${encoded}`;
}

export function resolveLocalImagePath(docPath: string | null, src: string): string | null {
  if (!docPath) return null;
  const clean = src.trim();
  if (!clean || isRemoteImageSrc(clean) || isDataImageSrc(clean) || clean.startsWith('local-img:')) return null;
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    // 保留原字符串
  }
  if (decoded.startsWith('file://')) {
    decoded = decoded.slice('file://'.length);
  }
  const normalizedDoc = docPath.replace(/\\/g, '/');
  const slash = normalizedDoc.lastIndexOf('/');
  const baseDir = slash >= 0 ? normalizedDoc.slice(0, slash) : '';
  const normalizedSrc = decoded.replace(/\\/g, '/');
  if (normalizedSrc.startsWith('/')) {
    const body = normalizePosixParts(normalizedSrc.split('/'));
    return '/' + body;
  }
  const combined = normalizePosixParts(`${baseDir}/${normalizedSrc}`.split('/'));
  return (baseDir.startsWith('/') ? '/' : '') + combined;
}
