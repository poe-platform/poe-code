import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/docx-rtf-pageref.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-pageref/${id}.docx`, import.meta.url)));
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.rtf"]);
    return decode(await readFuseFile(fs, "/output/input.rtf"));
  } finally {await fs.destroy();}
}
async function reread(rtf: string) {
  const files = new Map([["/input.rtf", encode(rtf)]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return [...elements(parseXml(decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml"))))];
}
for (const expected of reference.cases) it(`keeps recorded body PAGEREF live in RTF (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sourceSha256);
  assert.ok(expected.field.includes(`PAGEREF ${expected.target} \\\\h`));
  const rtf = await convert(input);
  assert.equal(rtf.split(`{\\*\\fldinst PAGEREF ${expected.target} \\\\h}`).length - 1, 1, rtf);
  assert.ok(rtf.includes(` ${expected.cache}}`), "preserve the authored result");
  assert.ok(rtf.includes("\\fs24"), "preserve the 12pt result font");
  assert.ok(rtf.includes("Arial;"));
  assert.ok(rtf.includes("\\pgnrestart\\pgnstarts7"));
  assert.ok(rtf.includes("{\\*\\bkmkstart Topic}"));
  assert.ok(rtf.includes("{\\*\\bkmkend Topic}"));
  const nodes = await reread(rtf);
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), [`PAGEREF ${expected.target} \\h`]);
  assert.ok(nodes.some(node => node.localName === "bookmarkStart" && attr(node, "name") === "Topic"));
  if (expected.id.endsWith("target-later")) {
    const referenceText = (nodes: XmlElement[]) => nodes.filter(node => node.localName === "p").map(node => [...elements(node)].filter(child => child.localName === "t").map(child => child.text).join("")).find(text => text.startsWith("Reference:"));
    assert.equal(referenceText(nodes), "Reference: 8 End.");
    assert.ok(rtf.includes("\\page\n"), "insert a page at the existing body page break");
    assert.equal(referenceText(await reread(rtf.replace("\\page\n", "\\page\n{\\pard Inserted page\\par}\\page\n"))), "Reference: 9 End.");
  }
});

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>` : `<w:fldSimple w:instr="${instruction}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}
for (const complex of [false, true]) it(`preserves mixed formatting, adjacent fields and empty caches (${complex})`, async () => {
  const rtf = await convert(document(run("before ") + field('PAGEREF &quot;A&amp;é&quot; \\h \\* MERGEFORMAT', run("7", "<w:b/>") + run("7", "<w:i/>"), complex) + field("PAGEREF Topic", "", complex) + field("PAGEREF Topic", run("77"), complex) + run(" after")));
  assert.equal(rtf.split("\\fldinst PAGEREF ").length - 1, 3, rtf);
  assert.ok(rtf.includes(String.raw`PAGEREF A&\u233? \\h`), rtf);
  assert.ok(rtf.includes("\\b\\fs22 7}"), rtf);
  assert.ok(rtf.includes("\\i\\fs22 7}"), rtf);
  assert.ok(rtf.includes(String.raw`{\field{\*\fldinst PAGEREF Topic \\h}{\fldrslt }}`), rtf);
  assert.ok(rtf.includes(" after"));
});
for (const complex of [false, true]) it(`keeps a standalone empty PAGEREF (${complex})`, async () => {
  const rtf = await convert(document(field("PAGEREF Topic", "", complex)));
  assert.ok(rtf.includes(String.raw`{\field{\*\fldinst PAGEREF Topic \\h}{\fldrslt }}`), rtf);
});
it("keeps matching literal caches and unsupported field instructions opaque", async () => {
  const cache = run("77", "<w:b/>");
  const literal = await convert(document(cache));
  for (const instruction of ["PAGEREF", "PAGEREF Topic \\p", `PAGEREF ${"a".repeat(257)}`]) {
    const rtf = await convert(document(field(instruction, cache, false)));
    assert.equal(rtf, literal);
  }
  assert.ok(!literal.includes("\\fldinst"));
  const live = await convert(document(field("PAGEREF Topic", cache, false)));
  assert.ok(live.includes("\\fldinst PAGEREF Topic"));
  assert.ok(live.includes("\\b\\fs22 77}"));
  assert.ok(literal.includes("\\b\\fs22 77}"));
});
it("streams a long Unicode result without splitting field identity", async () => {
  const cache = "é😀&amp;".repeat(4000);
  const rtf = await convert(document(field("PAGEREF Topic", run(cache), true)));
  assert.equal(rtf.split("\\fldinst PAGEREF ").length - 1, 1);
  assert.equal(rtf.split(String.raw`\u233?\u-10179?\u-8704?&`).length - 1, 4000);
});
for (const mode of ["storage failure", "cancel field", "cancel publication", "output limit"] as const)
it(`keeps PAGEREF output atomic and cleans storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field("PAGEREF Topic", run("77"), false)), saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("\\fldinst PAGEREF ")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel field") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.rtf", saved);
    const pending = createSofficeCommand(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}).execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (mode === "storage failure" || mode === "output limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    if (mode !== "output limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
