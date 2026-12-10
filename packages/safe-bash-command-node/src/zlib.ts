/** Compression stays in the bounded WASM codec; inputs and results are guest bytes. */
export const zlibSource = String.raw`
const zlib = {};
const zlibFormats = [
  ['deflate','encode','zlib'],['inflate','decode','zlib'],
  ['deflateRaw','encode','raw'],['inflateRaw','decode','raw'],
  ['gzip','encode','gzip'],['gunzip','decode','gzip'],['unzip','decode','zlib-or-gzip'],
];
for (const [name, direction, format] of zlibFormats) {
  const argumentsFor = (input, options = {}) => {
    options ??= {};
    if (typeof options !== 'object') throw new TypeError('Expected compression options');
    for (const key of Object.keys(options)) if (!['level','chunkSize','maxOutputLength'].includes(key)) throw new TypeError('Unsupported compression option: ' + key);
    const level = options.level ?? -1, chunkSize = options.chunkSize ?? 16384, maxOutputLength = options.maxOutputLength;
    if (!Number.isInteger(level) || level < -1 || level > 9) throw new RangeError('Invalid compression level');
    if (!Number.isSafeInteger(chunkSize) || chunkSize < 64) throw new RangeError('Invalid compression chunk size');
    if (maxOutputLength != null && (!Number.isSafeInteger(maxOutputLength) || maxOutputLength < 1)) throw new RangeError('Invalid compression output limit');
    let bytes;
    if (typeof input === 'string') bytes = Buffer.from(input);
    else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
    else throw new TypeError('Expected a string, ArrayBuffer or byte view');
    return [direction, format, Array.from(bytes), level, chunkSize, maxOutputLength];
  };
  zlib[name + 'Sync'] = (input, options) => Buffer.from(call('zlibSync', ...argumentsFor(input, options)));
  zlib[name] = (input, options, callback) => {
    if (typeof options === 'function') { callback = options; options = undefined; }
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    const args = argumentsFor(input, options);
    setImmediate(() => {
      let bytes;
      try { bytes = Buffer.from(call('zlibSync', ...args)); }
      catch (error) { return callback(error); }
      return callback(null, bytes);
    });
  };
}
builtins.zlib = zlib;
`;
