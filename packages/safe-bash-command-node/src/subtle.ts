/** Only serialized bytes and invocation-owned key handles cross the guest boundary. */
export function createSubtleBridge(
  bound: (bytes: number, resource: 'crypto' | 'crypto work') => void,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
  isKey: (value: unknown) => value is CryptoKey = (value): value is CryptoKey => typeof CryptoKey !== 'undefined' && value instanceof CryptoKey,
) {
  const keys = new Map<number, CryptoKey>();
  const bytes = (value: unknown): Uint8Array<ArrayBuffer> => {
    if (!Array.isArray(value) || !value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) throw new TypeError('Expected crypto bytes');
    bound(value.length, 'crypto');
    return new Uint8Array(value);
  };
  const decode = (value: unknown): unknown => {
    if (!Array.isArray(value)) return value;
    const [kind, data] = value;
    if (kind === 'bytes') return bytes(data);
    if (kind === 'key') {
      const key = keys.get(data);
      if (!key) throw new TypeError('Invalid CryptoKey');
      return key;
    }
    if (kind === 'array') return data.map(decode);
    if (kind === 'object') return Object.fromEntries(data.map(([key, entry]: [string, unknown]) => [key, decode(entry)]));
    throw new TypeError('Invalid crypto value');
  };
  const encode = (value: unknown): unknown => {
    if (value instanceof ArrayBuffer) { bound(value.byteLength, 'crypto'); return ['bytes', Array.from(new Uint8Array(value))]; }
    if (ArrayBuffer.isView(value)) { bound(value.byteLength, 'crypto'); return ['bytes', Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))]; }
    if (isKey(value)) {
      const id = keys.size + 1;
      keys.set(id, value);
      return ['key', id, { type: value.type, extractable: value.extractable, algorithm: encode(value.algorithm), usages: [...value.usages] }];
    }
    if (Array.isArray(value)) return ['array', value.map(encode)];
    if (value && typeof value === 'object') return ['object', Object.entries(value).map(([key, entry]) => [key, encode(entry)])];
    return value;
  };
  return async (operation: string, input: unknown): Promise<unknown> => {
    try {
      const args = decode(input) as unknown[];
      const algorithm = args[0] as Algorithm & {iterations?: number; modulusLength?: number; length?: number};
      if (algorithm && typeof algorithm === 'object') {
        const resultLength = operation === 'deriveBits' ? Number(args[2]) : operation === 'deriveKey' ? Number((args[2] as {length?:number})?.length ?? 256) : algorithm.length ?? 256;
        if (Number.isFinite(resultLength)) bound(Math.ceil(resultLength / 8), 'crypto');
        if (algorithm.iterations !== undefined) bound(algorithm.iterations * Math.max(1, Math.ceil(resultLength / 160)), 'crypto work');
        if (algorithm.modulusLength !== undefined && algorithm.modulusLength > 4096) throw new RangeError('RSA modulus exceeds 4096 bits');
      }
      let result: unknown;
      switch (operation) {
        case 'digest': result = await subtle.digest(args[0] as AlgorithmIdentifier, args[1] as BufferSource); break;
        case 'encrypt': result = await subtle.encrypt(args[0] as AlgorithmIdentifier, args[1] as CryptoKey, args[2] as BufferSource); break;
        case 'decrypt': result = await subtle.decrypt(args[0] as AlgorithmIdentifier, args[1] as CryptoKey, args[2] as BufferSource); break;
        case 'sign': result = await subtle.sign(args[0] as AlgorithmIdentifier, args[1] as CryptoKey, args[2] as BufferSource); break;
        case 'verify': result = await subtle.verify(args[0] as AlgorithmIdentifier, args[1] as CryptoKey, args[2] as BufferSource, args[3] as BufferSource); break;
        case 'generateKey': result = await subtle.generateKey(args[0] as AlgorithmIdentifier, args[1] as boolean, args[2] as KeyUsage[]); break;
        case 'importKey': result = args[0] === 'jwk'
          ? await subtle.importKey('jwk', args[1] as JsonWebKey, args[2] as AlgorithmIdentifier, args[3] as boolean, args[4] as KeyUsage[])
          : await subtle.importKey(args[0] as 'raw', args[1] as BufferSource, args[2] as AlgorithmIdentifier, args[3] as boolean, args[4] as KeyUsage[]); break;
        case 'exportKey': result = await subtle.exportKey(args[0] as 'jwk', args[1] as CryptoKey); break;
        case 'deriveBits': {
          if (typeof args[2] === 'number') bound(Math.ceil(args[2] / 8), 'crypto');
          result = await subtle.deriveBits(args[0] as AlgorithmIdentifier, args[1] as CryptoKey, args[2] as number); break;
        }
        case 'deriveKey': result = await subtle.deriveKey(args[0] as AlgorithmIdentifier, args[1] as CryptoKey, args[2] as AlgorithmIdentifier, args[3] as boolean, args[4] as KeyUsage[]); break;
        case 'wrapKey': result = await subtle.wrapKey(args[0] as KeyFormat, args[1] as CryptoKey, args[2] as CryptoKey, args[3] as AlgorithmIdentifier); break;
        case 'unwrapKey': result = await subtle.unwrapKey(args[0] as KeyFormat, args[1] as BufferSource, args[2] as CryptoKey, args[3] as AlgorithmIdentifier, args[4] as AlgorithmIdentifier, args[5] as boolean, args[6] as KeyUsage[]); break;
        default: throw new TypeError('Unsupported Web Crypto operation');
      }
      return { value: encode(result) };
    } catch (error) {
      return { failure: { name: error instanceof Error || error instanceof DOMException ? error.name : 'Error', message: String(error instanceof Error || error instanceof DOMException ? error.message : error) } };
    }
  };
}
