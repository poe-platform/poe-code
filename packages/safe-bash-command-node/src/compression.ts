import { createByteCodec, type ByteCodecOptions, type ByteCodec } from '@poe-code/compression';

export interface NodeCodecOptions {
  direction: 'encode' | 'decode';
  format: ByteCodecOptions['format'] | 'brotli';
  level: number;
  chunkSize: number;
  dictionary?: number[];
  windowBits?: number;
  strategy?: number;
  params?: Record<string, number>;
}

/** Extensions use portable codecs; the existing WASM path remains the common case. */
export async function createNodeCodec(options: NodeCodecOptions, maximum: number, outputBound: (bytes: number) => void): Promise<Pick<ByteCodec, 'complete' | 'close'> & {
  push(input: Uint8Array, final?: boolean): Generator<Uint8Array> | AsyncGenerator<Uint8Array>;
}> {
  const { direction, format, level, chunkSize, dictionary, windowBits, strategy, params } = options;
  if (dictionary !== undefined && (!Array.isArray(dictionary) || !dictionary.every(byte=>Number.isInteger(byte) && byte>=0 && byte<=255))) throw new TypeError('Invalid compression dictionary');
  if (windowBits !== undefined && (!Number.isInteger(windowBits) || windowBits<8 || windowBits>15)) throw new RangeError('Invalid compression window');
  if (strategy !== undefined && (!Number.isInteger(strategy) || strategy<0 || strategy>4)) throw new RangeError('Invalid compression strategy');
  if (params !== undefined) {
    if (!params || typeof params!=='object') throw new TypeError('Invalid Brotli params');
    for (const [name,value] of Object.entries(params)) {
      const range: Record<string, readonly [number,number]> = {'0':[0,2],'1':[0,11],'2':[10,24]};
      if (!range[name] || !Number.isInteger(value) || value<range[name][0] || value>range[name][1]) throw new RangeError('Invalid Brotli parameter');
    }
  }
  if (format !== 'brotli' && dictionary === undefined && windowBits === undefined && strategy === undefined) return createByteCodec({direction, format, level, chunkSize});
  const { Deflate, Inflate, compress, decompress } = await import('#node-codecs');
  let complete = false, closed = false, total = 0;
  const chunks: Uint8Array[] = [];
  if (format === 'brotli') {
    return {
      get complete() { return complete; },
      close() { closed = true; chunks.length = 0; },
      async *push(input, final = false) {
        if (closed) throw new Error('Codec is closed');
        chunks.push(input.slice()); total += input.length;
        if (!final) return;
        const bytes = new Uint8Array(total); let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        chunks.length = 0;
        let output: Uint8Array;
        try {
          if (direction === 'encode') {
            const result = await compress(bytes, {mode:params?.['0'] ?? 0,quality:params?.['1'] ?? 11,lgwin:params?.['2'] ?? 22});
            if (!result) throw new Error('Brotli compression failed');
            output = result;
          } else {
            // The decoder expects an allocation size, not a policy ceiling.
            let capacity = Math.min(maximum, Math.max(bytes.length, 65536));
            for (;;) {
              try { output = decompress(bytes, capacity); break; }
              catch (error) {
                if (!(error instanceof Error) || error.message !== 'Output buffer is not large enough' || capacity === maximum) throw error;
                capacity = Math.min(maximum, capacity * 2);
              }
            }
          }
        } catch (error) {
          if (error instanceof Error && error.message === 'Output buffer is not large enough') outputBound(maximum + 1);
          throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), {code:'Z_DATA_ERROR'});
        }
        outputBound(output.length);
        for (let offset = 0; offset < output.length; offset += Math.min(chunkSize, 65536)) yield output.subarray(offset, offset + Math.min(chunkSize, 65536));
        complete = true;
      },
    };
  }
  const bits = windowBits ?? 15;
  const codec = new (direction === 'encode' ? Deflate : Inflate)({
    raw: format === 'raw',
    level, chunkSize:Math.min(chunkSize,65536), windowBits:format === 'raw' ? -Math.max(bits,9) : format === 'gzip' ? bits + 16 : format === 'zlib-or-gzip' ? bits + 32 : bits,
    ...(dictionary === undefined ? {} : {dictionary:Uint8Array.from(dictionary)}), ...(strategy === undefined ? {} : {strategy}),
  });
  codec.onData = (bytes: Uint8Array) => { total += bytes.length; outputBound(total); chunks.push(bytes); };
  return {
    get complete() { return complete; },
    close() { closed = true; chunks.length = 0; },
    *push(input, final = false) {
      if (closed) throw new Error('Codec is closed');
      codec.push(input, final);
      if (codec.err || final && !codec.ended) throw Object.assign(new Error(codec.msg || 'unexpected end of file'), {code:codec.err === 2 ? 'Z_NEED_DICT' : codec.err ? 'Z_DATA_ERROR' : 'Z_BUF_ERROR'});
      while (chunks.length) yield chunks.shift()!;
      complete = codec.ended;
    },
  };
}
