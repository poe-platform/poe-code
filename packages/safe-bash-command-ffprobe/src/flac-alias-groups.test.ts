import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { FlacTags } from "./flac-tags.js";

for (const [original, converted] of [["TRACKNUMBER", "track"], ["DISCNUMBER", "disc"], ["ALBUMARTIST", "album_artist"], ["DESCRIPTION", "comment"]] as const) {
  for (const [groups, expected] of [
    [[[`${converted}=02`, `${original}=01`]], "01"],
    [[[`${original}=01`, `${original.toLowerCase()}=02`]], "01;02"],
    [[[`${original}=01`, `${converted}=02`, `${original}=03`]], "02"],
    [[[`${converted}=02`, `${original}=01`, `${converted}=03`]], "01"],
    [[[`${original}=01`, `${converted}=`]], ""],
    [[[`${original}=01`, `${converted}=02`], [`${original}=03`]], "03"],
    [[[`${original}=01`, `${converted}=02`], [`${converted}=03`, `${original}=04`, `${converted}=05`]], "04"]
  ] as const) it(`groups ${original} before converting ${JSON.stringify(groups)}`, async () => {
    const bytes = new TextEncoder().encode(groups.flat().join(""));
    const tags = new FlacTags({ size: bytes.length, async read(offset, length) {
      expect(length).toBeLessThanOrEqual(16384);
      return bytes.subarray(offset, offset + length);
    } }, { fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal }, { flac: true });
    try {
      let offset = 0;
      for (const [block, comments] of groups.entries()) for (const comment of comments) {
        const length = new TextEncoder().encode(comment).length;
        await tags.add({ block, offset, length }); offset += length;
      }
      const result: Record<string, string> = {};
      for await (const entry of tags.entries()) {
        let key = "", value = "";
        for await (const part of entry.key()) key += part;
        for await (const part of entry.text()) value += part;
        result[key] = value;
      }
      expect(result).toEqual({ [converted]: expected });
    } finally { await tags.close(); }
  });
}
