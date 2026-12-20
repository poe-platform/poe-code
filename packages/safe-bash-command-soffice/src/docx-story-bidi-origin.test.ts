import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import measurements from "./fixtures/docx-story-bidi-origin/metrics.json" with {type: "json"};
import alignment from "./fixtures/docx-story-bidi-alignment/metrics.json" with {type: "json"};

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-story-bidi-origin/${name}.docx`, import.meta.url)));
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
// Recorded actual Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0 (LibreOfficeDev 24.8.8.0.0).
// RTL stories retain the independent paint residual after integer alignment.
for (const route of ["command", "sync"] as const)
for (const sample of measurements)
test(`LTR story bidi paint origin: ${sample.name} (${route})`, async () => {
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
    const expected = (sample.host === "body" ? sample.reference : sample.before).glyphs.map(g => ({...g}));
    if (sample.host !== "body" && sample.direction === "rtl") {
      const measured = alignment.find(value => value.host === sample.host && value.script === sample.script && value.size === sample.size)!;
      const target = expected.find(g => g.char === (sample.script === "latin" ? "A" : "א"))!;
      target.x = measured.layoutX;
      assert.ok(Math.abs(target.x - measured.referenceX - measured.paintResidual) < 0.000001);
    }
    if (sample.host !== "body" && sample.direction === "ltr" && sample.script === "hebrew") {
      const target = expected.find(g => g.char === "א")!, reference = sample.reference.glyphs.find(g => g.char === "א")!;
      assert.equal(reference.x, sample.size === 9 ? 90.2 : 90.25);
      assert.equal(reference.font, "DejaVuSans");
      assert.equal(reference.size, sample.size);
      assert.equal(actual.find(g => g.char === "א")!.x, reference.x, "exact recorded WASM target X");
      target.x = reference.x;
      if (sample.host !== "footer" || sample.size !== 9) assert.equal(target.y, reference.y);
    }
    if (sample.host === "footer" && sample.script === "hebrew" && sample.size === 9) {
      const target = expected.find(g => g.char === "א")!, reference = sample.reference.glyphs.find(g => g.char === "א")!;
      // Recorded source had a separate vertical residual. Preserve the
      // independently corrected line-box descent now present on main.
      assert.equal(target.y, 38.1);
      assert.equal(reference.y, 38.15);
      target.y = reference.y;
      assert.equal(actual.find(g => g.char === "א")!.y, reference.y);
    }
    const visual = (a: {x: number; y: number}, b: {x: number; y: number}) => b.y - a.y || a.x - b.x;
    actual.sort(visual);
    for (const controls of [expected, ...(sample.direction === "ltr" && (sample.script === "latin" || sample.host === "body") ? [sample.reference.glyphs] : [])]) {
      const ordered = [...controls].sort(visual);
      assert.equal(actual.length, ordered.length);
      for (const [i, glyph] of actual.entries()) {
        const control = ordered[i]!;
        assert.equal(glyph.char, control.char);
        assert.equal(glyph.font, control.font);
        assert.equal(glyph.size, control.size);
        // Sync serializes PDF coordinates to six decimals. This is only the
        // serialization bound for unchanged controls; target X above is exact.
        assert.ok(Math.abs(glyph.x - control.x) < 0.000001, `${glyph.char} x: ${glyph.x} vs ${control.x}`);
        assert.ok(Math.abs(glyph.y - control.y) < 0.000001, `${glyph.char} y: ${glyph.y} vs ${control.y}`);
      }
    }
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(),
      route === "command" ? ["input.docx", "input.pdf"] : ["input.docx"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
test(`LTR Hebrew story preserves bounded storage and atomic output on ${failure}`, async t => {
  const input = await fixture("footer-ltr-hebrew-18"), saved = new TextEncoder().encode("previous PDF");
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
