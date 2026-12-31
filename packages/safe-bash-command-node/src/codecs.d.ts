declare module '#node-codecs' {
  class Codec {
    constructor(options: {level: number; chunkSize: number; windowBits: number; raw: boolean; dictionary?: Uint8Array; strategy?: number});
    onData: (bytes: Uint8Array) => void;
    push(bytes: Uint8Array, final: boolean): boolean;
    err: number;
    msg: string;
    ended: boolean;
  }
  export { Codec as Deflate, Codec as Inflate };
  export function compress(bytes: Uint8Array, options: {mode: number; quality: number; lgwin: number}): Promise<Uint8Array | null>;
  export function decompress(bytes: Uint8Array, maximum: number): Uint8Array;
}

declare module '#node-crypto' { const source: string; export default source; }
