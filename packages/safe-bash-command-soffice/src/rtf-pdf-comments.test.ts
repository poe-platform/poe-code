import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFDocument, PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-pdf-comments/reference.json" with {type: "json"};

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/rtf-docx-comments/${name}.rtf`, import.meta.url)));

// Compare both PDF renderers with recorded actual-WASM inputs and metadata.
// File/async wrappers share the retained renderer and need only a pair smoke check.
for (const route of ["command", "sync", "file", "async"] as const)
for (const expected of route === "command" || route === "sync" ? reference.cases : reference.cases.filter(value => value.name === "docx-pair"))
it(`preserves RTF PDF comments (${expected.name}, ${route})`, async () => {
  const source = await fixture(expected.name), original = source.slice();
  assert.equal(createHash("sha256").update(source).digest("hex"), expected.inputSHA256);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", source]]);
  try {
    await writeFuseFile(fs, "/input.rtf", source);
    const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    const mapped = route === "sync" || route === "async";
    assert.deepEqual(mapped ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual(mapped ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => `/${new TextDecoder().decode(entry.name)}`).sort(), ["/input.pdf", "/input.rtf"]);
    const output = mapped ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = await PDFDocument.load(output), body = PdfDocument.load(output);
    assert.equal(pdf.getPageCount(), 1);
    assert.equal(body.extractText().trim(), expected.body.trim(), "comments must not enter ordinary page text");
    const annotations = pdf.getPage(0).node.Annots();
    assert.equal(annotations?.size() ?? 0, expected.comments.length);
    for (const [index, comment] of expected.comments.entries()) {
      assert.ok(annotations!.get(index) instanceof PDFRef, "comments remain independently editable PDF objects");
      const annotation = annotations!.lookup(index, PDFDict);
      assert.equal(annotation.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Text");
      const value = (key: string) => annotation.lookup(PDFName.of(key), PDFString, PDFHexString).decodeText();
      assert.deepEqual({contents: value("Contents"), author: value("T"), date: value("M")}, comment);
    }
  } finally {await fs.destroy();}
});

it("keeps RTF PDF comments separate across a conversion batch", async () => {
  const fs = createMemoryFuseFileSystem();
  const names = ["docx-pair", "docx-none", "odt-single"];
  try {
    for (const name of names) await writeFuseFile(fs, `/${name}.rtf`, await fixture(name));
    const result = await runSofficeFileCli(["--convert-to", "pdf", ...names.map(name => `/${name}.rtf`)],
      {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    for (const name of names) {
      const pdf = await PDFDocument.load(await readFuseFile(fs, `/${name}.pdf`));
      assert.equal(pdf.getPage(0).node.Annots()?.size() ?? 0, reference.cases.find(value => value.name === name)!.comments.length, name);
      assert.deepEqual(await readFuseFile(fs, `/${name}.rtf`), await fixture(name));
    }
  } finally {await fs.destroy();}
});

for (const failure of ["cancel", "input-limit", "output-limit", "publish"] as const)
it(`keeps RTF source and prior PDF on comment ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (failure === "publish") throw reason; return backing.publish!(...args);}
  };
  const source = await fixture("docx-pair"), original = source.slice(), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(backing, "/input.rtf", source); await writeFuseFile(backing, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output-limit" ? {maxOutputBytes: 100} : failure === "input-limit" ? {maxInputBytes: source.length - 1} : {},
      inputBudget: {check() {if (failure === "cancel") setTimeout(() => controller.abort(reason), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "cancel" || failure === "publish" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), original);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
    assert.equal(scratch.size, 0, "all anonymous storage is released");
  } finally {await fs.destroy();}
});

for (const route of ["sync", "file"] as const)
it(`keeps a long RTF comment at its endpoint on the next page (${route})`, async () => {
  const text = "café 😀 & ".repeat(2000);
  const rtfText = String.raw`caf\u233? \u-10179?\u-8704? & `.repeat(2000);
  const source = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\f0\fs24 Before {\*\atrfstart 0}start\page END{\*\atrfend 0}{{\*\atnauthor Reviewer}{\*\annotation{\*\atnref 0}${rtfText}}} after.}`);
  const original = source.slice(), files = new Map([["/input.rtf", source]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", source);
    const args = ["--convert-to", "pdf", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const output = route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = await PDFDocument.load(output), body = PdfDocument.load(output);
    assert.equal(pdf.getPageCount(), 2);
    assert.equal(pdf.getPage(0).node.Annots()?.size() ?? 0, 0);
    const annotations = pdf.getPage(1).node.Annots();
    assert.equal(annotations?.size(), 1);
    const annotation = annotations!.lookup(0, PDFDict);
    assert.equal(annotation.lookup(PDFName.of("Contents"), PDFString, PDFHexString).decodeText(), text);
    assert.equal(annotation.lookup(PDFName.of("T"), PDFString, PDFHexString).decodeText(), "Reviewer");
    assert.equal(body.extractText().trim(), "Before start\n\nEND after.");
    const glyph = body.getPage(1).evaluateDisplayList().glyphs.find(value => value.unicode === "D")!;
    const rect = annotation.lookup(PDFName.of("Rect"), PDFArray);
    assert.ok(Math.abs(rect.lookup(0, PDFNumber).asNumber() - glyph.bbox[2]) < 1, "annotation follows END on its page");
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  } finally {await fs.destroy();}
});
