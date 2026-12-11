// Small, forgiving XML parser. It understands elements, attributes, text,
// comments, CDATA and processing instructions: enough for Sparrow texture
// atlases and Codename Engine character/stage files. Works in workers and
// Node (no DOMParser needed).

const ENTITY = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITY[e] ?? m;
  });
}

const TOKEN = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>!?]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
const ATTR = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

/**
 * @typedef {{ tag: string, attrs: Record<string,string>, children: XmlNode[], text: string }} XmlNode
 */

/** Parse XML text. Returns a synthetic root node whose children are the top-level elements. */
export function parseXML(text) {
  if (typeof text !== 'string') throw new TypeError('XML text expected');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const root = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  let last = 0;
  let m;
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(text))) {
    const top = stack[stack.length - 1];
    if (m.index > last) top.text += decodeEntities(text.slice(last, m.index));
    last = TOKEN.lastIndex;
    if (m[1] !== undefined) { top.text += m[1]; continue; }
    if (m[2] !== undefined) {
      // closing tag: pop to the matching element (tolerates bad nesting)
      const name = m[2];
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === name) { stack.length = i; break; }
      }
      continue;
    }
    if (m[3] !== undefined) {
      const node = { tag: m[3], attrs: parseAttrs(m[4] || ''), children: [], text: '' };
      top.children.push(node);
      if (!m[5]) stack.push(node);
    }
  }
  return root;
}

function parseAttrs(s) {
  const out = {};
  if (!s) return out;
  ATTR.lastIndex = 0;
  let m;
  while ((m = ATTR.exec(s))) {
    const v = m[2] ?? m[3] ?? m[4] ?? '';
    out[m[1]] = decodeEntities(v);
  }
  return out;
}

/** Depth-first search for all elements with a tag name (case-insensitive). */
export function findAll(node, tag) {
  const out = [];
  const t = tag.toLowerCase();
  const walk = (n) => {
    for (const c of n.children) {
      if (c.tag.toLowerCase() === t) out.push(c);
      if (c.children.length) walk(c);
    }
  };
  walk(node);
  return out;
}

export function firstElement(node) {
  return node.children.find((c) => c.tag[0] !== '#') || null;
}

/** Case-insensitive attribute lookup. */
export function attr(node, name, fallback = undefined) {
  if (name in node.attrs) return node.attrs[name];
  const lower = name.toLowerCase();
  for (const k in node.attrs) if (k.toLowerCase() === lower) return node.attrs[k];
  return fallback;
}
