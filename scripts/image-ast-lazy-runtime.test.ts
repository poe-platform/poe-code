import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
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

it("defers Bun PDF modules through raster work and loads them on first PDF use", () => {
  const result = execFileSync("bun", ["--smol", "-e", `
    import assert from "node:assert/strict";
    import {plugin} from "bun";
    import {readFileSync} from "node:fs";
    import {createMemoryFuseFileSystem, writeFuseFile} from "@poe-code/safe-fs/core";
    const loaded = [];
    plugin({name: "observe-pdf", setup(build) {
      build.onLoad({filter: /pdf-ast/}, args => { loaded.push(args.path); return {contents: readFileSync(args.path, "utf8"), loader: "js"}; });
    }});
    const {default: sharp, decodeImage, encodeImage} = await import("@poe-code/image-ast");
    const entry = import.meta.resolve("@poe-code/image-ast");
    const bufferedLoader = new URL("./pdf.bun.js", entry).pathname;
    const retainedLoader = new URL("./pdf-image.bun.js", entry).pathname;
    const unloaded = () => assert.deepEqual(loaded, [], "PDF loaded before PDF use");
    unloaded();
    const fs = createMemoryFuseFileSystem();
    try {
      const input = decodeImage(undefined, {create: {width: 16, height: 16, channels: 4, background: "red"}});
      const png = encodeImage(input, {format: "png"}).data;
      await writeFuseFile(fs, "/in.png", png);
      assert.equal((await sharp("/in.png", {filesystem: fs}).metadata()).width, 16);
      assert.equal(decodeImage(await sharp("/in.png", {filesystem: fs}).resize(8, 8).png().toBuffer()).width, 8);
      unloaded();
      assert.throws(() => decodeImage(new TextEncoder().encode("%PDF-1.7 invalid")));
      const cached = require.cache[bufferedLoader];
      assert.ok(cached);
      const pdf = encodeImage(input, {format: "pdf"}).data;
      assert.deepEqual(decodeImage(pdf).data, input.data);
      assert.equal(require.cache[bufferedLoader], cached);
      await writeFuseFile(fs, "/in.pdf", pdf);
      assert.equal((await sharp("/in.pdf", {filesystem: fs}).metadata()).width, 16);
      const retained = require.cache[retainedLoader];
      assert.ok(retained);
      assert.deepEqual(decodeImage(await sharp("/in.pdf", {filesystem: fs}).png().toBuffer()).data, input.data);
      await writeFuseFile(fs, "/bad.pdf", new TextEncoder().encode("%PDF-1.7 invalid"));
      await assert.rejects(sharp("/bad.pdf", {filesystem: fs}).metadata());
      assert.equal((await sharp("/in.pdf", {filesystem: fs}).metadata()).width, 16);
      assert.equal(require.cache[retainedLoader], retained);
    } finally { fs.destroy(); }
    console.log("ok");
  `], { cwd: "packages/image-ast", encoding: "utf8",
    env: {...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0"} });
  expect(result.trim()).toBe("ok");
});

it.each([false, true])("loads the Bun CCITT decoder on first TIFF use (retained=%s)", retained => {
  const result = execFileSync("bun", ["--smol", "-e", `
    import assert from "node:assert/strict";
    import sharp, {decodeImage, encodeImage} from "@poe-code/image-ast";
    import {createMemoryFuseFileSystem, writeFuseFile} from "@poe-code/safe-fs/core";
    const loader = new URL("./pdf.bun.js", import.meta.resolve("@poe-code/image-ast")).pathname;
    assert.equal(require.cache[loader], undefined);
    const fs = createMemoryFuseFileSystem();
    try {
      let cached;
      for (const width of [1, 7, 9, 23, 3001, 8193]) {
        const height = 5;
        const raw = Uint8Array.from({length: width * height}, (_, i) => {
          const x = i % width, y = Math.floor(i / width);
          return y === 0 ? 255 : y === 1 ? 0 : y === 2 ? x % 2 * 255 : x < width / 2 ? 255 : 0;
        });
        const input = decodeImage(sharp(raw, {raw: {width, height, channels: 1}}).png().toBufferSync());
        for (const tiffFillOrder of ["msb", "lsb"]) {
          const bytes = encodeImage(input, {format: "tiff", tiffCompression: "ccittfax4", tiffRowsPerStrip: 2, tiffFillOrder}).data;
          if (!cached) assert.equal(require.cache[loader], undefined);
          await writeFuseFile(fs, "/in.tif", bytes);
          const actual = ${retained} ? decodeImage(await sharp("/in.tif", {filesystem: fs}).png().toBuffer()) : decodeImage(bytes);
          assert.deepEqual(actual.data, input.data);
          cached ??= require.cache[loader];
          assert.ok(cached);
          assert.equal(require.cache[loader], cached);
        }
      }
    } finally { fs.destroy(); }
    console.log("ok");
  `], { cwd: "packages/image-ast", encoding: "utf8",
    env: {...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0"} });
  expect(result.trim()).toBe("ok");
});

it("loads the retained Bun PDF entry first for text and Flate image pages", () => {
  const result = execFileSync("bun", ["--smol", "-e", `
    import assert from "node:assert/strict";
    import {deflateSync} from "node:zlib";
    import sharp, {decodeImage} from "@poe-code/image-ast";
    import {createMemoryFuseFileSystem, writeFuseFile} from "@poe-code/safe-fs/core";
    const entry = import.meta.resolve("@poe-code/image-ast");
    const buffered = new URL("./pdf.bun.js", entry).pathname;
    const retained = new URL("./pdf-image.bun.js", entry).pathname;
    const content = "BT /F1 9 Tf 2 20 Td (PDF) Tj ET q 12 0 0 12 2 2 cm /Im1 Do Q";
    const pixels = deflateSync(Uint8Array.of(255, 0, 0));
    const stream = (bytes, dictionary = "") => Buffer.concat([Buffer.from("<< /Length " + bytes.length + " " + dictionary + " >>\\nstream\\n"), bytes, Buffer.from("\\nendstream")]);
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 32 32] /Resources << /Font << /F1 4 0 R >> /XObject << /Im1 5 0 R >> >> /Contents 6 0 R >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      stream(pixels, "/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /FlateDecode"),
      stream(Buffer.from(content))
    ];
    let pdf = Buffer.from("%PDF-1.7\\n");
    const offsets = [0];
    for (const [i, object] of objects.entries()) {
      offsets.push(pdf.length);
      pdf = Buffer.concat([pdf, Buffer.from((i + 1) + " 0 obj\\n"), Buffer.from(object), Buffer.from("\\nendobj\\n")]);
    }
    const xref = pdf.length;
    pdf = Buffer.concat([pdf, Buffer.from("xref\\n0 7\\n0000000000 65535 f \\n" + offsets.slice(1).map(n => String(n).padStart(10, "0") + " 00000 n \\n").join("") + "trailer\\n<< /Size 7 /Root 1 0 R >>\\nstartxref\\n" + xref + "\\n%%EOF\\n")]);
    const fs = createMemoryFuseFileSystem();
    try {
      assert.equal(require.cache[buffered], undefined);
      assert.equal(require.cache[retained], undefined);
      await writeFuseFile(fs, "/in.pdf", pdf);
      assert.equal((await sharp("/in.pdf", {filesystem: fs}).metadata()).width, 32);
      const cached = require.cache[retained];
      assert.ok(cached);
      assert.equal(require.cache[buffered], undefined);
      const rendered = decodeImage(await sharp("/in.pdf", {filesystem: fs}).png().toBuffer());
      assert.ok(rendered.data.some((byte, i) => i % 4 !== 3 && byte !== 255));
      assert.deepEqual(rendered.data, decodeImage(pdf).data);
      await writeFuseFile(fs, "/bad.pdf", new TextEncoder().encode("%PDF-1.7 invalid"));
      await assert.rejects(sharp("/bad.pdf", {filesystem: fs}).png().toBuffer());
      assert.deepEqual(decodeImage(await sharp("/in.pdf", {filesystem: fs}).png().toBuffer()).data, rendered.data);
      assert.equal(require.cache[retained], cached);
    } finally { fs.destroy(); }
    console.log("ok");
  `], { cwd: "packages/image-ast", encoding: "utf8",
    env: {...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0"} });
  expect(result.trim()).toBe("ok");
});

it("includes both PDF loaders when Bun bundles the package", () => {
  const result = execFileSync("bun", ["-e", `
    import assert from "node:assert/strict";
    const build = await Bun.build({entrypoints: [new URL(import.meta.resolve("@poe-code/image-ast")).pathname],
      target: "bun", write: false, metafile: true});
    assert.ok(build.success, String(build.logs));
    const inputs = Object.keys(build.metafile.inputs);
    for (const name of ["pdf.bun.js", "pdf-image.bun.js"])
      assert.ok(inputs.some(path => path.endsWith("/" + name)), "Unbundled PDF loader: " + name);
    console.log("ok");
  `], { cwd: "packages/image-ast", encoding: "utf8" });
  expect(result.trim()).toBe("ok");
});

it("keeps the portable and Bun image runtimes within the shared JavaScript payload budget", () => {
  const root = "packages/image-ast/dist";
  const bytes = readdirSync(root, { recursive: true }).filter(name => name.endsWith(".js"))
    .reduce((total, name) => total + statSync(path.join(root, name)).size, 0);
  // The HEIF runtime must fit once alongside both entrypoints, not twice.
  expect(bytes).toBeLessThan(30 * 1024 * 1024);
});
