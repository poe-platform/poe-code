import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import references from "./fixtures/odt-rtf-legacy-dropdown/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-rtf-legacy-dropdown/${name}.odt`, import.meta.url)));
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function text(rtf: string) {
  const bytes = encode(rtf), parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  let step = parser.next(), result = "";
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") result += event.value;
    step = parser.next(value);
  }
  return result;
}
function groups(rtf: string, destination = "field") {
  const marker = destination === "field" ? "{\\field" : `{\\*\\${destination} `, result: string[] = [];
  let start = rtf.indexOf(marker);
  while (start >= 0) {
    let end = start, depth = 0;
    do {
      if (rtf[end] === "\\") end++;
      else if (rtf[end] === "{") depth++;
      else if (rtf[end] === "}") depth--;
      end++;
    } while (depth && end < rtf.length);
    assert.equal(depth, 0);
    result.push(rtf.slice(start, end));
    start = rtf.indexOf(marker, end);
  }
  return result;
}
function dropdowns(rtf: string) {
  return groups(rtf).map(field => {
    assert.ok(field.includes("FORMDROPDOWN"));
    assert.ok(field.includes("\\fftype2\\ffhaslistbox1"));
    return {selected: Number.parseInt(field.split("\\ffres")[1] ?? "0", 10),
      entries: groups(field, "ffl").map(entry => text(`{\\rtf1\\ansi\\uc1 ${entry.slice("{\\*\\ffl ".length, -1)}}`))};
  });
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "bytes") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/source.odt", input.slice()]]), original = input.slice();
  const args = ["--headless", "--convert-to", "rtf", "/source.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/source.odt", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get("/source.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), original);
    return decode(route === "bytes" ? files.get("/source.rtf") : await readFuseFile(fs, "/source.rtf"));
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Original ODT inputs, RTF field
// groups and independently reread DOCX lists; no runtime oracle or name claim.
for (const reference of references) it(`retains recorded ODT-to-RTF dropdowns: ${reference.name}`, async () => {
  const input = fixture(reference.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const rtf = await convert(input);
  assert.deepEqual(dropdowns(rtf), dropdowns(reference.rtfFields.join("")));
  assert.deepEqual(dropdowns(rtf), reference.rereadFields);
  assert.ok(text(rtf).startsWith("Before "), text(rtf));
  assert.ok(text(rtf).includes("After"), text(rtf));
  assert.ok(text(rtf).includes("Unchanged ordinary text."), text(rtf));
});
for (const route of ["command", "file"] as const) it(`retains editable ODT dropdowns through ${route}`, async () => {
  assert.deepEqual(dropdowns(await convert(fixture("paired"), route)), references[2]!.rereadFields);
});

it("rereads independent lists and changes only the first stored selection", async () => {
  const rtf = await convert(fixture("paired")), edited = rtf.replace("\\ffres0", "\\ffres1");
  assert.notEqual(edited, rtf);
  assert.equal(groups(edited)[1], groups(rtf)[1]);
  for (const [source, selected] of [[rtf, 0], [edited, 1]] as const) {
    const files = new Map([["/source.rtf", encode(source)]]);
    const result = await runSofficeCli(["--convert-to", "docx", "/source.rtf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.docx")!).get("word/document.xml"))))];
    const lists = nodes.filter(node => node.localName === "ddList").map(node => ({
      selected: Number(attr(node.children.find(child => child.localName === "result")!, "val")),
      entries: node.children.filter(child => child.localName === "listEntry").map(child => attr(child, "val"))
    }));
    assert.deepEqual(lists, [{...references[2]!.rereadFields[0], selected}, references[2]!.rereadFields[1]]);
    assert.ok(nodes.filter(node => node.localName === "t").map(node => node.text).join("").includes(selected ? "C<2" : "A&B"));
  }
});

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
function field(entries: string[], selected = 0) {
  return `<field:fieldmark field:type="vnd.oasis.opendocument.field.FORMDROPDOWN"><field:param field:value="${selected}" field:name="Dropdown_Selected"/>${entries.map(label => `<field:param field:value="${escapeXml(label)}" field:name="Dropdown_ListEntry"/>`).join("")}</field:fieldmark>`;
}
function document(body: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:field="urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0"><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}
it("streams long, empty and duplicate labels at adjacent, table and field-only anchors", async t => {
  const label = "a".repeat(16383) + '🚀 R&D {draft} \\ "quoted"', entries = ["", label, label];
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const rtf = await convert(document(`<text:p>${field(entries, 2)}${field([])} After${field(["Last"])}</text:p><table:table><table:table-row><table:table-cell><text:p>Cell ${field(["Table"])}</text:p></table:table-cell></table:table-row></table:table><text:p>${field(["Only"])}</text:p>`));
  assert.deepEqual(dropdowns(rtf), [{selected: 2, entries}, {selected: 0, entries: []}, {selected: 0, entries: ["Last"]}, {selected: 0, entries: ["Table"]}, {selected: 0, entries: ["Only"]}]);
  assert.ok(text(rtf).includes(" After"));
  assert.ok(text(rtf).includes("Cell "));
});
it("omits invalid selection indices and preserves ordered choices", async () => {
  const rtf = await convert(document(`<text:p>${field(["First", "Last"], 99)}${field(["First", "Last"], -1)}</text:p>`));
  assert.ok(!rtf.includes("\\ffres99"));
  assert.deepEqual(dropdowns(rtf), [{selected: 0, entries: ["First", "Last"]}, {selected: 0, entries: ["First", "Last"]}]);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps dropdown export atomic and releases scratch storage: ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture(references[0]!.name), saved = encode("previous RTF"), scratch = new Set<unknown>();
  const baseline = await convert(input);
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("\\ffl ")) {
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
    await writeFuseFile(backing, "/source.odt", input); await writeFuseFile(backing, "/source.rtf", saved);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/source.odt"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: encode(baseline).length - 1}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else if (mode === "output limit") await assert.rejects(pending, {name: "RangeError", message: "Output byte limit exceeded"});
    else await assert.rejects(pending, error => error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.odt", "source.rtf"]);
  } finally {await backing.destroy();}
});
