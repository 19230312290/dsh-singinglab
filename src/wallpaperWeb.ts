import { randomBytes } from 'node:crypto';
import { dirname, extname, join } from 'node:path';
import { parse, type DefaultTreeAdapterTypes as DOM } from 'parse5';
import { childName, fontType, imageType, MiB, readResource, videoType } from './wallpaperFiles';

const allowed = new Set('html head body div main picture section article header footer aside figure figcaption span b strong small em i h1 h2 h3 h4 p pre br ul ol li img video source style'.split(' '));
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const invalid = () => new Error('网页资源太多、过大或无法在安全模式中打开。');

/** Build a new document from local, passive content. Do not pass arbitrary markup
 * to the host. Only the player's own pause/resume controller receives the nonce. */
export async function webDocument(root: string, entry: string) {
  let remaining = 24 * MiB, files = 128, nodes = 6000;
  const load = async (name: string, max: number) => {
    if (--files < 0 || remaining < 1) throw invalid();
    const bytes = await readResource(root, name, Math.min(max, remaining));
    remaining -= bytes.length;
    return bytes;
  };
  const pathOf = (base: string, raw: string) => {
    const name = decodeURIComponent(raw.split(/[?#]/, 1)[0]).replaceAll('\\', '/');
    if (!name || /^[\\/]/.test(name) || name.includes(':')) throw invalid();
    return childName(join(dirname(base), name));
  };
  const inline = async (base: string, raw: string) => {
    try {
      const path = pathOf(base, raw);
      const mime = imageType(path) || fontType(path) || videoType(path);
      if (mime) return 'data:' + mime + ';base64,' + (await load(path, 20 * MiB)).toString('base64');
    } catch { /* Never fall through to fetching the original URL. */ }
    return '';
  };
  const css = async (base: string, source: string) => {
    if (/@import\b/i.test(source) || source.includes('<')) return '';
    let output = '', offset = 0;
    for (const match of source.matchAll(/url\(([^()]{1,2048})\)/gi)) {
      if (--nodes < 0) throw invalid();
      const raw = match[1].trim();
      const uri = await inline(base, /^(['"])[\s\S]*\1$/.test(raw) ? raw.slice(1, -1) : raw);
      output += source.slice(offset, match.index) + (uri ? 'url("' + uri + '")' : 'none');
      offset = match.index + match[0].length;
    }
    return output + source.slice(offset);
  };
  const nonce = randomBytes(18).toString('base64');
  const csp = "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; " +
    "img-src data:; media-src data:; font-src data:; script-src 'nonce-" + nonce + "'";
  const policy = '<meta http-equiv="Content-Security-Policy" content="' + csp + '">';
  const render = async (node: DOM.ChildNode, depth: number): Promise<string> => {
    if (--nodes < 0 || depth > 64) throw invalid();
    if (node.nodeName === '#text' && 'value' in node) return escape(node.value);
    if (!('tagName' in node) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return '';
    const tag = node.tagName;
    const attr = (key: string) => node.attrs.find(x => x.name === key)?.value ?? '';
    if (tag === 'script') throw new Error('网页依赖脚本，安全模式仅支持本地 HTML 和 CSS 动画。');
    if (tag === 'link' && attr('rel').toLowerCase() === 'stylesheet') {
      const path = pathOf(entry, attr('href'));
      if (extname(path).toLowerCase() !== '.css') return '';
      return '<style>' + await css(path, (await load(path, MiB)).toString('utf8')) + '</style>';
    }
    if (!allowed.has(tag)) return '';
    if (tag === 'style') {
      const text = node.childNodes.map(x => 'value' in x ? x.value : '').join('');
      return '<style>' + await css(entry, text) + '</style>';
    }
    let attrs = '';
    for (const key of ['id', 'class', 'width', 'height', 'style']) {
      if (attr(key)) attrs += ' ' + key + '="' + escape(key === 'style' ? await css(entry, attr(key)) : attr(key)) + '"';
    }
    if (tag === 'video') attrs += ' muted loop playsinline';
    if (['img', 'video', 'source'].includes(tag) && attr('src')) {
      const uri = await inline(entry, attr('src'));
      if (uri) attrs += ' src="' + uri + '"';
    }
    let result = '<' + tag + attrs + '>';
    if (tag === 'head') result += policy;
    if (['br', 'img', 'source'].includes(tag)) return result;
    for (const child of node.childNodes) result += await render(child, depth + 1);
    return result + '</' + tag + '>';
  };
  const raw = await load(entry, 16 * MiB);
  // Some packaged pages contain megabytes of script. Detect this before
  // building a DOM, and bound the markup passed to the parser separately.
  if (raw.length > MiB) {
    if (/<script\b/i.test(raw.toString('utf8'))) throw new Error('网页依赖脚本，安全模式仅支持本地 HTML 和 CSS 动画。');
    throw invalid();
  }
  const doc = parse(raw.toString('utf8'));
  const html = doc.childNodes.find(x => x.nodeName === 'html');
  if (!html) throw invalid();
  return { html: '<!doctype html>' + await render(html, 0), nonce };
}
