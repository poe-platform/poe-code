import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-checkbox/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-checkbox/${name}`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const nodes = (bytes: Uint8Array, part: string) => [...elements(parseXml(decode(readZipArchiveEntries(bytes).get(part)), {retainContent: true}))];
function body(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? body(part) : part.kind === "text" ? part.text : "").join("");
}
async function convert(input: Uint8Array, from: "docx" | "odt", to: "odt" | "docx" | "pdf", route: "command" | "file" | "bytes" = "command") {
  const fs = createMemoryFuseFileSystem(), source = `/input.${from}`, destination = `/output/input.${to}`;
  const original = input.slice(), files = new Map([[source, input]]), scratch = new Set<unknown>();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  const args = ["--headless", "--convert-to", to, "--outdir", "/output", source];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, source, input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: backing, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get(source), original);
    assert.deepEqual(await readFuseFile(fs, source), original);
    assert.equal(scratch.size, 0);
    if (route !== "bytes") assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), [`input.${to}`]);
    return route === "bytes" ? files.get(destination)! : await readFuseFile(fs, destination);
  } finally {await fs.destroy();}
}
function checkDocx(bytes: Uint8Array, checked: boolean) {
  const all = nodes(bytes, "word/document.xml");
  assert.equal(all.filter(n => n.localName === "checkBox").length, 1);
  const data = all.find(n => n.localName === "ffData")!;
  assert.equal(attr(data.children.find(n => n.localName === "name")!, "val"), "Recipient");
  assert.equal(attr(data.children.find(n => n.localName === "helpText")!, "val"), "Enter recipient");
  assert.equal(attr(data.children.find(n => n.localName === "statusText")!, "val"), "Recipient status");
  assert.equal(all.some(n => n.localName === "checked" && !["0", "false"].includes(attr(n, "val") ?? "1")), checked);
  assert.equal(all.filter(n => n.localName === "instrText").map(n => n.text).join("").trim(), "FORMCHECKBOX");
  assert.equal(all.filter(n => n.localName === "t").map(n => n.text).join(""), "Before  AfterUnchanged ordinary text.");
}
for (const sample of reference.cases) it(`preserves recorded editable checkbox ${sample.id}`, async () => {
  const input = fixture(`${sample.id}.docx`);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const output = await convert(input, "docx", "odt");
  const all = nodes(output, "content.xml"), fields = all.filter(n => n.localName === "fieldmark");
  assert.equal(fields.length, 1);
  assert.deepEqual(Object.fromEntries(fields[0]!.attributes.map(a => [a.localName, a.value])), sample.attributes);
  assert.deepEqual(fields[0]!.children.map(n => Object.fromEntries(n.attributes.map(a => [a.localName, a.value]))), sample.parameters);
  assert.equal(body(all.find(n => n.name === "office:text")!), "Before  AfterUnchanged ordinary text.");
  const span = all.find(n => n.name === "text:span" && n.children.includes(fields[0]!));
  assert.ok(span);
  const style = all.find(n => n.name === "style:style" && attr(n, "name") === attr(span, "style-name"))!;
  assert.equal(attr(style.children.find(n => n.localName === "text-properties")!, "font-size"), sample.id === "checkbox-font24" ? "24pt" : "12pt");
  checkDocx(await convert(output, "odt", "docx"), sample.parameters.some(p => p.name === "Checkbox_Checked"));
});
for (const route of ["file", "bytes"] as const) it(`preserves editable checkbox through ${route}`, async () => {
  const output = await convert(fixture("checkbox-on.docx"), "docx", "odt", route);
  assert.equal(nodes(output, "content.xml").filter(n => n.localName === "fieldmark").length, 1);
});
for (const name of ["checkbox-on", "checkbox-off"]) it(`rereads recorded ${name} ODT state`, async () => {
  checkDocx(await convert(fixture(`${name}.odt`), "odt", "docx"), name === "checkbox-on");
});

it("honors an edited Checkbox_Checked value on DOCX and PDF reread", async () => {
  const output = await convert(fixture("checkbox-on.docx"), "docx", "odt");
  const parts = readZipArchiveEntries(output);
  parts.set("content.xml", new TextEncoder().encode(decode(parts.get("content.xml")).replace('field:name="Checkbox_Checked" field:value="true"', 'field:name="Checkbox_Checked" field:value="false"')));
  const edited = createStoredZipArchive(Object.fromEntries(parts));
  checkDocx(await convert(edited, "odt", "docx"), false);
  const checked = PdfDocument.load(await convert(output, "odt", "pdf"));
  const unchecked = PdfDocument.load(await convert(edited, "odt", "pdf"));
  assert.equal(checked.getPage(0).evaluateDisplayList().paths.length, 3);
  assert.equal(unchecked.getPage(0).evaluateDisplayList().paths.length, 1);
  assert.deepEqual(checked.getFormFields(), []);
  assert.deepEqual(unchecked.getFormFields(), []);
  assert.equal(checked.extractText(), unchecked.extractText());
});

it("streams large checkbox names and prompts without merging adjacent fields", async t => {
  const value = 'a'.repeat(4095) + '🚀 & < " '.repeat(1000);
  const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>\
<w:r><w:t>Before </w:t></w:r>${[true, false].map(checked => `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="${escape(value)}"/><w:helpText w:val="${escape(value)}"/><w:statusText w:val="${escape(value)}"/><w:checkBox><w:checked w:val="${checked ? 1 : 0}"/></w:checkBox></w:ffData></w:fldChar></w:r><w:r><w:instrText>FORMCHECKBOX</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`).join("")}<w:r><w:t> After</w:t></w:r></w:p></w:body></w:document>`)});
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const output = await convert(input, "docx", "odt");
  const all = nodes(output, "content.xml"), fields = all.filter(n => n.localName === "fieldmark");
  assert.equal(fields.length, 2);
  for (const field of fields) {
    assert.equal(attr(field, "name"), value);
    for (const name of ["Help", "Hint"]) assert.equal(attr(field.children.find(n => attr(n, "name") === name)!, "value"), value);
  }
  const restored = nodes(await convert(output, "odt", "docx"), "word/document.xml");
  assert.equal(restored.filter(n => n.localName === "checkBox").length, 2);
  assert.equal(restored.filter(n => n.localName === "checked").length, 1);
  for (const name of ["name", "helpText", "statusText"]) assert.deepEqual(restored.filter(n => n.localName === name).map(n => attr(n, "val")), [value, value]);
});

for (const mode of ["storage failure", "cancel field", "cancel publication"] as const)
it(`keeps source and previous output intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("checkbox-on.docx"), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes('<field:fieldmark field:type="vnd.oasis.opendocument.field.FORMCHECKBOX"')) {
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
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", saved);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/input.docx"]), signal: controller.signal,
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

it("keeps literal text and checkbox glyphs free of form fields", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>FORMCHECKBOX ☑ ordinary text</w:t></w:r></w:p></w:body></w:document>')});
  const all = nodes(await convert(input, "docx", "odt"), "content.xml");
  assert.equal(all.filter(n => n.localName === "fieldmark").length, 0);
  assert.equal(body(all.find(n => n.name === "office:text")!), "FORMCHECKBOX ☑ ordinary text");
});
