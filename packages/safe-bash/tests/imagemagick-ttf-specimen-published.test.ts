import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync, inflateSync } from "node:zlib";
import { test } from "node:test";
import { toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";
import reference from "./fixtures/imagemagick/ttf-specimen.json" with { type: "json" };

const font = gunzipSync(readFileSync(new URL("./fixtures/imagemagick/DejaVuSans.ttf.gz", import.meta.url)));

for (const input of ["TTF:/local.ttf", "/local.ttf", "label:A"]) {
  test(`bundled ImageMagick renders the recorded local font: ${input}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/local.ttf", font);
    let stdout = "", stderr = "";
    const label = input === "label:A";
    const result = await createMagickCommand({ limits: { maxFileBytes: 2 * 1024 * 1024, timeoutMs: 4000 } }).execute({
      command: "magick", fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
      args: ["-font", "/local.ttf", ...(label ? ["-pointsize", "12", "-size", "24x16", input] : [input, "-format", "%m:%w,%h;", "-write", "info:/canvas.meta", "-thumbnail", "64x64"]),
        "-depth", "8", "-write", "RGBA:/out.raw", "-format", label ? "%w,%h" : "%m:%w,%h;", "info:/out.meta"],
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.equal(stderr, "");
    const expected = label ? reference.label : reference.specimen;
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.meta")).toString(), expected.metadata);
    const pixels = Buffer.from(await readFuseFile(fs, "/out.raw"));
    assert.deepEqual(pixels, inflateSync(Buffer.from(label ? reference.label.rgbaDeflate : reference.specimen.bundledRgbaDeflate, "base64")));
    if (!label) {
      assert.equal(Buffer.from(await readFuseFile(fs, "/canvas.meta")).toString(), "TTF:800,480;");
      // The older native build uses different multi-character advances. Preserve
      // its exact capture and compare the specimen's occupied rows and opacity;
      // the complete raster above protects the current FreeType-only layout.
      const native = inflateSync(Buffer.from(reference.specimen.rgbaDeflate, "base64"));
      assert.equal(pixels.length, 64 * 38 * 4);
      for (let y = 0; y < 38; y++) {
        const start = y * 64 * 4, end = start + 64 * 4;
        assert.equal(pixels.subarray(start, end).some(value => value !== 255), native.subarray(start, end).some(value => value !== 255));
      }
      assert.ok(pixels.every((value, index) => index % 4 !== 3 || value === 255));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/local.ttf")), font);
  });
}

for (const { name, settings, input, limits, diagnostic } of [
  { name: "missing font", settings: [], input: "TTF:/missing.ttf", diagnostic: "unable to open image" },
  { name: "invalid font", settings: [], input: "TTF:/invalid.ttf", diagnostic: "unable to read font" },
  { name: "canvas width", settings: ["-limit", "width", "799"], input: "TTF:/local.ttf", diagnostic: "exceeds limit" },
  { name: "pixel cache", settings: ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], input: "TTF:/local.ttf", diagnostic: "cache resources exhausted" },
  { name: "input budget", settings: [], input: "TTF:/local.ttf", limits: { maxInputBytes: font.length - 1 }, diagnostic: "input limit" },
]) {
  test(`TTF specimen refuses ${name} without replacing output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const keep = Buffer.from("KEEP");
    await writeFuseFile(fs, "/local.ttf", font);
    await writeFuseFile(fs, "/invalid.ttf", Uint8Array.of(0, 1, 0, 0, 0));
    await writeFuseFile(fs, "/out.raw", keep);
    let stderr = "";
    const result = await createMagickCommand({ limits: { ...limits, timeoutMs: 4000 } }).execute({
      command: "magick", fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
      args: [...settings, "-font", "/local.ttf", input, "-thumbnail", "64x64", "-depth", "8", "RGBA:/out.raw"],
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes(diagnostic), stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), keep);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/local.ttf")), font);
  });
}
