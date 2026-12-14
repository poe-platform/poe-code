import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-ruby/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, annotation: string, base: string, alignment: string) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = parseXml(decode(parts.get("styles.xml")));
  const rubies = content.filter(node => node.localName === "ruby");
  assert.equal(rubies.length, annotation ? 1 : 0);
  if (!annotation) return;
  const ruby = rubies[0]!;
  assert.deepEqual(ruby.children.map(node => node.localName), ["ruby-base", "ruby-text"]);
  assert.equal(text(ruby.children[0]!), base);
  assert.equal(text(ruby.children[1]!), annotation);
  assert.equal(ruby.children[1]!.children.length, 0, "annotation must be literal character data");
  const named = styles.children.find(node => node.localName === "styles")!;
  const annotationStyle = named.children.find(node => attr(node, "name") === attr(ruby.children[1]!, "style-name"));
  assert.ok(annotationStyle, "annotation needs a named character style");
  const properties = annotationStyle.children[0]!;
  assert.equal(attr(properties, "font-size"), annotation === "Ruby" ? "9pt" : annotation === "Long annotation" ? "12pt" : "6pt");
  assert.equal(attr(properties, "font-family"), annotation === "Ruby" ? "Courier New" : "Arial");
  const baseSpan = ruby.children[0]!.children[0]!;
  const baseProperties = content.find(node => attr(node, "name") === attr(baseSpan, "style-name"))!.children[0]!;
  assert.equal(attr(baseProperties, "font-family"), annotation === "Ruby" || annotation === "i" ? "Times New Roman" : "Arial");
  assert.equal(attr(baseProperties, "font-size"), annotation === "Ruby" ? "24pt" : annotation === "i" ? "18pt" : "12pt");
  const rubyStyle = content.find(node => attr(node, "name") === attr(ruby, "style-name"))!;
  assert.equal(attr(rubyStyle.children[0]!, "ruby-align"), alignment);
  assert.equal(attr(rubyStyle.children[0]!, "ruby-position"), "above");
  assert.equal(text(content.find(node => node.localName === "p")!), "Before " + base + annotation + " after");
}

// Recorded LibreOffice WASM 2.7.2 ruby structure, named styles and literal-space semantics.
for (const [prefix, annotation, base] of [
  ["ruby-next-body", "hint", "Base"],
  ["ruby-font-next-widehint", "Long annotation", "A"],
  ["ruby-font-next-widebase", "i", "Ab12CD"],
  ["ruby-font-next-mixed", "Ruby", "Base"]
]) for (const alignment of ["center", "left", "right", "distributeSpace"]) {
  it(`preserves ${prefix} ${alignment} ruby in ODT`, async () => {
    const input = fixture(`${prefix}-${alignment}`), original = input.slice();
    const files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, annotation!, base!, alignment === "distributeSpace" ? "distribute-space" : alignment);
    assert.deepEqual(input, original);
  });
}
it("keeps plain text free of ruby markup", async () => {
  const files = new Map([["/source.docx", fixture("ruby-next-body-plain")]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/source.docx"], files)).exitCode, 0);
  inspect(files.get("/source.odt")!, "", "", "");
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps ruby export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("ruby-font-next-widehint-center"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:ruby-align="center"')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), "Long annotation", "A", "center");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

it("streams split Unicode annotations and keeps adjacent ruby bases separately styled", async () => {
  const annotation = " café  🙂 & < ".repeat(2000);
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  const run = (value: string, bold = false) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${bold ? "<w:b/>" : ""}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
  const ruby = (value: string) => `<w:r><w:ruby><w:rubyPr><w:rubyAlign w:val="distributeLetter"/><w:hps w:val="12"/><w:hpsBaseText w:val="24"/></w:rubyPr><w:rt>${run(value.slice(0, 100))}${run(value.slice(100))}</w:rt><w:rubyBase>${run("Base")}${run("Bold", true)}</w:rubyBase></w:ruby></w:r>`;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("Before ")}${ruby(annotation)}${ruby("next")}${run(" after")}</w:p></w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  const rubies = content.filter(node => node.localName === "ruby");
  assert.equal(rubies.length, 2);
  assert.deepEqual(rubies.map(node => text(node.children[1]!)), [annotation, "next"]);
  for (const ruby of rubies) {
    assert.deepEqual(ruby.children[0]!.children.map(text), ["Base", "Bold"]);
    const properties = ruby.children[0]!.children.map(span => content.find(node => attr(node, "name") === attr(span, "style-name"))!.children[0]!);
    assert.deepEqual(properties.map(node => attr(node, "font-weight")), ["normal", "bold"]);
    assert.deepEqual(properties.map(node => attr(node, "font-size")), ["12pt", "12pt"]);
    assert.equal(attr(content.find(node => attr(node, "name") === attr(ruby, "style-name"))!.children[0]!, "ruby-align"), "distribute-letter");
  }
  assert.equal(text(content.find(node => node.localName === "p")!), "Before BaseBold" + annotation + "BaseBoldnext after");
});
