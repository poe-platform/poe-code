import { byteLength, decodeBytes, encodeBytes } from 'safe-bash-io-engine/byte-encoding';

// ICU omits default-ignorable Unicode characters when a destination cannot
// represent them, rather than substituting '?'. These ranges include reserved
// variation selectors and tag characters.
const ignorableRanges = [
  [0x00ad,0x00ad], [0x034f,0x034f], [0x061c,0x061c], [0x115f,0x1160],
  [0x17b4,0x17b5], [0x180b,0x180f], [0x200b,0x200f], [0x202a,0x202e],
  [0x2060,0x206f], [0x3164,0x3164], [0xfe00,0xfe0f], [0xfeff,0xfeff],
  [0xffa0,0xffa0], [0xfff0,0xfff8], [0x1bca0,0x1bca3],
  [0x1d173,0x1d17a], [0xe0000,0xe0fff],
] as const;

export function transcode(bytes: Uint8Array, from: unknown, to: unknown, bound: (size: number) => void): Uint8Array {
  if (typeof from !== 'string' || typeof to !== 'string' ||
    !['ascii','latin1','utf8','utf16le'].includes(from) || !['ascii','latin1','utf8','utf16le'].includes(to)) {
    throw Object.assign(new Error('Unable to transcode Buffer [U_ILLEGAL_ARGUMENT_ERROR]'), { code: 'U_ILLEGAL_ARGUMENT_ERROR', errno: 1 });
  }
  const narrow = to === 'ascii' || to === 'latin1';
  let text: string;
  if (from === 'utf8' && to === 'utf16le' || from === 'utf16le' && to === 'utf8') {
    // Node's direct Unicode conversion rejects malformed sequences. Its UTF-16
    // path ignores an odd trailing byte after at least one complete code unit.
    if (from === 'utf16le' && bytes.length > 1) bytes = bytes.subarray(0, bytes.length - bytes.length % 2);
    try { text = new TextDecoder(from === 'utf8' ? 'utf-8' : 'utf-16le', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw Object.assign(new Error('Unable to transcode Buffer [U_INVALID_CHAR_FOUND]'), { code: 'U_INVALID_CHAR_FOUND', errno: 10 }); }
  } else if (from === 'ascii') {
    // Node 22's ASCII-to-UTF-16 path widens bytes directly; other destinations
    // replace invalid ASCII instead of Buffer.toString('ascii')'s high-bit mask.
    text = decodeBytes(bytes, 'latin1');
    if (to !== 'utf16le') {
      let replaced = '';
      for (const character of text) replaced += character.charCodeAt(0) > 127 ? '\ufffd' : character;
      text = replaced;
    }
  } else if (from === 'utf16le' && !narrow) {
    text = new TextDecoder('utf-16le', { ignoreBOM: true }).decode(bytes);
  } else {
    text = decodeBytes(bytes, from);
  }
  if (narrow) {
    // Substitute per code point, including surrogate pairs, instead of truncating
    // code units as Buffer.from(text, 'ascii'/'latin1') does.
    const maximum = to === 'ascii' ? 127 : 255;
    let replaced = '';
    for (const character of text) {
      const point = character.codePointAt(0)!;
      if (point <= maximum) replaced += character;
      else if (!ignorableRanges.some(([start,end]) => point >= start && point <= end)) replaced += '?';
    }
    text = replaced;
  }
  bound(byteLength(text, to));
  return encodeBytes(text, to);
}
