// Lenient JSON for mod files. FNF mods are hand edited and engines built on
// Haxe accept files that strict JSON.parse rejects: a byte-order mark,
// trailing NUL bytes, comments, trailing commas, or junk after the object.

export class JsonError extends Error {
  constructor(message, path) {
    super(path ? `${path}: ${message}` : message);
    this.name = 'JsonError';
    this.path = path;
  }
}

/** Remove comments and trailing commas outside of strings. */
function sanitize(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      // copy string verbatim
      let j = i + 1;
      while (j < n) {
        const d = text[j];
        if (d === '\\') { j += 2; continue; }
        if (d === '"') { j++; break; }
        j++;
      }
      out += text.slice(i, j);
      i = j;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (c === ',') {
      // drop if the next significant char closes a container
      let j = i + 1;
      while (j < n && /\s/.test(text[j])) j++;
      if (text[j] === '}' || text[j] === ']') { i++; continue; }
    }
    out += c;
    i++;
  }
  return out;
}

/** Cut the text after the first complete top-level value. */
function firstValue(text) {
  let depth = 0;
  let started = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') { if (text[i] === '\\') i++; i++; }
      continue;
    }
    if (c === '{' || c === '[') { depth++; started = true; }
    else if (c === '}' || c === ']') {
      depth--;
      if (started && depth === 0) return text.slice(0, i + 1);
    }
  }
  return text;
}

export function parseJSONLenient(text, path) {
  if (typeof text !== 'string') throw new JsonError('expected text', path);
  let t = text;
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
  t = t.replace(/\u0000+/g, '').trim();
  if (!t) throw new JsonError('file is empty', path);
  try {
    return JSON.parse(t);
  } catch (first) {
    try {
      return JSON.parse(firstValue(sanitize(t)));
    } catch (second) {
      // also replace NaN/Infinity tokens Haxe may write
      try {
        return JSON.parse(firstValue(sanitize(t)).replace(/:\s*(-?Infinity|NaN)\b/g, ': 0'));
      } catch (_) {
        throw new JsonError(`invalid JSON (${first.message})`, path);
      }
    }
  }
}
