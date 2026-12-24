import { createNodeCodec } from "../../src/compression.ts";

const codecs = new Map();
let id = 0;
const bound = (size) => globalThis.__serviceBound(size, "compression");
const open = (direction, format, level, chunkSize, extended, maximum = 0x7fffffff) =>
  createNodeCodec(
    { direction, format, level, chunkSize, ...extended, windowBits: extended.windowBits ?? 15 },
    maximum,
    bound
  );
globalThis.__services.codecs = async (operation, args) => {
  if (operation === "zlibOpen") {
    const codec = await open(...args);
    codecs.set(++id, { codec, input: 0, output: 0 });
    return id;
  }
  if (operation === "zlibSync") {
    const [direction, format, input, level, chunkSize, maximum, extended] = args;
    bound(input.length);
    const codec = await open(direction, format, level, chunkSize, extended, maximum ?? 0x7fffffff);
    const chunks = [];
    let length = 0;
    try {
      for await (const chunk of codec.push(Uint8Array.from(input), true)) {
        length += chunk.length;
        if (maximum !== null && length > maximum)
          throw Object.assign(new RangeError("Compression output exceeds maxOutputLength"), {
            code: "ERR_BUFFER_TOO_LARGE"
          });
        bound(length);
        chunks.push(chunk);
      }
    } finally {
      codec.close();
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return Array.from(bytes);
  }
  const entry = codecs.get(args[0]);
  if (operation === "zlibClose") {
    if (entry) {
      await entry.iterator?.return();
      entry.codec.close();
      codecs.delete(args[0]);
    }
    return null;
  }
  if (!entry) throw new Error("Invalid compression handle");
  if (operation === "zlibPush") {
    if (entry.iterator) throw new Error("Compression output is still pending");
    entry.input += args[1].length;
    bound(entry.input);
    if (!entry.codec.complete) entry.iterator = entry.codec.push(Uint8Array.from(args[1]), args[2]);
    return null;
  }
  const next = await entry.iterator?.next();
  if (!next || next.done) {
    delete entry.iterator;
    return null;
  }
  entry.output += next.value.length;
  bound(entry.output);
  return Array.from(next.value);
};
