import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

// The attached LibreOffice WASM control has two solid halves in an 80x40 SVG.
const rectangles = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40" viewBox="0 0 80 40"><rect width="40" height="40" fill="red"/><rect x="40" width="40" height="40" fill="blue"/></svg>';
const paths = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40" viewBox="10 20 40 20"><g transform="translate(10 20)"><path d="M0 0H20V20H0Z" fill="red"/><path transform="translate(20 0)" d="M0 0H20V20H0Z" fill="blue"/></g></svg>';
const encode = (text: string) => new TextEncoder().encode(text);
const html = (svg: string, attributes = "", percent = false) => `<p>Before</p><img ${attributes} src="data:image/svg+xml${percent ? ',' + encodeURIComponent(svg) : ';base64,' + btoa(svg)}"><p>After</p>`;
const previous = encode("previous PDF");
async function setup(source: string) {
  const fs = createMemoryFuseFileSystem(), input = encode(source);
  await writeFuseFile(fs, "/doc.html", input); await writeFuseFile(fs, "/doc.pdf", previous);
  return {fs, input};
}
for (const [name, svg, attributes, percent, size] of [
  ["attached graphic", rectangles, "", false, [60, 30]],
  ["path, transform and shifted viewBox", paths, "", false, [60, 30]],
  ["table cell", rectangles, "", false, [60, 30]],
  ["authored HTML width and percent encoding", paths, 'width="160"', true, [120, 60]],
] as const) it(`preserves SVG colors, dimensions and surrounding text: ${name}`, async () => {
  const {fs, input} = await setup(name === "table cell" ? `<table><tr><td>${html(svg, attributes, percent)}</td></tr></table>` : html(svg, attributes, percent)); let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.html"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/doc.html"), input);
  const page = PdfDocument.load(await readFuseFile(fs, "/doc.pdf")).getPage(0), display = page.evaluateDisplayList();
  assert.equal(display.images.length, 1, "SVG must paint a real graphic");
  const picture = display.images[0]!;
  assert.deepEqual(picture.matrix.slice(0, 4), [size[0], 0, 0, size[1]]);
  assert.deepEqual([picture.width, picture.height], [80, 40]);
  for (let y = 0; y < 40; y++) for (let x = 0; x < 80; x++) {
    assert.deepEqual(picture.decodedRgba!.slice((y * 80 + x) * 4, (y * 80 + x + 1) * 4), Uint8Array.from(x < 40 ? [255, 0, 0, 255] : [0, 0, 255, 255]));
  }
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
  assert.ok(display.glyphs[0]!.baselineY > picture.matrix[5] + size[1]);
  assert.ok(display.glyphs.find(glyph => glyph.unicode === "A")!.baselineY < picture.matrix[5]);
});
it("rejects external SVG resources without replacing output", async () => {
  const {fs, input} = await setup(html(rectangles.replace('</svg>', '<image href="https://example.test/secret.png"/><image href="file:///secret.png"/></svg>')));
  try {
    let stderr = "";
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/doc.html"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("External SVG resources are not supported"), stderr);
    assert.deepEqual(await readFuseFile(fs, "/doc.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.html", "doc.pdf"]);
  } finally {await fs.destroy();}
});
for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps SVG output atomic on ${failure}`, async () => {
  const {fs, input} = await setup(html(rectangles)), controller = new AbortController(), reason = new Error("cancel SVG");
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.html"], {
    filesystem: {...fs, async read(...args) {const bytes = await fs.read(...args); if (failure === "cancel") controller.abort(reason); return bytes;}}, signal: controller.signal,
    limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.html", "doc.pdf"]);
});

it("rejects oversized SVG surfaces before allocation and leaves output intact", async () => {
  const {fs, input} = await setup(html(rectangles.replace('width="80"', 'width="1000000000"')));
  let stderr = "";
  const result = await runSofficeFileCli(["--convert-to", "pdf", "/doc.html"], {filesystem: fs,
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("SVG pixel limit"), stderr);
  assert.deepEqual(await readFuseFile(fs, "/doc.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
it("cancels during SVG raster work without publishing output", async () => {
  const {fs, input} = await setup(html(rectangles.replace('width="80" height="40"', 'width="4096" height="2048"')));
  const controller = new AbortController(), reason = new Error("stop SVG raster");
  const timer = setTimeout(() => controller.abort(reason), 30);
  try {
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.html"], {filesystem: fs, signal: controller.signal,
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => error === reason);
  } finally {clearTimeout(timer);}
  assert.deepEqual(await readFuseFile(fs, "/doc.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
