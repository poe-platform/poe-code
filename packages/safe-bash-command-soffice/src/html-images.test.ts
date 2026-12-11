import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const fixture = new Uint8Array(readFileSync(new URL("./fixtures/html-image/input.html", import.meta.url)));
const oracle = PdfDocument.load(new Uint8Array(readFileSync(new URL("./fixtures/html-image/wasm.pdf", import.meta.url))));
const previous = Uint8Array.of(1, 2, 3);
const modes = ["sync", "async", "filesystem", "command"] as const;
async function convert(mode: typeof modes[number], input: Uint8Array) {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/doc.html", input], ["/doc.pdf", previous]]);
  await writeFuseFile(fs, "/doc.html", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.html"];
  let stderr = "";
  const sink = {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }};
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : mode === "filesystem"
    ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: sink})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: sink});
  assert.deepEqual(mode === "sync" || mode === "async" ? files.get("/doc.html") : await readFuseFile(fs, "/doc.html"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.html", "doc.pdf"]);
  return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output: mode === "sync" || mode === "async" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf")};
}

for (const mode of modes) it(`preserves the HTML PNG pixels, dimensions and document order (${mode})`, async () => {
  const result = await convert(mode, fixture);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(result.output), display = pdf.getPage(0).evaluateDisplayList();
  const expected = oracle.getPage(0).evaluateDisplayList().images[0]!;
  assert.equal(pdf.pageCount, 1);
  assert.equal(display.images.length, 1);
  const image = display.images[0]!;
  assert.deepEqual([image.width, image.height], [40, 40]);
  assert.deepEqual(image.decodedRgba, expected.decodedRgba);
  assert.deepEqual(image.matrix.slice(0, 4), [30, 0, 0, 30]);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
  assert.ok(display.glyphs[0]!.baselineY > image.matrix[5]! + 30);
  assert.ok(display.glyphs.find(glyph => glyph.unicode === "A")!.baselineY < image.matrix[5]!);
});

const pixels = Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255);
const uri = `data:image/png;base64,${Buffer.from(encodePng({width: 2, height: 1, data: pixels.slice()})).toString("base64")}`;
for (const [attributes, size] of [["", [1.5, 0.75]], ['width="40"', [30, 15]], ['height="40"', [60, 30]], ['width="40" height="20"', [30, 15]]] as const)
  it(`uses PNG intrinsic size and HTML pixel dimensions (${attributes})`, async () => {
    const result = await convert("command", encode(`<p>Before<img src="${uri}" ${attributes}>After</p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    assert.equal(display.images.length, 1);
    assert.deepEqual(display.images[0]!.matrix.slice(0, 4), [size[0], 0, 0, size[1]]);
    assert.deepEqual(display.images[0]!.decodedRgba, pixels);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
  });

for (const mode of modes) it(`rejects invalid embedded PNG data without replacing output (${mode})`, async () => {
  for (const source of ["data:image/png;base64,!", "data:image/png;base64,", `data:image/png;base64,${btoa("not PNG")}`, uri.slice(0, -8)]) {
    const result = await convert(mode, encode(`<p>Before</p><img src="${source}"><p>After</p>`));
    assert.equal(result.exitCode, 1, source);
    assert.deepEqual(result.output, previous);
  }
});

it("keeps text-only HTML and external image references within the supplied input", async () => {
  for (const image of ["", '<img src="file:///secret.png">', '<img src="https://example.test/image.png">']) {
    const result = await convert("command", encode(`<p>Before</p>${image}<p>After</p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    assert.equal(display.images.length, 0);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
  }
});

for (const mode of ["cancel", "input budget", "output budget"] as const) it(`keeps HTML image conversion atomic on ${mode}`, async () => {
  const input = fixture.slice(), fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled");
  await writeFuseFile(fs, "/doc.html", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "read" && mode === "cancel") return async (...args: Parameters<typeof fs.read>) => {
      const bytes = await target.read(...args); controller.abort(failure); return bytes;
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.html"], {filesystem, signal: controller.signal,
    limits: mode === "input budget" ? {maxInputBytes: 10} : mode === "output budget" ? {maxOutputBytes: 10} : {},
    stdout: {async write() {}}, stderr: {async write() {}}}), error => mode === "cancel" ? error === failure : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/doc.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.html", "doc.pdf"]);
});
