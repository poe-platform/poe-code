import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { FlacTags } from "./flac-tags.js";

for (const options of [{ flac: true }, { raw: true }]) {
  it(`combines case variants across key pages with bounded reads: ${JSON.stringify(options)}`, async () => {
    const key = "custom".repeat(4000), encoder = new TextEncoder();
    const comments = [encoder.encode(`${key.toUpperCase()}=01`), encoder.encode(`${key}=02`)];
    const bytes = new Uint8Array(comments[0]!.length + comments[1]!.length);
    bytes.set(comments[0]!); bytes.set(comments[1]!, comments[0]!.length);
    let readBytes = 0;
    const tags = new FlacTags({ size: bytes.length, async read(offset, length) {
      expect(length).toBeLessThanOrEqual(16384);
      readBytes += length;
      return bytes.subarray(offset, offset + length);
    } }, { fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal }, options);
    try {
      await tags.add({ offset: 0, length: comments[0]!.length, block: 0 });
      await tags.add({ offset: comments[0]!.length, length: comments[1]!.length, block: 0 });
      const entries = [];
      for await (const entry of tags.entries()) {
        let name = "", value = "";
        for await (const part of entry.key()) name += part;
        for await (const part of entry.text()) value += part;
        entries.push([name, value]);
      }
      expect(tags.count).toBe(1);
      expect(entries).toEqual([[key, "01;02"]]);
      expect(readBytes).toBeLessThanOrEqual(bytes.length * 3);
    } finally { await tags.close(); }
  });
}
