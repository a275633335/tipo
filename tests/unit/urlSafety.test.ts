import { describe, expect, it } from 'vitest';
import {
  isDataImageSrc,
  isRemoteImageSrc,
  resolveLocalImagePath,
  sanitizeHref,
  sanitizeImageSrc,
} from '../../src/document/urlSafety';

describe('URL 与资源安全过滤', () => {
  it('sanitizeHref 仅允许相对地址、锚点、http/https/mailto，拦截脚本与危险 scheme', () => {
    expect(sanitizeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(sanitizeHref('http://localhost:3000')).toBe('http://localhost:3000');
    expect(sanitizeHref('mailto:a@b.com')).toBe('mailto:a@b.com');
    expect(sanitizeHref('./docs/readme.md')).toBe('./docs/readme.md');
    expect(sanitizeHref('#第二节')).toBe('#第二节');

    expect(sanitizeHref('javascript:alert(1)')).toBeNull();
    expect(sanitizeHref('JaVaScRiPt:alert(1)')).toBeNull();
    expect(sanitizeHref('java\nscript:alert(1)')).toBeNull();
    expect(sanitizeHref('\u0001javascript:alert(1)')).toBeNull();
    expect(sanitizeHref('vbscript:msgbox(1)')).toBeNull();
    expect(sanitizeHref('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeHref('file:///etc/passwd')).toBeNull();
    expect(sanitizeHref('')).toBeNull();
  });

  it('图片地址：允许相对路径、受信 data:image、local-img；拒绝脚本 data 与危险协议；识别远程图片', () => {
    expect(sanitizeImageSrc('./assets/a.png')).toBe('./assets/a.png');
    expect(sanitizeImageSrc('/abs/path/a.jpg')).toBe('/abs/path/a.jpg');
    expect(sanitizeImageSrc('data:image/png;base64,aGVsbG8=')).toContain('data:image/png');
    expect(isDataImageSrc('data:image/svg+xml,<svg onload=alert(1)>')).toBe(false);
    expect(sanitizeImageSrc('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
    expect(sanitizeImageSrc('javascript:alert(1)')).toBeNull();

    expect(isRemoteImageSrc('https://cdn.example.com/a.png')).toBe(true);
    expect(isRemoteImageSrc('http://example.com/x.jpg')).toBe(true);
    expect(isRemoteImageSrc('//cdn.example.com/x.png')).toBe(true);
    expect(isRemoteImageSrc('assets/local.png')).toBe(false);
    expect(isRemoteImageSrc('/Users/me/pic.png')).toBe(false);
  });

  it('resolveLocalImagePath 解析相对路径为规范化的绝对 POSIX 路径', () => {
    expect(resolveLocalImagePath('/Users/a/docs/note.md', 'assets/x.png')).toBe('/Users/a/docs/assets/x.png');
    expect(resolveLocalImagePath('/Users/a/docs/note.md', './assets/../img/x.png')).toBe('/Users/a/docs/img/x.png');
    expect(resolveLocalImagePath('/Users/a/docs/note.md', '/Users/a/pics/x.png')).toBe('/Users/a/pics/x.png');
    expect(resolveLocalImagePath(null, 'assets/x.png')).toBeNull();
    expect(resolveLocalImagePath('/Users/a/docs/note.md', 'https://a.com/x.png')).toBeNull();
  });
});
