import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMp4, probeMp4Source } from "./index.js";

it("decodes a QuickTime Pascal handler name in both MP4 readers", async () => {
  const bytes = readFileSync(new URL("./fixtures/explicit-pixel-aspect.mov", import.meta.url));
  assert.equal(parseMp4(bytes).tracks[0]?.handlerName, "VideoHandler");
  const result = await probeMp4Source({
    size: bytes.length,
    async read(offset, length) { return bytes.subarray(offset, offset + Math.min(length, 7)); }
  }, { syncSamples() {
    const keys = new Set<number>();
    return { add(value) { keys.add(value); }, has(value) { return keys.has(value); } };
  } });
  let count = 0;
  for await (const stream of result.streams) {
    count++;
    const name = stream.tags?.handler_name;
    assert.ok(name && typeof name !== "string");
    let text = "";
    for await (const chunk of name.chunks()) text += chunk;
    assert.equal(text, "VideoHandler");
  }
  assert.equal(count, 1);
});
