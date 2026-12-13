import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/docx-note-custom-mark/wasm.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
type Kind = "footnote" | "endnote";
type Route = "command" | "file" | "async" | "sync";
function document(kind: Kind, flag: string | undefined, mark = "*", start = 5, restart = "continuous") {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${[8, 3].map((id, i) => `<w:p><w:r><w:t>Before</w:t><w:${kind}Reference w:id="${id}"${!i && flag !== undefined ? ` w:customMarkFollows="${flag}"` : ""}/>${!i ? `<w:t>${mark}</w:t>` : ""}<w:t>after.</w:t></w:r></w:p>`).join("")}<w:sectPr><w:${kind}Pr><w:numFmt w:val="decimal"/><w:numStart w:val="${start}"/>${kind === "footnote" ? `<w:numRestart w:val="${restart}"/>` : ""}</w:${kind}Pr></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}">${[3, 8].map(id => `<w:${kind} w:id="${id}"><w:p><w:r><w:${kind}Ref/><w:t>Note${id}.</w:t></w:r></w:p></w:${kind}>`).join("")}</w:${kind}s>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
async function convert(input: Uint8Array, route: Route, success = true) {
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, success ? 0 : 1, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (!success) { assert.deepEqual(output, previous); return []; }
    const pdf = PdfDocument.load(output);
    return Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat();
  } finally { await fs.destroy(); }
}
// Actual LibreOffice WASM 24.8.8.0 / @matbee/libreoffice-converter 2.7.2,
// source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Relative metrics exclude
// unrelated page offsets; advances allow one twip of font-metric rounding.
for (const route of ["command", "file", "async", "sync"] as const) {
  for (const expected of recorded) it(`matches recorded custom reference semantics and metrics: ${expected.id} (${route})`, async () => {
    const glyphs = await convert(new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-custom-mark/${expected.id}.docx`, import.meta.url))), route);
    const text = glyphs.map(g => g.unicode).join("");
    assert.equal(text, expected.text);
    const reference = glyphs[7]!, after = glyphs[8]!;
    assert.equal(reference.fontName, expected.font);
    assert.equal(reference.fontSize, expected.referenceSize);
    assert.ok(Math.abs(reference.baselineY - glyphs[0]!.baselineY - expected.referenceRise) < 0.01);
    assert.ok(Math.abs(after.matrix[4] - reference.matrix[4] - expected.referenceAdvance) < 0.06);
    assert.equal(after.fontSize, glyphs[0]!.fontSize);
    assert.equal(after.baselineY, glyphs[0]!.baselineY);
    const index = text.indexOf(reference.unicode + "Before Abc"), label = glyphs[index]!, next = glyphs[index + 1]!;
    assert.equal(label.fontName, expected.font);
    assert.equal(label.fontSize, expected.labelSize);
    assert.ok(Math.abs(label.baselineY - next.baselineY - expected.labelRise) < 0.01);
    assert.ok(Math.abs(next.matrix[4] - label.matrix[4] - expected.labelAdvance) < 0.06);
  });
  for (const kind of ["footnote", "endnote"] as const) {
    for (const flag of ["1", "true", "on"]) it(`${kind} custom labels do not consume a nondefault counter (${flag}, ${route})`, async () => {
      const glyphs = await convert(document(kind, flag, "†*"), route);
      assert.equal(glyphs.map(g => g.unicode).join(""), "Before†*after.Before5after.†*Note8.5Note3.");
    });
    for (const flag of [undefined, "0", "false", "off"]) it(`${kind} preserves unflagged literal text (${flag}, ${route})`, async () => {
      const glyphs = await convert(document(kind, flag), route);
      assert.equal(glyphs.map(g => g.unicode).join(""), "Before5*after.Before6after.5Note8.6Note3.");
    });
    it(`${kind} rejects an oversized custom label atomically (${route})`, async () => {
      await convert(document(kind, "1", "*".repeat(16385)), route, false);
    });
  }
  it(`custom footnotes stay outside each-page counters (${route})`, async () => {
    const glyphs = await convert(document("footnote", "1", "*", 5, "eachPage"), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before*after.Before5after.*Note8.5Note3.");
  });
}
for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["none", "storage", "cancel publication", "output limit"] as const)
it(`${kind} custom labels retain bounded storage and atomic output (${failure})`, async t => {
  const input = document(kind, "1", "†"), fs = createMemoryFuseFileSystem(), previous = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw stopped;
    return write.call(this, position, bytes);
  });
  const publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) { if (failure === "cancel publication") controller.abort(stopped); yield bytes; }
    })(), options);
    const operation = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 10} : {}}).execute({fs, cwd: "/", signal: controller.signal, command: "soffice", env: {},
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "none") { assert.equal((await operation()).exitCode, 0); assert.ok(reads > 0 && writes > 0); }
    else {
      if (failure === "storage") { assert.equal((await operation()).exitCode, 1); assert.equal(writes, 8); }
      else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
