import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-text-controls/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:line-break") return "\n";
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  return {nodes, controls: nodes.filter(node => node.name === "loext:content-control")};
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes") {
  const args = ["--headless", "--convert-to", "odt", "/input.docx"], original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return inspect(route === "bytes" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt"));
  } finally {await fs.destroy();}
}

// Recorded ODT controls survive independent Writer DOCX/PDF rereads. Compare
// that editable XML contract without a live oracle or a pixel-parity claim.
for (const sample of reference.cases) it(`retains recorded inline text controls (${sample.name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-text-controls/${sample.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const {nodes, controls} = await convert(input, "command");
  assert.deepEqual(controls.map(node => ({attributes: Object.fromEntries(node.attributes.map(a => [a.localName, a.value])), text: text(node)})), sample.controls);
  assert.equal(nodes.filter(node => node.name === "text:text-input").length, 0);
  assert.equal(text(nodes.find(node => node.name === "office:text")!), `Before ${sample.name === "plain" ? "Alex" : sample.controls.map(control => control.text).join("")} AfterUnchanged ordinary text.`);
  if (sample.name === "text-styled") {
    const span = [...elements(controls[0]!)].find(node => node.name === "text:span")!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-size"), "18pt");
    assert.equal(attr(properties, "fo:color"), "#008000");
  }
});
for (const route of ["file", "bytes"] as const) it(`retains separate control identities through ${route}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-text-controls/text-pair.docx", import.meta.url)));
  const {controls} = await convert(input, route);
  assert.deepEqual(controls.map(node => [attr(node, "loext:id"), text(node)]), [["12345", "Alex"], ["12346", "Sam"]]);
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
const control = (value: string, properties = "<w:text/>") => `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${value}</w:sdtContent></w:sdt>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});

it("keeps empty and adjacent controls separate even without unique metadata", async () => {
  const {controls, nodes} = await convert(document(control("") + control(run("Ada")) + control("") + control(run("Lin")) + control("")), "bytes");
  assert.deepEqual(controls.map(text), ["", "Ada", "", "Lin", ""]);
  assert.equal(text(nodes.find(node => node.name === "office:text")!), "AdaLin");
  assert.equal((await convert(document(control("")), "bytes")).controls.length, 1);
});

it("streams control identity and mixed rich text across retained chunks", async t => {
  const label = "a".repeat(4095) + '🚀 & < "\n\t'.repeat(600), value = "a".repeat(16383) + "🚀";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const {controls, nodes} = await convert(document(control(run(value, "<w:b/>") + '<w:r><w:br/></w:r>' + run("Lin", "<w:i/>"), `<w:richText/><w:alias w:val="${escape(label)}"/><w:tag w:val="${escape(label)}"/><w:id w:val="-12345"/>`) + run(" After")), "bytes");
  assert.equal(controls.length, 1);
  assert.equal(attr(controls[0]!, "loext:plain-text"), undefined);
  assert.equal(attr(controls[0]!, "loext:alias"), label);
  assert.equal(attr(controls[0]!, "loext:tag"), label);
  assert.equal(attr(controls[0]!, "loext:id"), "-12345");
  assert.equal(text(controls[0]!), value + "\nLin");
  const styles = [...elements(controls[0]!)].filter(node => node.name === "text:span").map(span => nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!.children.find(node => node.name === "style:text-properties")!);
  assert.ok(styles.some(style => attr(style, "fo:font-weight") === "bold"));
  assert.ok(styles.some(style => attr(style, "fo:font-style") === "italic"));
  assert.equal(text(nodes.find(node => node.name === "office:text")!), value + "\nLin After");
});

it("does not mislabel other control types or unknown properties as rich text", async () => {
  const kinds = ["picture", "repeatingSection", "dropDownList", "unknownControl"];
  const {controls, nodes} = await convert(document(kinds.map(kind => control(run(kind), `<w:${kind}/>`)).join("")), "bytes");
  assert.equal(controls.length, 0);
  assert.equal(text(nodes.find(node => node.name === "office:text")!), kinds.join(""));
});

for (const mode of ["storage failure", "cancel control", "cancel publication"] as const)
it(`preserves source, prior output and scratch cleanup on ${mode}`, async t => {
  const input = document(control(run("Alex"))), saved = new TextEncoder().encode("previous ODT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("<loext:content-control")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel control") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", saved);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--convert-to", "odt", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
