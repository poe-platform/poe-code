import { loadWasm } from "#compression-wasm";
import type { RawCodecFactory, RawCodecModule } from "./types.js";

const create: RawCodecFactory = (wasi) => {
  let diagnostics = "";
  const decoder = new TextDecoder();
  const unavailable = (): never => { throw new Error("bzip2 attempted an unavailable host operation"); };
  const module = new WebAssembly.Instance(loadWasm(), {
    wasi_snapshot_preview1: {
      ...wasi,
      environ_get: unavailable,
      environ_sizes_get: unavailable,
      proc_exit: unavailable,
      fd_write(fd: number, vectors: number, count: number, written: number): number {
        if (fd !== 2) return 8;
        const memory = module.exports.memory as WebAssembly.Memory;
        const view = new DataView(memory.buffer);
        let size = 0;
        for (let i = 0; i < count; i++) {
          const pointer = view.getUint32(vectors + i * 8, true);
          const length = view.getUint32(vectors + i * 8 + 4, true);
          if (diagnostics.length + length > 65536) throw new Error("bzip2 diagnostic buffer exceeded");
          diagnostics += decoder.decode(new Uint8Array(memory.buffer, pointer, length));
          size += length;
        }
        view.setUint32(written, size, true);
        return 0;
      },
    },
  });
  return {
    ...module.exports,
    diagnostics() {
      const text = diagnostics;
      diagnostics = "";
      return text;
    },
  } as unknown as RawCodecModule;
};
export default create;
