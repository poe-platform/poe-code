import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-story-docvariable/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const input = (parts: Record<string, string>) => createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, encode(value)])));
function inspect(output: Uint8Array, kind: string) {
  const entries = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  const body = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const story = styles.find(node => node.name === `style:${kind}`)!;
  return {styles, body, story, fields: [...elements(story)].filter(node => node.name === "text:user-field-get")};
}
const sorted = (values: {name: string | undefined; value: string | undefined}[]) => values.sort((a, b) => a.name!.localeCompare(b.name!));

// Qualified recorded WASM exports, never native LibreOffice or a live CI oracle.
for (const expected of reference.cases) it(`preserves editable DOCVARIABLE in its original story: ${expected.id}`, async () => {
  const source = input(expected.parts), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const {styles, body, story, fields} = inspect(await readFuseFile(fs, "/output/input.odt"), expected.story);
    assert.deepEqual(fields.map(node => ({name: attr(node, "text:name"), value: text(node)})), expected.fields);
    assert.deepEqual(sorted(body.filter(node => node.name === "text:user-field-decl").map(node => ({name: attr(node, "text:name"), value: attr(node, "office:string-value")}))), sorted([...expected.declarations]));
    assert.equal(body.filter(node => node.name === "text:user-field-get").length, 0);
    assert.equal(styles.filter(node => node.name === "text:user-field-get").length, 1);
    assert.equal(text(story), "Project: Approved plan End.");
    const span = styles.find(node => node.children.includes(fields[0]!))!;
    const style = styles.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-family"), "Arial");
    assert.equal(attr(properties, "fo:font-size"), "12pt");
    const files = new Map([["/input.docx", source]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/input.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    assert.deepEqual(files.get("/input.txt"), encode("\ufeffBody page one.\nBody page two.\n"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.odt"]);
  } finally {await fs.destroy();}
});

for (const expected of reference.cases) it(`shares declarations with body fields and retains missing or empty values: ${expected.id}`, async () => {
  const parts: Record<string, string> = {...expected.parts}, path = `word/parity-${expected.story}.xml`;
  parts[path] = parts[path]!.replaceAll("ProjectLabel", "projectlabel");
  parts["word/document.xml"] = parts["word/document.xml"]!.replace("<w:body>", '<w:body><w:p><w:fldSimple w:instr="DOCVARIABLE ProjectLabel"><w:r><w:t>Body cache</w:t></w:r></w:fldSimple></w:p>');
  for (const value of ["Approved plan", "", undefined]) {
    const variant = {...parts};
    if (value === undefined) delete variant["word/settings.xml"];
    else variant["word/settings.xml"] = variant["word/settings.xml"]!.replace('w:val="Approved plan"', `w:val="${value}"`);
    const source = input(variant), files = new Map([["/input.docx", source]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const {body, fields, story} = inspect(files.get("/input.odt")!, expected.story);
    const bodyField = body.find(node => node.name === "text:user-field-get")!;
    const declaration = body.filter(node => node.name === "text:user-field-decl" && attr(node, "text:name")!.toLowerCase() === "projectlabel");
    assert.equal(declaration.length, 1);
    assert.equal(attr(fields[0]!, "text:name"), attr(bodyField, "text:name"));
    assert.equal(attr(declaration[0]!, "text:name"), attr(bodyField, "text:name"));
    assert.equal(text(fields[0]!), value ?? "Old variable");
    assert.equal(text(bodyField), value ?? "Old variable");
    assert.equal(attr(declaration[0]!, "office:string-value"), value ?? "Old variable");
    assert.equal(text(story), `Project: ${value ?? "Old variable"} End.`);
    assert.deepEqual(files.get("/input.docx"), source);
  }
});

it("preserves split caches, adjacent fields and styles without settings", async () => {
  const expected = reference.cases[0]!, parts: Record<string, string> = {...expected.parts};
  delete parts["word/settings.xml"];
  parts["word/parity-header.xml"] = '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p>' +
    '<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Before </w:t></w:r>' +
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>DOC</w:instrText></w:r><w:r><w:instrText>VARIABLE "Missing"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:r><w:t xml:space="preserve">Old </w:t></w:r><w:r><w:t>variable</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>' +
    '<w:fldSimple w:instr="DOCVARIABLE Empty"><w:r><w:t/></w:r></w:fldSimple>' +
    '<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve"> After</w:t></w:r></w:p></w:hdr>';
  const files = new Map([["/input.docx", input(parts)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {styles, body, fields, story} = inspect(files.get("/input.odt")!, "header");
  assert.deepEqual(fields.map(node => ({name: attr(node, "text:name"), value: text(node)})), [{name: "Missing", value: "Old variable"}, {name: "Empty", value: ""}]);
  assert.deepEqual(sorted(body.filter(node => node.name === "text:user-field-decl").map(node => ({name: attr(node, "text:name"), value: attr(node, "office:string-value")}))), [{name: "Empty", value: ""}, {name: "Missing", value: "Old variable"}]);
  assert.equal(text(story), "Before Old variable After");
  const span = styles.find(node => node.children.includes(fields[0]!))!;
  const style = styles.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
  assert.equal(attr(style.children.find(node => node.name === "style:text-properties")!, "fo:font-style"), "italic");
});

it("keeps malformed fields and oversized story caches atomic", async () => {
  const expected = reference.cases[0]!, path = "word/parity-header.xml";
  for (const instruction of ["DOCVARIABLE", 'DOCVARIABLE &quot;unclosed', "DOCVARIABLE ProjectLabel \\unsupported", "DOCVARIABLE " + "a".repeat(260), "oversized cache"]) {
    const parts = {...expected.parts};
    parts[path] = instruction === "oversized cache" ? parts[path]!.replace("Old variable", "cache".repeat(10000)) : parts[path]!.replace('DOCVARIABLE &quot;ProjectLabel&quot;', instruction);
    const source = input(parts), previous = encode("saved output"), files = new Map([["/input.docx", source], ["/input.odt", previous]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(instruction === "oversized cache" ? "header/footer does not fit" : "field instruction"), result.stderr);
    assert.deepEqual(files.get("/input.docx"), source);
    assert.deepEqual(files.get("/input.odt"), previous);
  }
});

for (const failure of ["cancellation", "storage", "output limit", "publication"] as const)
it(`keeps story field source, destination and scratch cleanup on ${failure}`, async t => {
  const source = input(reference.cases[0]!.parts), previous = encode("saved output");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  let injected = false, stderr = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('<text:user-field-get text:name=')) {
      injected = true;
      await this.prepare();
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("field storage failed");
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "publication") controller.abort(); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.odt", previous);
    const conversion = runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem: backing, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
    if (failure === "storage") {assert.equal((await conversion).exitCode, 1); assert.ok(stderr.includes("field storage failed"), stderr);}
    else await assert.rejects(conversion, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.ok(injected);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
