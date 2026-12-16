import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("loads the Bun HEIF runtime only for HEIF pixels and reuses its module", () => {
  const result = execFileSync("bun", ["--smol", "-e", `
    import assert from "node:assert/strict";
    import {decodeImage, encodeImage} from "@poe-code/image-ast";
    import * as portable from "@poe-code/image-ast/portable";
    assert.equal(portable.encodeImage, encodeImage);
    const entry = import.meta.resolve("@poe-code/image-ast");
    assert.ok(entry.endsWith("/index.bun.js"));
    const runtime = new URL("./codecs/heif-runtime/runtime.js", entry).pathname;
    assert.equal(require.cache[runtime], undefined);
    const input = decodeImage(undefined, {create: {width: 16, height: 16, channels: 4, background: "red"}});
    const png = encodeImage(input, {format: "png"}).data;
    assert.equal(decodeImage(png).width, 16);
    assert.equal(require.cache[runtime], undefined);
    const avif = encodeImage(input, {format: "avif", lossless: true}).data;
    const cached = require.cache[runtime];
    assert.ok(cached);
    assert.equal(decodeImage(avif).width, 16);
    assert.equal(require.cache[runtime], cached);
    assert.deepEqual(encodeImage(input, {format: "png"}).data, png);
    console.log("ok");
  `], { cwd: "packages/image-ast", encoding: "utf8",
    env: {...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0"} });
  expect(result.trim()).toBe("ok");
});
