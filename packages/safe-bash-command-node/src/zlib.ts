/** Compression stays in the bounded WASM codec; inputs and results are guest bytes. */
export const zlibSource = String.raw`
const zlib = {constants:{Z_DEFAULT_STRATEGY:0,Z_FILTERED:1,Z_HUFFMAN_ONLY:2,Z_RLE:3,Z_FIXED:4,
  BROTLI_PARAM_MODE:0,BROTLI_PARAM_QUALITY:1,BROTLI_PARAM_LGWIN:2,BROTLI_MODE_GENERIC:0,BROTLI_MODE_TEXT:1,BROTLI_MODE_FONT:2}};
const codecOptions = (options,format) => {
  const result = {};
  if (options.dictionary !== undefined) {
    const value=options.dictionary;
    if (!ArrayBuffer.isView(value) && !(value instanceof ArrayBuffer)) throw new TypeError('Expected a dictionary byte view');
    result.dictionary=Array.from(ArrayBuffer.isView(value) ? new Uint8Array(value.buffer,value.byteOffset,value.byteLength) : new Uint8Array(value));
  }
  if (options.windowBits !== undefined) {
    const bits=options.windowBits;
    if (!Number.isInteger(bits) || bits < (format === 'gzip' ? 9 : 8) || bits > 15) throw new RangeError('Invalid windowBits');
    result.windowBits=bits;
  }
  if (options.strategy !== undefined) {
    if (!Number.isInteger(options.strategy) || options.strategy < 0 || options.strategy > 4) throw new RangeError('Invalid strategy');
    result.strategy=options.strategy;
  }
  if (options.params !== undefined) {
    if (format !== 'brotli' || !options.params || typeof options.params !== 'object') throw new TypeError('Invalid Brotli params');
    result.params={};
    for(const [key,value] of Object.entries(options.params)) {
      const range=({0:[0,2],1:[0,11],2:[10,24]})[key];
      if (!range || !Number.isInteger(value) || value < range[0] || value > range[1]) throw new RangeError('Invalid Brotli parameter: '+key);
      result.params[key]=value;
    }
  }
  return result;
};
const zlibFormats = [
  ['brotliCompress','encode','brotli'],['brotliDecompress','decode','brotli'],
  ['deflate','encode','zlib'],['inflate','decode','zlib'],
  ['deflateRaw','encode','raw'],['inflateRaw','decode','raw'],
  ['gzip','encode','gzip'],['gunzip','decode','gzip'],['unzip','decode','zlib-or-gzip'],
];
for (const [name, direction, format] of zlibFormats) {
  const argumentsFor = (input, options = {}) => {
    options ??= {};
    if (typeof options !== 'object') throw new TypeError('Expected compression options');
    // Native Node accepts mtime but ignores it; keep the codec's deterministic header.
    for (const key of Object.keys(options)) if (!['level','chunkSize','maxOutputLength','dictionary','windowBits','strategy','params','mtime'].includes(key)) throw new TypeError('Unsupported compression option: ' + key);
    const level = options.level ?? -1, chunkSize = options.chunkSize ?? 16384, maxOutputLength = options.maxOutputLength;
    if (!Number.isInteger(level) || level < -1 || level > 9) throw new RangeError('Invalid compression level');
    if (!Number.isSafeInteger(chunkSize) || chunkSize < 64) throw new RangeError('Invalid compression chunk size');
    if (maxOutputLength != null && (!Number.isSafeInteger(maxOutputLength) || maxOutputLength < 1)) throw new RangeError('Invalid compression output limit');
    let bytes;
    if (typeof input === 'string') bytes = Buffer.from(input);
    else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
    else throw new TypeError('Expected a string, ArrayBuffer or byte view');
    return [direction, format, Array.from(bytes), level, chunkSize, maxOutputLength, codecOptions(options,format)];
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
