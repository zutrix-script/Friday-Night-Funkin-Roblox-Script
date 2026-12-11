// Path helpers. All paths inside the app use forward slashes, no leading
// slash and no "." / ".." segments.

export function normPath(p) {
  if (!p) return '';
  const parts = String(p).replace(/\\/g, '/').split('/');
  const out = [];
  for (const s of parts) {
    if (!s || s === '.') continue;
    if (s === '..') { out.pop(); continue; }
    out.push(s);
  }
  return out.join('/');
}

export function joinPath(...parts) {
  return normPath(parts.filter((p) => p !== undefined && p !== null && p !== '').join('/'));
}

export function dirname(p) {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

export function basename(p) {
  const i = p.lastIndexOf('/');
  return i < 0 ? p : p.slice(i + 1);
}

export function extname(p) {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i <= 0 ? '' : b.slice(i + 1).toLowerCase();
}

export function stripExt(p) {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  if (i <= 0) return p;
  return p.slice(0, p.length - (b.length - i));
}

/**
 * Psych Engine's Paths.formatToSongPath. Faithful to the Haxe original, which
 * uses non-global regexes, so only the first invalid/hidden character is
 * touched. Song folders are named by this function.
 */
export function formatSongPath(name) {
  let p = String(name).split(' ').join('-');
  p = p.replace(/[~&\\;:<>#]/, '-');
  p = p.replace(/[.,'"%?!]/, '');
  return p.toLowerCase();
}

/** Variant that cleans every character (used as a lookup fallback). */
export function formatSongPathAll(name) {
  return String(name).trim().replace(/\s+/g, '-').replace(/[~&\\;:<>#]/g, '-').replace(/[.,'"%?!]/g, '').toLowerCase();
}

/** Strip a V-Slice library prefix like "shared:characters/BOYFRIEND". */
export function stripLibrary(p) {
  const i = p.indexOf(':');
  return i > 0 && !p.slice(0, i).includes('/') ? p.slice(i + 1) : p;
}

/** "dad-battle" -> "Dad Battle" */
export function prettifyId(id) {
  return String(id)
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
