import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-docx-ruby/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-ruby-pdf/${name}.odt`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {return [...elements(node)].map(n => n.name === "w:t" ? n.text : n.name === "w:br" ? "\n" : "").join("");}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  const rubies = nodes.filter(node => node.name === "w:ruby");
  return {nodes, rubies, values: rubies.map(ruby => ({
    properties: Object.fromEntries(ruby.children.find(n => n.name === "w:rubyPr")!.children
      .filter(n => ["w:rubyAlign", "w:hps", "w:hpsRaise", "w:hpsBaseText"].includes(n.name)).map(n => [n.localName, attr(n, "w:val")])),
    ...Object.fromEntries(["rt", "rubyBase"].map(name => [name, ruby.children.find(n => n.name === `w:${name}`)!.children.filter(n => n.name === "w:r" && text(n)).map(run => {
      const properties = [...elements(run)];
      return {text: text(run), size: properties.find(n => n.name === "w:sz")?.attributes.find(a => a.name === "w:val")?.value ?? "24",
        font: properties.find(n => n.name === "w:rFonts")?.attributes.find(a => a.name === "w:ascii")?.value ?? "Arial"};
    })]))
  }))};
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "bytes") {
  const args = ["--headless", "--convert-to", "docx", "/input.odt"], original = input.slice();
  const files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return route === "bytes" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
  } finally {await fs.destroy();}
}

// Compact measurements of recorded Writer exports; no live reference runtime.
for (const sample of reference.cases) it(`retains editable ruby from recorded ODT ${sample.name}`, async () => {
  const input = fixture(sample.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const {nodes, values} = inspect(await convert(input, "command"));
  assert.deepEqual(values, sample.rubies);
  assert.equal(text(nodes.find(n => n.name === "w:body")!), sample.text);
});
for (const route of ["file", "bytes"] as const) it(`preserves separate ruby pairs through ${route}`, async () => {
  assert.deepEqual(inspect(await convert(fixture("pair"), route)).values, reference.cases.find(c => c.name === "pair")!.rubies);
});
it("keeps base text and the second ruby unchanged after editing the first annotation", async () => {
  const output = await convert(fixture("pair")), entries = readZipArchiveEntries(output);
  const xml = decode(entries.get("word/document.xml"));
  const changed = xml.replace('>hint</w:t>', '>read</w:t>');
  assert.notEqual(changed, xml);
  entries.set("word/document.xml", encode(changed));
  const edited = createStoredZipArchive(Object.fromEntries(entries));
  const before = inspect(output), after = inspect(edited);
  assert.deepEqual(after.rubies[1], before.rubies[1]);
  assert.deepEqual(after.rubies[0]!.children.find(n => n.name === "w:rubyBase"), before.rubies[0]!.children.find(n => n.name === "w:rubyBase"));
  assert.equal(text(after.rubies[0]!.children.find(n => n.name === "w:rt")!), "read");
  for (const [path, bytes] of readZipArchiveEntries(output)) if (path !== "word/document.xml") assert.deepEqual(readZipArchiveEntries(edited).get(path), bytes);
  const files = new Map([["/edited.docx", edited]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/edited.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rubies = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/edited.odt")!).get("content.xml"))))].filter(n => n.name === "text:ruby");
  assert.deepEqual(rubies.map(n => n.children.map(part => [...elements(part)].map(node => node.text).join(""))), [["Base", "read"], ["Other", "note"]]);
});

const document = (body: string, styles = "") => createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:text><text:p>${body}</text:p></office:text></office:body></office:document-content>`)});
const ruby = (base: string, annotation: string) => `<text:ruby text:style-name="R"><text:ruby-base>${base}</text:ruby-base><text:ruby-text text:style-name="A">${annotation}</text:ruby-text></text:ruby>`;
it("retains inherited ruby and annotation styles without leaking them to the base or surrounding text", async () => {
  const {rubies, nodes} = inspect(await convert(document("before " + ruby("Base", "hint") + " hint after",
    '<style:style style:name="R" style:family="ruby" style:parent-style-name="RP"/><style:style style:name="RP" style:family="ruby"><style:ruby-properties style:ruby-align="distribute-letter"/></style:style>' +
    '<style:style style:name="A" style:family="text" style:parent-style-name="AP"/><style:style style:name="AP" style:family="text"><style:text-properties fo:font-size="7pt" fo:font-weight="bold" fo:font-style="italic" fo:color="#008000" fo:font-family="Courier New"/></style:style>')));
  assert.equal(attr([...elements(rubies[0]!)].find(n => n.name === "w:rubyAlign")!, "w:val"), "distributeLetter");
  const annotation = rubies[0]!.children.find(n => n.name === "w:rt")!;
  assert.equal(attr([...elements(annotation)].find(n => n.name === "w:sz")!, "w:val"), "14");
  assert.equal(attr([...elements(annotation)].find(n => n.name === "w:rFonts")!, "w:ascii"), "Courier New");
  for (const tag of ["w:b", "w:i", "w:color"]) {
    assert.equal([...elements(annotation)].filter(n => n.name === tag).length, 1);
    assert.equal(nodes.filter(n => n.name === tag).length, 1);
  }
  assert.equal(text(nodes.find(n => n.name === "w:body")!), "before hintBase hint after");
});
it("streams large base and annotation ranges across UTF-8 boundaries", async t => {
  const base = "a".repeat(16383) + "🚀<&", annotation = "h".repeat(16383) + "🚀<&";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  const {rubies} = inspect(await convert(document(ruby(escape(base), escape(annotation)) + ruby("", ""))));
  assert.deepEqual(rubies.map(n => [text(n.children.find(c => c.name === "w:rubyBase")!), text(n.children.find(c => c.name === "w:rt")!)]), [[base, annotation], ["", ""]]);
});
for (const [label, input, message] of [
  ["nested ruby", document(ruby(ruby("Base", "hint"), "outer")), "Unsupported nested ODT ruby"],
  ["ruby style cycle", document(ruby("Base", "hint"), '<style:style style:name="R" style:family="ruby" style:parent-style-name="R"/>'), "Invalid ODT ruby style inheritance cycle"]
] as const) it(`rejects ${label} without replacing existing output`, async () => {
  const saved = encode("saved output"), files = new Map([["/input.odt", input], ["/input.docx", saved]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(message), result.stderr);
  assert.deepEqual(files.get("/input.docx"), saved);
  assert.deepEqual(files.get("/input.odt"), input);
});

it("preserves input, prior output and scratch cleanup at the output byte limit", async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("next-body-center"), saved = encode("saved output");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
      filesystem: fs, limits: {maxOutputBytes: 10}, stdout: {async write() {}}, stderr: {async write() {}}
    }), {message: "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});

for (const mode of ["storage failure", "cancel ruby", "cancel publication"] as const)
it(`preserves source, prior output and scratch cleanup on ${mode}`, async t => {
  const input = fixture("next-body-center"), saved = encode("previous DOCX");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("<w:ruby>")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel ruby") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", saved);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
