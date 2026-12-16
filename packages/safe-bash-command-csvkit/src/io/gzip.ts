import { crc32 } from "safe-bash-checksum-engine/crc32";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { ByteSource } from "../contracts.js";
import { PythonException } from "../diagnostics/index.js";
import { bytesRepr } from "../python-text.js";
import type { GzipCodec } from "./compression.js";

export const truncatedCompression = () => new PythonException("EOFError", "Compressed file ended before the end-of-stream marker was reached");

/** Python GzipFile framing around the shared bounded raw inflater. */
export async function* gzipMembers(codec: GzipCodec, reader: InstanceType<GzipCodec["CodecReader"]>, signal: AbortSignal, admit: () => void): ByteSource {
  let reads = 0;
  async function read(length: number): Promise<Uint8Array> {
    const bytes = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      if (++reads % 1024 === 0) await yieldTurn(signal);
      const chunk = await reader.chunk();
      if (!chunk) break;
      const count = Math.min(chunk.length, length - offset);
      bytes.set(chunk.subarray(0, count), offset);
      offset += count;
      reader.restore(chunk.subarray(count));
    }
    return bytes.subarray(0, offset);
  }
  async function required(length: number): Promise<Uint8Array> {
    const bytes = await read(length);
    if (bytes.length !== length) throw truncatedCompression();
    return bytes;
  }
  let members = 0;
  for (;;) {
    let first = await read(1);
    // Python accepts zero padding only after a complete member.
    while (members && first[0] === 0) first = await read(1);
    if (!first.length) return;
    admit();
    const magic = Uint8Array.from([...first, ...await read(1)]);
    if (magic.length !== 2 || magic[0] !== 31 || magic[1] !== 139)
      throw new PythonException("BadGzipFile", `Not a gzipped file (${bytesRepr(magic)})`);
    const header = await required(8);
    if (header[0] !== 8) throw new PythonException("BadGzipFile", "Unknown compression method");
    const flags = header[1]!;
    if (flags & 4) {
      const length = await required(2);
      await required(length[0]! | length[1]! << 8);
    }
    for (const flag of [8, 16]) if (flags & flag) {
      while ((await required(1))[0] !== 0) { /* Skip bounded filename/comment bytes. */ }
    }
    // GzipFile ignores reserved flags and the optional header CRC.
    if (flags & 2) await required(2);
    let crc = 0, size = 0;
    try {
      for await (const chunk of codec.codec(reader, { mode: "inflate-raw", chunkSize: 64 * 1024 }, signal)) {
        crc = crc32(chunk, crc);
        size = (size + chunk.length) >>> 0;
        yield chunk;
      }
    } catch (failure) {
      if (failure instanceof Error && failure.message === "unexpected end of file") throw truncatedCompression();
      if (failure instanceof Error && "code" in failure && failure.code === "Z_DATA_ERROR")
        throw new PythonException("error", `Error -3 while decompressing data: ${failure.message}`);
      throw failure;
    }
    const trailer = await required(8);
    const view = new DataView(trailer.buffer, trailer.byteOffset, trailer.length);
    const expected = view.getUint32(0, true);
    if (expected !== crc) throw new PythonException("BadGzipFile", `CRC check failed 0x${expected.toString(16)} != 0x${crc.toString(16)}`);
    if (view.getUint32(4, true) !== size) throw new PythonException("BadGzipFile", "Incorrect length of data produced");
    members++;
  }
}
