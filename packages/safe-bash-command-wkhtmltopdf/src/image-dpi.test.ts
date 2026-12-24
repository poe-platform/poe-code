import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument, PdfMemoryBudget, encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf, type WkhtmltopdfCommandOptions } from "./index.js";

const pixels = new Uint8Array(288 * 144 * 4);
for (let y = 0; y < 144; y++) {
  for (let x = 0; x < 288; x++) pixels.set(x < 144 ? [255, 0, 0, 255] : [0, 0, 255, 128], (y * 288 + x) * 4);
}
const source = `data:image/png;base64,${Buffer.from(encodePng({ width: 288, height: 144, data: pixels })).toString("base64")}`;
const image = `<img style="width:72pt;height:36pt" src="${source}">`;
const html = `<p>Before</p>${image}<p>After</p>`;

async function fixture(input = html, args: string[] = ["--image-dpi", "72"], budget = new PdfMemoryBudget(16 * 1024 * 1024)) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", new TextEncoder().encode(input));
  await writeFuseFile(fs, "/output.pdf", new TextEncoder().encode("KEEP"));
  const controller = new AbortController();
  const stderr: Uint8Array[] = [];
  return {
    controller, budget,
    context: {
      command: "wkhtmltopdf", env: {}, fs, cwd: "/", signal: controller.signal, memoryBudget: budget,
      args: [...args, "input.html", "output.pdf"], stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } },
    },
    diagnostics: () => Buffer.concat(stderr).toString(),
    output: () => readFuseFile(fs, "/output.pdf"),
  };
}

// Recorded with wkhtmltopdf 0.12.6 (patched Qt), --quiet
// --disable-smart-shrinking, the 288x144 RGBA image above at 72pt x 36pt.
// Qt's device-coordinate rounding loses one pixel of height when reducing.
for (const [dpi, nativeDimensions] of [[undefined, [288, 144]], [72, [72, 35]], [144, [144, 71]], [600, [288, 144]]] as const) {
  test(`image DPI ${dpi ?? "default"} matches the recorded native resolution cap`, async () => {
    const f = await fixture(html, dpi === undefined ? [] : ["--image-dpi", String(dpi)]);
    const result = await runWkhtmltopdf(f.context);
    assert.equal(result.exitCode, 0, f.diagnostics());
    assert.equal(f.diagnostics(), "");
    const page = PdfDocument.load(await f.output()).getPage(0);
    const [image] = page.evaluateDisplayList().images;
    assert.ok(image);
    assert.equal(image.width, nativeDimensions[0]);
    assert.ok(Math.abs(image.height - nativeDimensions[1]) <= 1);
    assert.deepEqual(image.matrix.slice(0, 4), [72, 0, 0, 36]);
    assert.deepEqual(Array.from(image.decodedRgba!.slice(0, 4)), [255, 0, 0, 255]);
    assert.deepEqual(Array.from(image.decodedRgba!.slice(-4)), [0, 0, 255, 128]);
    assert.ok(page.extractText().includes("Before"));
    assert.ok(page.extractText().includes("After"));
    assert.equal(f.budget.liveBytes, 0);
  });
}

test("command entry point caps table images without upscaling low-resolution images", async () => {
  const small = `data:image/png;base64,${Buffer.from(encodePng({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) })).toString("base64")}`;
  const f = await fixture(`<table><tr><td><img width="72" height="36" src="${source}"><img width="72" height="36" src="${small}"></td></tr></table>`);
  assert.equal((await createWkhtmltopdfCommand().execute(f.context)).exitCode, 0, f.diagnostics());
  const images = PdfDocument.load(await f.output()).getPage(0).evaluateDisplayList().images;
  assert.deepEqual(images.map(image => [image.width, image.height]), [[72, 36], [1, 1]]);
  for (const image of images) assert.deepEqual(image.matrix.slice(0, 4), [72, 0, 0, 36]);
});

for (const [name, input, args, limits] of [
  ["invalid DPI", html, ["--image-dpi", "0"], {}],
  ["invalid PNG", '<img src="data:image/png;base64,AAAA">', ["--image-dpi", "72"], {}],
  ["resampling work budget", html, ["--image-dpi", "72"], { resources: { maxWork: 10000 } }],
  ["resampling retained budget", html, ["--image-dpi", "72"], { resources: { maxRetainedBytes: 65536 } }],
  ["output budget", html, ["--image-dpi", "72"], { maxOutputBytes: 1 }],
  ["input budget", html, ["--image-dpi", "72"], { resources: { maxInputBytes: 1 } }],
] satisfies [string, string, string[], WkhtmltopdfCommandOptions["limits"]][]) {
  test(`${name} preserves existing output with image DPI`, async () => {
    const f = await fixture(input, args);
    assert.equal((await runWkhtmltopdf(f.context, { limits })).exitCode, 1);
    assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
    assert.equal(f.budget.liveBytes, 0);
  });
}

test("image DPI decoding shares caller memory and retires it on failure", async () => {
  const f = await fixture(html, ["--image-dpi", "72"], new PdfMemoryBudget(128 * 1024));
  await assert.rejects(runWkhtmltopdf(f.context), { code: "E_LIMIT" });
  assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
  assert.equal(f.budget.liveBytes, 0);
});

test("image DPI rendering remains cancellable and preserves output", async () => {
  const f = await fixture();
  const reason = new Error("cancel image rendering");
  const pending = runWkhtmltopdf(f.context);
  setTimeout(() => f.controller.abort(reason), 0);
  await assert.rejects(pending, error => error === reason);
  assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
  assert.equal(f.budget.liveBytes, 0);
});

test("image DPI accepts the reported text-only invocation", async () => {
  const f = await fixture('<!doctype html><meta charset="utf-8"><title>Audit</title><h1>Hello</h1><p>A compact paragraph with <b>bold</b> text.</p>');
  assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0, f.diagnostics());
  assert.ok(PdfDocument.load(await f.output()).getPage(0).extractText().includes("Hello"));
});

test("downsampling averages fine detail without bleeding transparent colors", async () => {
  const data = new Uint8Array(8 * 4 * 4);
  for (let i = 0; i < 32; i++) data.set(i % 2 ? [0, 0, 255, 0] : [255, 0, 0, 255], i * 4);
  const src = Buffer.from(encodePng({ width: 8, height: 4, data })).toString("base64");
  const f = await fixture(`<img style="width:2pt;height:1pt" src="data:image/png;base64,${src}">`);
  assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0, f.diagnostics());
  const [image] = PdfDocument.load(await f.output()).getPage(0).evaluateDisplayList().images;
  assert.deepEqual([image!.width, image!.height], [2, 1]);
  assert.deepEqual(Array.from(image!.decodedRgba!), [255, 0, 0, 128, 255, 0, 0, 128]);
});

for (const zoom of [0.5, 2]) {
  test(`image DPI uses final physical dimensions with zoom ${zoom}`, async () => {
    const f = await fixture(`${image}<table><tr><td><img width="72" height="36" src="${source}"></td></tr></table>`, ["--image-dpi", "72", "--zoom", String(zoom)]);
    assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0, f.diagnostics());
    const images = PdfDocument.load(await f.output()).getPage(0).evaluateDisplayList().images;
    assert.equal(images.length, 2);
    for (const image of images) {
      assert.deepEqual([image.width, image.height], [72 * zoom, 36 * zoom]);
      assert.deepEqual(image.matrix.slice(0, 4), [72 * zoom, 0, 0, 36 * zoom]);
    }
  });
}
