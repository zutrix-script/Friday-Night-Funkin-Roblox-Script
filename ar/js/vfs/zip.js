// Lazy, read-only .zip reader. Only the central directory is read up front;
// each file is sliced out of the archive (and inflated if needed) when it is
// actually used, so a 1 GB mod pack does not have to fit in memory.
// Supports stored + deflate entries and ZIP64.

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_EOCD64_LOC = 0x07064b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

export class ZipError extends Error {
  constructor(msg) { super(msg); this.name = 'ZipError'; }
}

async function readBytes(blob, start, end) {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

function u64(dv, off) {
  const lo = dv.getUint32(off, true);
  const hi = dv.getUint32(off + 4, true);
  return hi * 0x100000000 + lo;
}

const utf8 = new TextDecoder('utf-8');
// CP437 high half for names without the UTF-8 flag
const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
function decodeName(bytes, isUtf8) {
  if (isUtf8) return utf8.decode(bytes);
  let ascii = true;
  for (const b of bytes) if (b > 127) { ascii = false; break; }
  if (ascii) return String.fromCharCode(...bytes);
  // Many tools write UTF-8 without setting the flag; prefer it when valid.
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (_) { /* fall through */ }
  let s = '';
  for (const b of bytes) s += b < 128 ? String.fromCharCode(b) : CP437[b - 128];
  return s;
}

/**
 * @typedef {{ name: string, method: number, flags: number, compSize: number, size: number, offset: number, isDir: boolean }} ZipEntry
 */
export class ZipArchive {
  /** @param {Blob} file */
  constructor(file, entries) {
    this.file = file;
    /** @type {ZipEntry[]} */
    this.entries = entries;
  }

  /** @param {Blob} file */
  static async open(file) {
    const size = file.size;
    if (size < 22) throw new ZipError('This file is too small to be a zip archive.');
    const tailLen = Math.min(size, 65535 + 22 + 20);
    const tail = await readBytes(file, size - tailLen, size);
    const tdv = new DataView(tail.buffer);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tdv.getUint32(i, true) === SIG_EOCD) { eocd = i; break; }
    }
    if (eocd < 0) throw new ZipError('Not a zip archive (no end-of-central-directory record). If this is a .rar or .7z file, re-save it as .zip.');
    let count = tdv.getUint16(eocd + 10, true);
    let cdSize = tdv.getUint32(eocd + 12, true);
    let cdOffset = tdv.getUint32(eocd + 16, true);

    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      // ZIP64: locator sits right before the EOCD record
      const loc = eocd - 20;
      if (loc >= 0 && tdv.getUint32(loc, true) === SIG_EOCD64_LOC) {
        const recOff = u64(tdv, loc + 8);
        const rec = await readBytes(file, recOff, recOff + 56);
        const rdv = new DataView(rec.buffer);
        if (rdv.getUint32(0, true) !== SIG_EOCD64) throw new ZipError('Broken ZIP64 archive.');
        count = u64(rdv, 32);
        cdSize = u64(rdv, 40);
        cdOffset = u64(rdv, 48);
      }
    }
    if (cdOffset + cdSize > size) throw new ZipError('The zip archive is incomplete or damaged (maybe it is a multi-part archive?).');

    const cd = await readBytes(file, cdOffset, cdOffset + cdSize);
    const dv = new DataView(cd.buffer);
    const entries = [];
    let p = 0;
    for (let i = 0; i < count && p + 46 <= cd.length; i++) {
      if (dv.getUint32(p, true) !== SIG_CEN) break;
      const flags = dv.getUint16(p + 8, true);
      const method = dv.getUint16(p + 10, true);
      let compSize = dv.getUint32(p + 20, true);
      let usize = dv.getUint32(p + 24, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      let offset = dv.getUint32(p + 42, true);
      const name = decodeName(cd.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0);
      // ZIP64 extra field
      let e = p + 46 + nameLen;
      const eEnd = e + extraLen;
      while (e + 4 <= eEnd) {
        const id = dv.getUint16(e, true);
        const len = dv.getUint16(e + 2, true);
        if (id === 0x0001) {
          let q = e + 4;
          if (usize === 0xffffffff) { usize = u64(dv, q); q += 8; }
          if (compSize === 0xffffffff) { compSize = u64(dv, q); q += 8; }
          if (offset === 0xffffffff) { offset = u64(dv, q); q += 8; }
        }
        e += 4 + len;
      }
      entries.push({ name: name.replace(/\\/g, '/'), method, flags, compSize, size: usize, offset, isDir: name.endsWith('/') || name.endsWith('\\') });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return new ZipArchive(file, entries);
  }

  /** @param {ZipEntry} entry */
  async getBlob(entry) {
    if (entry.flags & 1) throw new ZipError(`"${entry.name}" is password protected inside the zip.`);
    const head = await readBytes(this.file, entry.offset, entry.offset + 30);
    const hdv = new DataView(head.buffer);
    if (hdv.getUint32(0, true) !== SIG_LOC) throw new ZipError(`Damaged zip entry "${entry.name}".`);
    const start = entry.offset + 30 + hdv.getUint16(26, true) + hdv.getUint16(28, true);
    const raw = this.file.slice(start, start + entry.compSize);
    if (entry.method === 0) return raw;
    if (entry.method === 8) return inflateBlob(raw, entry.name);
    throw new ZipError(`"${entry.name}" uses an unsupported compression method (${entry.method}). Re-zip the folder with normal "Deflate" compression.`);
  }
}

async function inflateBlob(blob, name) {
  if (typeof DecompressionStream === 'undefined') {
    throw new ZipError('This browser cannot unzip files (DecompressionStream missing). Use a folder instead, or update your browser.');
  }
  try {
    const stream = blob.stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return await new Response(stream).blob();
  } catch (err) {
    throw new ZipError(`Could not unzip "${name}": ${err.message || err}`);
  }
}
