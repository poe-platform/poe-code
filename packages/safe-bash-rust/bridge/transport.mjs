import { Buffer } from "node:buffer";

export const MAX_FRAME_BYTES = 64 * 1024 * 1024;

// The envelope carries correlation IDs; its payload is the shared FUSE wire
// format. A single write keeps concurrent replies from interleaving bytes.
export async function writeFrame(output, type, id, payload) {
  if (payload.byteLength > MAX_FRAME_BYTES) throw new Error("Bridge frame exceeds limit");
  const frame = Buffer.allocUnsafe(9 + payload.byteLength);
  frame.writeUInt32LE(payload.byteLength, 0);
  frame.writeUInt8(type, 4);
  frame.writeUInt32LE(id, 5);
  frame.set(payload, 9);
  await new Promise((resolve, reject) => {
    output.write(frame, error => error ? reject(error) : resolve());
  });
}

export async function* readFrames(input) {
  const chunks = input[Symbol.asyncIterator]();
  let chunk = Buffer.alloc(0), offset = 0;
  async function read(length, allowEnd = false) {
    const bytes = Buffer.allocUnsafe(length);
    let written = 0;
    while (written < length) {
      if (offset === chunk.byteLength) {
        const next = await chunks.next();
        if (next.done) {
          if (allowEnd && written === 0) return undefined;
          throw new Error("Truncated bridge frame");
        }
        chunk = next.value;
        offset = 0;
      }
      const count = Math.min(length - written, chunk.byteLength - offset);
      bytes.set(chunk.subarray(offset, offset + count), written);
      written += count;
      offset += count;
    }
    return bytes;
  }
  try {
    for (;;) {
      const header = await read(9, true);
      if (!header) return;
      const length = header.readUInt32LE(0);
      if (length > MAX_FRAME_BYTES) throw new Error("Bridge frame exceeds limit");
      yield { type: header.readUInt8(4), id: header.readUInt32LE(5), payload: await read(length) };
    }
  } finally {
    await chunks.return?.();
  }
}
