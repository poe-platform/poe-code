import assert from "node:assert/strict";
import test from "node:test";
import { parseId3, probeId3Source } from "../src/audio-ast.js";

test("bundled Audio AST preserves recorded ID3v2 title whitespace", async () => {
  // FFprobe 5.1.4 recorded title and artist, Latin-1 TIT2 and UTF-8 TPE1.
  const bytes = Buffer.from("4944330400000000002354495432000000080000002054756e6520205450453100000007000003417274697374", "hex");
  const tags = { title: " Tune  ", artist: "Artist" };
  assert.deepEqual(parseId3(bytes).tags, tags);
  assert.deepEqual((await probeId3Source({ size: bytes.length,
    async read(offset, length) { return bytes.subarray(offset, offset + length); }
  })).tags, tags);
});
