import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-placeholder-pdf/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-placeholder-pdf/${id}.odt`, import.meta.url)));
async function convert(input: Uint8Array, route: "command" | "file" | "bytes") {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.odt", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  const scratch = new Set<unknown>();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: backing, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.equal(scratch.size, 0);
    if (route !== "bytes") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
for (const route of ["command", "file", "bytes"] as const)
for (const sample of route === "command" ? reference.cases : reference.cases.filter(sample => sample.id === "angle"))
it(`suppresses placeholder paint and preserves literal text (${sample.id}, ${route})`, async () => {
  const input = fixture(sample.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = await convert(input, route), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(glyph => glyph.unicode).join("");
  assert.equal(pdf.getPages().length, 1);
  assert.ok(text.includes("Before") && text.includes("After") && text.includes("Second paragraph."), text);
  assert.equal(text.includes("NAME"), sample.visiblePrompt, text);
  if (sample.visiblePrompt) assert.ok(text.includes("[NAME]"), text);
  if (sample.id === "angle") {
    const before = glyphs.find(glyph => glyph.unicode === "B")!, after = glyphs.find(glyph => glyph.unicode === "A")!;
    assert.ok(Math.abs(after.matrix[4] - before.matrix[4] - reference.angleAdvance) < 0.02);
    assert.equal(after.baselineY, before.baselineY);
  }
});

const encode = (text: string) => new TextEncoder().encode(text);
function document(body: string, family = "Courier New") {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Body" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="12pt"/></style:style><style:style style:name="Prompt" style:family="text"><style:text-properties fo:font-size="18pt" fo:font-weight="bold" fo:font-style="italic" fo:color="#3466A3" style:text-underline-style="solid" style:text-underline-type="single"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}
for (const family of ["Courier New", "Arial", "Times New Roman"])
it(`retains styled field advance and surrounding formatting (${family})`, async () => {
  const body = (field: boolean) => `<text:p text:style-name="Body">Before <text:span text:style-name="Prompt">${field ? '<text:placeholder text:placeholder-type="text">' : ""}&lt;NaMé&gt;${field ? '</text:placeholder>' : ""}</text:span> After</text:p>`;
  const hidden = (await convert(document(body(true), family), "command")).getPage(0).evaluateDisplayList();
  const visible = (await convert(document(body(false), family), "command")).getPage(0).evaluateDisplayList();
  assert.equal(hidden.glyphs.map(glyph => glyph.unicode).join(""), "Before  After");
  const after = hidden.glyphs.find(glyph => glyph.unicode === "A")!, original = visible.glyphs.find(glyph => glyph.unicode === "A")!;
  assert.ok(Math.abs(after.matrix[4] - original.matrix[4]) < 0.05, `${after.matrix[4]} versus ${original.matrix[4]}`);
  assert.equal(after.baselineY, original.baselineY);
  assert.equal(after.fontSize, original.fontSize);
  assert.deepEqual(after.color, original.color);
  assert.equal(hidden.paths.length, 0, "suppressed prompts must not leave underlines");
});
it("suppresses shaped Unicode prompts and an entire placeholder paragraph", async () => {
  const field = '<text:placeholder text:placeholder-type="text">NaMé</text:placeholder>';
  const pdf = await convert(document(`<text:p text:style-name="Body">${field}</text:p><text:p text:style-name="Body">Before ${field} After</text:p>`), "command");
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "Before  After");
});
it("keeps adjacent and empty placeholders scoped while streaming long prompts", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const field = '<text:placeholder text:placeholder-type="text">' + "NaMé ".repeat(400) + '</text:placeholder>';
  const pdf = await convert(document(`<text:p text:style-name="Body">Before ${field}<text:placeholder text:placeholder-type="text"/><text:placeholder text:placeholder-type="text">TAIL</text:placeholder> After</text:p><text:p text:style-name="Body">[NAME]</text:p>`), "command");
  const text = pdf.getPages().map(page => page.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("")).join("");
  assert.equal(text.split(" ").join(""), "BeforeAfter[NAME]");
});
for (const mode of ["storage failure", "cancel placeholder", "cancel publication"] as const)
it(`preserves source, destination and scratch cleanup on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("angle"), previous = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes('"placeholder":true')) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel placeholder") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
