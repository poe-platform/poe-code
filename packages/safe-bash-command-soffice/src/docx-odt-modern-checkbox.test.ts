import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-modern-checkbox/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-modern-checkbox/${name}`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function body(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? body(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(bytes: Uint8Array, part = "content.xml") {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(bytes).get(part)), {retainContent: true}))];
  return {nodes, controls: nodes.filter(n => n.localName === "content-control")};
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "command") {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.docx", input]]), scratch = new Set<unknown>();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  const args = ["--headless", "--convert-to", "odt", "/input.docx"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: backing, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.equal(scratch.size, 0);
    return inspect(route === "bytes" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt"));
  } finally {await fs.destroy();}
}

for (const sample of reference.cases) it(`retains modern checkbox type, state and identity (${sample.name})`, async () => {
  const input = fixture(`${sample.name}.docx`);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const {nodes, controls} = await convert(input);
  assert.equal(controls.length, 1);
  assert.deepEqual(Object.fromEntries(controls[0]!.attributes.map(a => [a.localName, a.value])), sample.attributes);
  assert.equal(body(controls[0]!), sample.text);
  assert.equal(body(nodes.find(n => n.name === "office:text")!), `Before ${sample.text} AfterUnchanged ordinary text.`);
  assert.equal(nodes.filter(n => n.localName.startsWith("fieldmark") || n.localName === "text-input").length, 0);
});

for (const route of ["file", "bytes"] as const) it(`retains modern checkbox through ${route}`, async () => {
  const {controls} = await convert(fixture("checkbox-on.docx"), route);
  assert.equal(controls.length, 1);
  assert.equal(attr(controls[0]!, "checkbox"), "true");
  assert.equal(attr(controls[0]!, "checked"), "true");
});

it("retains the independent ODT state edit after its recorded Writer DOCX reread", async () => {
  const edited = fixture("checkbox-edited.odt"), sample = reference.cases.find(c => c.name === "checkbox-edited")!;
  assert.equal(createHash("sha256").update(edited).digest("hex"), sample.odtSha256);
  const before = inspect(edited).controls[0]!;
  assert.equal(attr(before, "checked"), "false");
  const reread = fixture("checkbox-edited.docx"), docx = inspect(reread, "word/document.xml").nodes;
  assert.equal(attr(docx.find(n => n.localName === "checked")!, "val"), "0");
  assert.equal(attr(docx.find(n => n.localName === "checkedState")!, "val"), "2612");
  assert.equal(attr(docx.find(n => n.localName === "uncheckedState")!, "val"), "2610");
  const after = (await convert(reread)).controls[0]!;
  for (const name of ["checkbox", "checked-state", "unchecked-state", "alias", "tag", "id"]) assert.equal(attr(after, name), attr(before, name));
  assert.notEqual(attr(after, "checked"), "true");
  assert.equal(body(after), body(before));
});

it("keeps ordinary checkbox glyphs as text", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>☒ ☑ ☐ ordinary text</w:t></w:r></w:p></w:body></w:document>')});
  const {nodes, controls} = await convert(input);
  assert.equal(controls.length, 0);
  assert.equal(body(nodes.find(n => n.name === "office:text")!), "☒ ☑ ☐ ordinary text");
});

it("keeps adjacent checkbox identities, authored state characters and mixed inner runs", async () => {
  const controlsXml = ["true", "false"].map(checked => `<w:sdt><w:sdtPr><w:alias w:val="A &amp; B"/><w:id w:val="12345"/><w14:checkbox><w14:checked w14:val="${checked}"/><w14:checkedState w14:val="0022"/><w14:uncheckedState w14:val="0026"/></w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:rPr><w:b/></w:rPr><w:t>☒</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>label</w:t></w:r></w:sdtContent></w:sdt>`).join("");
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body><w:p><w:r><w:t>Before</w:t></w:r>${controlsXml}<w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`)});
  const {nodes, controls} = await convert(input);
  assert.equal(controls.length, 2);
  assert.deepEqual(controls.map(n => attr(n, "checked") === "true"), [true, false]);
  for (const control of controls) {
    assert.equal(attr(control, "alias"), "A & B");
    assert.equal(attr(control, "checked-state"), '"');
    assert.equal(attr(control, "unchecked-state"), "&");
    assert.equal(body(control), "☒label");
    const spans = [...elements(control)].filter(n => n.name === "text:span");
    const styles = spans.map(span => nodes.find(n => n.name === "style:style" && attr(n, "name") === attr(span, "style-name"))!.children.find(n => n.name === "style:text-properties")!);
    assert.ok(styles.some(style => attr(style, "font-weight") === "bold"));
    assert.ok(styles.some(style => attr(style, "font-style") === "italic"));
  }
  assert.equal(body(nodes.find(n => n.name === "office:text")!), "Before☒label☒labelAfter");
});

for (const mode of ["storage failure", "cancel control", "cancel publication"] as const)
it(`keeps source and previous output intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("checkbox-on.docx"), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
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
