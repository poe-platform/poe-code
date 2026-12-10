/** String writes encode only the prefix that fits and preserve UTF-8 character boundaries. */
export const bufferWriteSource = String.raw`
Buffer.prototype.write = function(text, offset, length, enc) {
  if (typeof text !== 'string') throw Object.assign(new TypeError('String must be a string'), {code:'ERR_INVALID_ARG_TYPE'});
  if (offset === undefined) { offset = 0; length = this.length; enc = 'utf8'; }
  else if (typeof offset === 'string' && length === undefined) { enc = offset; offset = 0; length = this.length; }
  else {
    bufferOffset(this, offset, 0);
    if (typeof length === 'string') { enc = length; length = this.length - offset; }
    else if (length === undefined) length = this.length - offset;
    else { bufferOffset(this, length, 0); length = Math.min(length, this.length - offset); }
  }
  enc ||= 'utf8';
  if (typeof enc !== 'string' || !Buffer.isEncoding(enc)) throw Object.assign(new TypeError('Unknown encoding: ' + enc), {code:'ERR_UNKNOWN_ENCODING'});
  enc = enc.toLowerCase();
  let bytes;
  if (enc === 'utf8' || enc === 'utf-8') {
    bytes = call('encodeInto', text, Math.min(length, Buffer.byteLength(text, enc))).bytes;
  } else if (['utf16le','utf-16le','ucs2','ucs-2'].includes(enc)) {
    bytes = Buffer.from(text.slice(0, Math.floor(length / 2)), enc);
  } else if (enc === 'base64' || enc === 'base64url') {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/-_';
    let prefix = '';
    for (let i = 0; i < text.length && prefix.length < Math.ceil(length * 4 / 3); i++) {
      const char = String.fromCharCode(text.charCodeAt(i) & 255);
      if (char === '=') break;
      if (alphabet.includes(char)) prefix += char;
    }
    bytes = Buffer.from(prefix, enc);
  } else if (enc === 'hex') {
    const digits = '0123456789abcdef'; let prefix = '';
    for (let i = 0; i + 1 < text.length && i < length * 2; i += 2) {
      const high = String.fromCharCode(text.charCodeAt(i) & 255).toLowerCase(), low = String.fromCharCode(text.charCodeAt(i + 1) & 255).toLowerCase();
      if (!digits.includes(high) || !digits.includes(low)) break;
      prefix += high + low;
    }
    bytes = Buffer.from(prefix, enc);
  } else bytes = Buffer.from(text.slice(0, length), enc);
  this.set(bytes, offset); return bytes.length;
};
`;
