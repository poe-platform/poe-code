import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import measurements from "./fixtures/docx-story-bidi-origin/metrics.json" with {type: "json"};

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-story-bidi-origin/${name}.docx`, import.meta.url)));
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
// Recorded actual Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0 (LibreOfficeDev 24.8.8.0.0).
// Both paragraph directions retain their recorded per-glyph paint origins.
for (const route of ["command", "sync"] as const)
for (const sample of measurements)
test(`story bidi paint origin: ${sample.name} (${route})`, async () => {
  const input = await fixture(sample.name), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const page = pdf.getPage(0);
    assert.equal(pdf.pageCount, sample.reference.pages);
    assert.equal(page.width, sample.reference.width);
    assert.equal(page.height, sample.reference.height);
    const actual = page.evaluateDisplayList().glyphs.map(g => ({char: g.unicode,
      font: g.fontName.split("+").at(-1)!.replaceAll("-", ""), size: g.fontSize, x: g.matrix[4], y: g.baselineY}));
    const expected = sample.reference.glyphs;
    const target = sample.script === "latin" ? "A" : "א";
    assert.ok(Math.abs(actual.find(g => g.char === target)!.x - expected.find(g => g.char === target)!.x) < 1e-10,
      "recorded WASM target X, allowing only floating-point addition noise");
    const visual = (a: {x: number; y: number}, b: {x: number; y: number}) => b.y - a.y || a.x - b.x;
    actual.sort(visual);
    const ordered = [...expected].sort(visual);
    assert.equal(actual.length, ordered.length);
    for (const [i, glyph] of actual.entries()) {
      const control = ordered[i]!;
      assert.equal(glyph.char, control.char);
      assert.equal(glyph.font, control.font);
      assert.equal(glyph.size, control.size);
      // Sync serializes PDF coordinates to six decimals. This is only the
      // serialization bound for controls; target X above only allows addition noise.
      assert.ok(Math.abs(glyph.x - control.x) < 0.000001, `${glyph.char} x: ${glyph.x} vs ${control.x}`);
      assert.ok(Math.abs(glyph.y - control.y) < 0.000001, `${glyph.char} y: ${glyph.y} vs ${control.y}`);
    }
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(),
      route === "command" ? ["input.docx", "input.pdf"] : ["input.docx"]);
  } finally {await fs.destroy();}
});

for (const direction of ["ltr", "rtl"] as const)
for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
test(`${direction} Hebrew story preserves bounded storage and atomic output on ${failure}`, async t => {
  const input = await fixture(`footer-${direction}-hebrew-18`), saved = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>();
  let created = 0, closed = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    fs.createAnonymous = async (...params) => {const entry = await createAnonymous(...params); scratch.add(entry.fh); created++; return entry;};
    fs.release = async (...params) => {if (scratch.delete(params[1])) closed++; return release(...params);};
    const write = PagedStorage.prototype.write;
    let writes = 0;
    t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384);
      if (++writes === 8) {
        if (failure === "storage failure") throw stopped;
        if (failure === "cancel conversion") controller.abort(stopped);
      }
      return write.call(this, position, bytes);
    });
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    const operation = async () => createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "storage failure") assert.equal((await operation()).exitCode, 1);
    else await assert.rejects(operation, error => failure.endsWith("limit")
      ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === stopped);
    if (failure !== "input limit") assert.ok(writes >= 8, "reached retained conversion storage");
    assert.equal(closed, created);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["command", "sync"] as const)
test(`ODT story retains its existing glyph origin (${route})`, async () => {
  const xml = `<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:styles><style:style style:name="rtl" style:family="paragraph"><style:paragraph-properties style:writing-mode="rl-tb"/><style:text-properties style:font-name="DejaVu Sans" fo:font-size="18pt"/></style:style></office:styles><office:master-styles><style:master-page style:name="Standard"><style:header><text:p text:style-name="rtl">א</text:p></style:header></style:master-page></office:master-styles><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document>`;
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(xml), "styles.xml": new TextEncoder().encode(xml)});
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.odt", input]]);
  const args = ["--convert-to", "pdf", "/input.odt"];
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const target = pdf.getPage(0).evaluateDisplayList().glyphs.find(g => g.unicode === "א")!;
    // Recorded unchanged source control, not a new ODT parity claim.
    assert.equal(target.matrix[4], 54);
    assert.equal(target.baselineY, route === "command" ? 739.3 : 720.1);
  } finally {await fs.destroy();}
});
