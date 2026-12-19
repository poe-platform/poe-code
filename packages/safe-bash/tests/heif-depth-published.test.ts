import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeImage } from "../src/image-ast.js";

test("the bundled image SDK retains 12-bit HEIC samples for 8-bit and 16-bit exports", () => {
  const input = readFileSync(new URL("../../image-ast/src/fixtures/heif/depth12.heic", import.meta.url));
  const image = decodeImage(input);
  assert.deepEqual([...image.data.slice(0, 4)], [32, 65, 96, 255]);
  assert.deepEqual([...image.data16!.slice(0, 4)], [8352, 16592, 24752, 65535]);
});
