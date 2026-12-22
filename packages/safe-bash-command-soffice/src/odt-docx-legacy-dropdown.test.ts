import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/odt-docx-legacy-dropdown/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-legacy-dropdown/${name}.odt`, import.meta.url)));
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  return {
    fields: nodes.filter(node => node.localName === "ffData").map(node => {
      const list = node.children.find(child => child.localName === "ddList")!;
      return {name: attr(node.children.find(child => child.localName === "name")!, "val"),
        selection: Number(attr(list.children.find(child => child.localName === "result")!, "val")),
        choices: list.children.filter(child => child.localName === "listEntry").map(child => attr(child, "val"))};
    }),
    instructions: nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()),
    markers: nodes.filter(node => node.localName === "fldChar").map(node => attr(node, "fldCharType")),
    text: nodes.filter(node => node.localName === "t").map(node => node.text).join("")
  };
}
async function convert(input: Uint8Array, route: "command" | "bytes" | "file" = "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.odt", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return route === "bytes" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Unchanged ODT inputs and
// compact DOCX expectations cover legacy names, ordered choices and selection.
// Dropdown Help/Hint, plain TXT whitespace and page layout are outside this scope.
for (const reference of references) it(`retains editable ODT dropdown ${reference.name}`, async () => {
  const input = fixture(reference.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const output = await convert(input), actual = inspect(output);
  assert.deepEqual(actual.fields, reference.fields);
  assert.deepEqual(actual.instructions, reference.fields.map(() => "FORMDROPDOWN"));
  assert.deepEqual(actual.markers, reference.fields.flatMap(() => ["begin", "separate", "end"]));
  assert.ok(actual.text.startsWith("Before "), actual.text);
  assert.ok(actual.text.endsWith("AfterUnchanged ordinary text."), actual.text);
  const files = new Map([["/input.docx", output]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const text = PdfDocument.load(files.get("/input.pdf")!).getPage(0).extractText();
  for (const field of reference.fields) assert.ok(text.includes(field.choices[field.selection]!), text);
});
for (const route of ["bytes", "file"] as const) it(`preserves dropdowns through the ${route} API`, async () => {
  assert.deepEqual(inspect(await convert(fixture("paired"), route)).fields, references[2]!.fields);
});

it("streams long labels and retains empty and duplicate choices in field-only paragraphs", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const label = "a".repeat(16383) + '🚀<&"', escaped = label.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:field="urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0"><office:body><office:text><text:p><field:fieldmark text:name="Long" field:type="vnd.oasis.opendocument.field.FORMDROPDOWN"><field:param field:value="2" field:name="Dropdown_Selected"/><field:param field:value="" field:name="Dropdown_ListEntry"/><field:param field:value="${escaped}" field:name="Dropdown_ListEntry"/><field:param field:value="${escaped}" field:name="Dropdown_ListEntry"/></field:fieldmark><field:fieldmark text:name="Empty" field:type="vnd.oasis.opendocument.field.FORMDROPDOWN"/></text:p></office:text></office:body></office:document-content>`)});
  const actual = inspect(await convert(input));
  assert.deepEqual(actual.fields, [{name: "Long", choices: ["", label, label], selection: 2}, {name: "Empty", choices: [], selection: 0}]);
  assert.deepEqual(actual.markers, ["begin", "separate", "end", "begin", "separate", "end"]);
});

it("reopens an independently edited first selection without changing the second field", async () => {
  const output = await convert(fixture("paired")), parts = readZipArchiveEntries(output);
  const source = decode(parts.get("word/document.xml"));
  assert.ok(source.includes('<w:result w:val="0"/>'));
  parts.set("word/document.xml", encode(source.replace('<w:result w:val="0"/>', '<w:result w:val="1"/>')));
  const edited = createStoredZipArchive(Object.fromEntries(parts));
  assert.deepEqual(inspect(edited).fields, [{...references[2]!.fields[0], selection: 1}, references[2]!.fields[1]]);
  for (const [name, bytes] of readZipArchiveEntries(output)) if (name !== "word/document.xml") assert.deepEqual(parts.get(name), bytes);
  for (const [input, labels] of [[output, ["A&B", "Café"]], [edited, ["C<2", "Café"]]] as const) {
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const text = PdfDocument.load(files.get("/input.pdf")!).getPage(0).extractText();
    for (const label of labels) assert.ok(text.includes(label), text);
  }
});

for (const mode of ["cancel", "storage", "budget"] as const) it(`keeps output atomic and releases scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const input = fixture("paired"), reason = new Error("dropdown storage failed"), saved = encode("previous DOCX");
  let injected = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (mode !== "budget" && decode(bytes).includes("<w:ddList>")) {
      injected = true;
      if (mode === "cancel") controller.abort(reason);
      else throw reason;
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", saved);
    let diagnostic = "";
    const pending = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "cancel") await assert.rejects(pending, error => error === reason);
    else if (mode === "budget") await assert.rejects(pending, /limit/i);
    else {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(reason.message), diagnostic);}
    if (mode !== "budget") assert.equal(injected, true);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.equal(scratch.size, 0);
  } finally {await fs.destroy();}
});
