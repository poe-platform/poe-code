import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/odt-docx-formtext/expected.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-formtext/${name}.odt`, import.meta.url)));
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  const fields: {name: string | undefined; help: string | undefined; status: string | undefined; default: string | undefined; instruction: string; markers: string[]; result: string}[] = [];
  let current: (typeof fields)[number] | undefined;
  for (const node of nodes) {
    if (node.localName === "fldChar") {
      const marker = attr(node, "fldCharType")!;
      if (marker === "begin") {
        assert.equal(current, undefined, "fields must have separate ownership");
        const data = node.children.find(child => child.localName === "ffData")!;
        assert.ok(data, "typed legacy field metadata");
        const input = data.children.find(child => child.localName === "textInput")!;
        assert.ok(input, "legacy text input");
        const value = (name: string) => {const child = data.children.find(child => child.localName === name); return child && attr(child, "val");};
        current = {name: value("name"), help: value("helpText"), status: value("statusText"), default: input.children.find(child => child.localName === "default")?.attributes.find(attribute => attribute.localName === "val")?.value, instruction: "", markers: [], result: ""};
        fields.push(current);
      }
      assert.ok(current, "marker belongs to a field");
      current.markers.push(marker);
      if (marker === "end") current = undefined;
    } else if (current && node.localName === "instrText") current.instruction += node.text;
    else if (current && node.localName === "t") current.result += node.text;
  }
  assert.equal(current, undefined, "all fields end");
  for (const field of fields) field.instruction = field.instruction.trim();
  return {fields, paragraphs: nodes.filter(node => node.localName === "p").map(node => [...elements(node)].filter(child => child.localName === "t").map(child => child.text).join(""))};
}
async function convert(input: Uint8Array, route: "command" | "async" | "file" = "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.odt", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return route === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
  } finally {await fs.destroy();}
}

// Exact ODT inputs and scoped DOCX properties recorded with
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Max length is absent from the ODT source and is deliberately not inferred.
for (const reference of references) it(`preserves legacy text fieldmarks in DOCX: ${reference.name}`, async () => {
  const input = fixture(reference.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  assert.deepEqual(inspect(await convert(input)), {fields: reference.fields, paragraphs: reference.paragraphs});
});
for (const route of ["async", "file"] as const) it(`preserves independent text fields through the ${route} API`, async () => {
  assert.deepEqual(inspect(await convert(fixture("pair"), route)).fields, references[2]!.fields);
});

it("allows editing the first exported field without changing the second or other ZIP members", async () => {
  const output = await convert(fixture("pair")), members = readZipArchiveEntries(output);
  const xml = decode(members.get("word/document.xml"));
  assert.equal(xml.split("Alex").length, 2);
  const edited = createStoredZipArchive({...Object.fromEntries(members), "word/document.xml": new TextEncoder().encode(xml.replace("Alex", "Ada"))});
  const changed = readZipArchiveEntries(edited);
  for (const [name, bytes] of members) if (name !== "word/document.xml") assert.deepEqual(changed.get(name), bytes);
  const editedXml = decode(changed.get("word/document.xml"));
  assert.equal(editedXml.slice(editedXml.indexOf('<w:name w:val="Second"')), xml.slice(xml.indexOf('<w:name w:val="Second"')));
  const fields = inspect(edited).fields;
  assert.deepEqual(fields, [{...references[2]!.fields[0], result: "Ada"}, references[2]!.fields[1]]);
  const files = new Map([["/edited.docx", edited]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/edited.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(decode(files.get("/edited.txt")).trim(), "Before Ada / Sam After\nUnchanged ordinary text.");
});

for (const mode of ["success", "input limit", "output limit", "cancellation", "storage failure"] as const) it(`keeps form text output atomic and cleans up on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("pair"), saved = new TextEncoder().encode("existing output"), handles = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes(" FORMTEXT ")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancellation") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const tracked = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {
      const handle = await fs.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 65536); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 65536); return fs.write!(...args);}
  };
  try {
    await writeFuseFile(fs, "/source.odt", input); await writeFuseFile(fs, "/source.docx", saved);
    const pending = runSofficeFileCli(["--convert-to", "docx", "/source.odt"], {filesystem: tracked, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 8} : mode === "output limit" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "success") assert.equal((await pending).exitCode, 0);
    else if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode));}
    else await assert.rejects(pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), input);
    const output = await readFuseFile(fs, "/source.docx");
    if (mode === "success") assert.deepEqual(inspect(output).fields, references[2]!.fields); else assert.deepEqual(output, saved);
    if (mode === "cancellation" || mode === "storage failure") assert.ok(reached, "injected failure while retaining the text field");
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});


it("keeps unstyled fields and long escaped metadata independent across text chunks", async () => {
  const value = "é".repeat(2047) + "😀<&\"", escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:field="urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0"><office:body><office:text><text:p>Before <field:fieldmark-start text:name="${escape(value)}" field:type="vnd.oasis.opendocument.field.FORMTEXT"><field:param field:value="${escape(value)}" field:name="Content"/><field:param field:name="Help" field:value=""/></field:fieldmark-start><field:fieldmark-separator/>A<text:span>lex</text:span><field:fieldmark-end/> / <field:fieldmark-start field:type="vnd.oasis.opendocument.field.FORMTEXT" text:name="Second"/><field:fieldmark-separator/>Sam<field:fieldmark-end/> After</text:p></office:text></office:body></office:document-content>`;
  const actual = inspect(await convert(createStoredZipArchive({"content.xml": new TextEncoder().encode(xml)}), "async"));
  assert.deepEqual(actual, {fields: [
    {name: value, help: "", status: undefined, default: value, instruction: "FORMTEXT", markers: ["begin", "separate", "end"], result: "Alex"},
    {name: "Second", help: undefined, status: undefined, default: undefined, instruction: "FORMTEXT", markers: ["begin", "separate", "end"], result: "Sam"}
  ], paragraphs: ["Before Alex / Sam After"]});
});
