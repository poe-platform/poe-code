import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";
import references from "./fixtures/odt-docx-conditional/expected.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function inspect(output: Uint8Array) {
  const entries = readZipArchiveEntries(output);
  for (const [name, bytes] of entries) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(decode(bytes));
  return [...elements(parseXml(decode(entries.get("word/document.xml")!)))];
}
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.odt", input);
    const args = ["--headless", "--convert-to", "docx", "/source.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), input);
    return await readFuseFile(fs, "/source.docx");
  } finally {await fs.destroy();}
}

// Recorded actual WASM @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: unlocked complex IF, both branches,
// stale OldChoice cache, paragraph 2 offset 7. The application rereads Approved
// or Draft; exporting must not evaluate the condition. Equality is excluded.
for (const reference of references) it(`preserves recorded conditional structure and cache: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-conditional/${reference.name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.sha256);
  const output = await convert(input), nodes = inspect(output);
  const paragraphs = nodes.filter(n => n.localName === "p");
  assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), ["DocStart", `Value: ${reference.cache} end.`, "DocEnd"]);
  const fields = nodes.filter(n => n.localName === "fldChar");
  assert.deepEqual(fields.map(n => attribute(n, "fldCharType")), reference.instruction ? ["begin", "separate", "end"] : []);
  assert.ok(fields.every(n => attribute(n, "fldLock") === undefined));
  assert.equal(nodes.filter(n => n.localName === "instrText").map(n => n.text).join(""), reference.instruction);
  if (reference.instruction) {
    const body = [...elements(paragraphs[1]!)];
    assert.equal(body.slice(0, body.indexOf(fields[0]!)).filter(n => n.localName === "t").map(n => n.text).join("").length, 7);
    assert.equal(body.slice(body.indexOf(fields[1]!), body.indexOf(fields[2]!)).filter(n => n.localName === "t").map(n => n.text).join(""), "OldChoice");
  } else assert.equal(createHash("sha256").update(output).digest("hex"), reference.plainDocxSha256);
  for (const run of nodes.filter(n => n.localName === "r" && n.children.some(c => c.localName === "t"))) {
    const properties = [...elements(run)];
    assert.equal(attribute(properties.find(n => n.localName === "rFonts")!, "ascii"), reference.font);
    assert.equal(attribute(properties.find(n => n.localName === "sz")!, "val"), "36");
    assert.equal(attribute(properties.find(n => n.localName === "color")!, "val"), "3466A3");
  }
});

it("shares conditional field export with the file CLI", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-docx-conditional/arial-less-false.odt", import.meta.url)));
  assert.deepEqual(await convert(input, "file"), await convert(input));
});

const encode = (value: string) => new TextEncoder().encode(value);
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
function document(body: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:ooow="http://openoffice.org/2004/writer"><office:automatic-styles><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold" fo:color="#123456"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}
const field = (condition: string, whenTrue: string, whenFalse: string, cache?: string) => `<text:conditional-text text:condition="${escape(condition)}" text:string-value-if-true="${escape(whenTrue)}" text:string-value-if-false="${escape(whenFalse)}" text:current-value="false"${cache === undefined ? "/>" : `>${cache}</text:conditional-text>`}`;

it("keeps one live field around styled cache chunks, empty fields and adjacent page fields", async () => {
  const long = "a".repeat(16383) + "🚀 &amp; old";
  const input = document(`<text:h>Before ${field("ooow:1 < 2", "Yes", "No", `<text:span text:style-name="Bold">Old</text:span>${long}<text:s text:c="2"/>Cache`)} after</text:h><table:table><table:table-row><table:table-cell><text:p>${field("ooow:2 < 1", "", "Draft")}<text:page-number>99</text:page-number>${field("ooow:1 < 2", "Yes", "No", "Other")}</text:p></table:table-cell></table:table-row></table:table>`);
  const nodes = inspect(await convert(input));
  assert.deepEqual(nodes.filter(n => n.localName === "fldChar").map(n => attribute(n, "fldCharType")), Array(3).fill(["begin", "separate", "end"]).flat());
  assert.deepEqual(nodes.filter(n => n.localName === "instrText").map(n => n.text), [' IF 1 < 2 "Yes" "No"', ' IF 2 < 1 "" "Draft"', ' IF 1 < 2 "Yes" "No"']);
  assert.equal(nodes.filter(n => n.localName === "t").map(n => n.text).join(""), `Before Old${long.replaceAll("&amp;", "&")}  Cache after99Other`);
  const styled = nodes.find(n => n.localName === "r" && n.children.some(c => c.localName === "t" && c.text === "Old"))!;
  assert.ok([...elements(styled)].some(n => n.localName === "b"));
  assert.equal(attribute([...elements(styled)].find(n => n.localName === "color")!, "val"), "123456");
  assert.equal(nodes.filter(n => n.localName === "fldSimple").length, 1);
});

it("streams long Unicode operands and expressions without evaluating or decoding twice", async () => {
  const condition = 'ooow:  Account.Status == "review"  ', whenTrue = 'x'.repeat(2047) + '🚀 "yes" & <approved> &quot;', whenFalse = 'C:\\path ' + '"'.repeat(4000);
  const nodes = inspect(await convert(document(`<text:p>${field(condition, whenTrue, whenFalse, "OldChoice")}</text:p>`)));
  assert.equal(nodes.filter(n => n.localName === "instrText").map(n => n.text).join(""), ` IF ${condition.slice(5)} "${whenTrue.replaceAll('"', '\\"')}" "${whenFalse.replaceAll('"', '\\"')}"`);
  assert.equal(nodes.filter(n => n.localName === "t").map(n => n.text).join(""), "OldChoice");
});

it("leaves incomplete fields and non-Writer expressions as cached text", async () => {
  const nodes = inspect(await convert(document(`<text:p><text:conditional-text>Missing</text:conditional-text><text:conditional-text text:condition="ooow:1 &lt; 2" text:string-value-if-true="Yes">Incomplete</text:conditional-text>${field("other:1 < 2", "Yes", "No", "Unknown")}${field("ooow:", "Yes", "No", "Empty")}</text:p>`)));
  assert.equal(nodes.filter(n => n.localName === "fldChar").length, 0);
  assert.equal(nodes.filter(n => n.localName === "t").map(n => n.text).join(""), "MissingIncompleteUnknownEmpty");
});

it("keeps shared DOCX conditional metadata on a subsequent ODT export", async () => {
  const output = await convert(document(`<text:p>Before ${field("ooow:2 < 1", 'A "quoted" & value', "Draft", "OldChoice")} After</text:p>`));
  const files = new Map([["/saved.docx", output]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/saved.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/saved.odt")!).get("content.xml")!)))];
  const conditional = nodes.find(n => n.localName === "conditional-text")!;
  assert.equal(attribute(conditional, "condition"), "ooow:2 < 1");
  assert.equal(attribute(conditional, "string-value-if-true"), 'A "quoted" & value');
  assert.equal(attribute(conditional, "string-value-if-false"), "Draft");
  assert.equal(conditional.text, "OldChoice");
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps conditional export bounded and atomic with cleanup (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(`<text:p>${field("ooow:1 < 2", '"'.repeat(5000), "Draft", "OldChoice")}</text:p>`);
  const saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<w:instrText")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.odt", input);
    await writeFuseFile(backing, "/source.docx", saved);
    const pending = runSofficeFileCli(["--convert-to", "docx", "/source.odt"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, mode === "output limit" ? {message: "Output byte limit exceeded"} : error => error === failure);
    if (mode !== "output limit") assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
