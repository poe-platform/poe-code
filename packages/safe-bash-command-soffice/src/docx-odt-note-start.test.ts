import assert from "node:assert/strict";
import {it} from "node:test";
import {readFileSync} from "node:fs";
import customLabels from "./fixtures/docx-odt-custom-label/wasm.json" with {type: "json"};
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
type Kind = "footnote" | "endnote";
function fixture(kind: Kind, start?: string, format = "decimal", settingsStart?: string, restart?: string, custom?: {flag?: string | undefined; xml: string}) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body><w:p>${[8, 3].map((id, i) => `<w:r><w:t>Body${i + 1}</w:t><w:${kind}Reference w:id="${id}"${i === 0 && custom?.flag !== undefined ? ` w:customMarkFollows="${custom.flag}"` : ""}/>${i === 0 && custom ? `<w:t>${custom.xml}</w:t>` : ""}</w:r>`).join("")}</w:p><w:sectPr><w:${kind}Pr><w:numFmt w:val="${format}"/>${start === undefined ? "" : `<w:numStart w:val="${start}"/>`}${restart === undefined ? "" : `<w:numRestart w:val="${restart}"/>`}</w:${kind}Pr></w:sectPr></w:body></w:document>`),
    "word/settings.xml": encode(`<w:settings xmlns:w="${w}">${settingsStart === undefined ? "" : `<w:${kind}Pr><w:numStart w:val="${settingsStart}"/></w:${kind}Pr>`}</w:settings>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${w}">${[3, 8].map(id => `<w:${kind} w:id="${id}"><w:p><w:r><w:${kind}Ref/><w:t>Note${id}</w:t></w:r></w:p></w:${kind}>`).join("")}</w:${kind}s>`)
  });
}
async function convert(input: Uint8Array, route: "async" | "file" | "command" = "async", success = true) {
  const original = input.slice(), saved = encode("previous ODT"), files = new Map([["/input.docx", input], ["/input.odt", saved]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "odt", "/input.docx"], io = {stdout: {async write() {}}, stderr: {async write() {}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", saved);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, success ? 0 : 1, "stderr" in result ? result.stderr : undefined);
    assert.deepEqual(route === "async" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    const output = route === "async" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt");
    if (!success) {assert.deepEqual(output, saved); return;}
    const parts = readZipArchiveEntries(output);
    const content = [...elements(parseXml(decode(parts.get("content.xml"))))], styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
    for (const node of elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))) {
      const path = attr(node, "full-path");
      if (path && path !== "/") assert.ok(parts.has(path), path);
    }
    for (const node of [...content, ...styles]) for (const attribute of ["style-name", "citation-style-name", "citation-body-style-name"]) {
      const name = attr(node, attribute);
      if (name) assert.ok([...content, ...styles].some(style => attr(style, "name") === name), name);
    }
    return {content, styles};
  } finally {await fs.destroy();}
}
// Recorded DOCX -> ODT -> PDF labels from actual LibreOffice WASM 24.8.8
// (@matbee/libreoffice-converter 2.7.2). Letter numbering repeats each letter.
const cases = [
  {format: "decimal", odt: "1", start: 9, labels: ["9", "10"]},
  {format: "upperRoman", odt: "I", start: 9, labels: ["IX", "X"]},
  {format: "upperRoman", odt: "I", start: 3999, labels: ["MMMCMXCIX", "MMMM"]},
  {format: "lowerRoman", odt: "i", start: 9, labels: ["ix", "x"]},
  {format: "lowerRoman", odt: "i", start: 3999, labels: ["mmmcmxcix", "mmmm"]},
  {format: "upperLetter", odt: "A", start: 26, labels: ["Z", "AA"]},
  {format: "upperLetter", odt: "A", start: 27, labels: ["AA", "BB"]},
  {format: "upperLetter", odt: "A", start: 52, labels: ["ZZ", "AAA"]},
  {format: "lowerLetter", odt: "a", start: 26, labels: ["z", "aa"]},
  {format: "lowerLetter", odt: "a", start: 27, labels: ["aa", "bb"]},
  {format: "lowerLetter", odt: "a", start: 52, labels: ["zz", "aaa"]}
];
function check(result: NonNullable<Awaited<ReturnType<typeof convert>>>, kind: Kind, sample: typeof cases[number], custom = false) {
  const configuration = result.styles.find(node => node.localName === "notes-configuration" && attr(node, "note-class") === kind);
  assert.ok(configuration);
  assert.equal(attr(configuration, "num-format"), sample.odt);
  assert.equal(attr(configuration, "num-letter-sync"), sample.format.endsWith("Letter") ? "true" : undefined);
  assert.equal(attr(configuration, "start-value"), String(sample.start - 1));
  assert.equal(attr(configuration, "start-numbering-at"), kind === "footnote" ? "document" : undefined);
  const notes = result.content.filter(node => node.localName === "note");
  assert.equal(new Set(notes.map(node => attr(node, "id"))).size, 2);
  assert.deepEqual(notes.map(node => attr(node, "note-class")), [kind, kind]);
  assert.deepEqual(notes.map(node => node.children[0]!.text), sample.labels);
  assert.ok(notes.slice(custom ? 1 : 0).every(node => attr(node.children[0]!, "label") === undefined), "citations remain automatic and editable");
  assert.deepEqual(notes.map(node => [...elements(node.children[1]!)].map(child => child.text).join("")), ["Note8", "Note3"]);
}
for (const kind of ["footnote", "endnote"] as const) {
  for (const sample of cases) it(`retains ODT ${kind} ${sample.format} starting at ${sample.start}`, async () => {
    check((await convert(fixture(kind, String(sample.start), sample.format)))!, kind, sample);
  });
  for (const route of ["file", "command"] as const) it(`resolves ${kind} start from settings and section overrides (${route})`, async () => {
    check((await convert(fixture(kind, undefined, "decimal", "9"), route))!, kind, cases[0]!);
    check((await convert(fixture(kind, "9", "decimal", "26"), route))!, kind, cases[0]!);
    check((await convert(fixture(kind, "1", "decimal", "9"), route))!, kind, {...cases[0]!, start: 1, labels: ["1", "2"]});
  });
  it(`preserves omitted and explicit default ${kind} starts`, async () => {
    for (const start of [undefined, "1"]) check((await convert(fixture(kind, start)))!, kind, {...cases[0]!, start: 1, labels: ["1", "2"]});
  });
  for (const route of ["async", "file", "command"] as const) it(`rejects invalid ${kind} starts without replacing output (${route})`, async () => {
    for (const start of ["-1", "1.5", "2147483648"]) await convert(fixture(kind, start), route, false);
  });
}
it("keeps each-page footnotes distinct from document-wide numbering", async () => {
  const result = (await convert(fixture("footnote", "1", "decimal", undefined, "eachPage")))!;
  const configuration = result.styles.find(node => node.localName === "notes-configuration")!;
  assert.equal(attr(configuration, "start-numbering-at"), "page");
  assert.equal(attr(configuration, "start-value"), "0");
});

for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["none", "storage limit", "cancel publication", "output limit"] as const)
it(`ODT ${kind} starts preserve bounded IO and atomic output: ${failure}`, async () => {
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(fixture(kind, "9", "decimal", undefined, undefined, {flag: "1", xml: "†"}))), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
  const fs = createMemoryFuseFileSystem(), saved = encode("previous ODT"), controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", saved);
    fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
    fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
    fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args);};
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384, "bounded backing writes");
        if (++writes === 8 && failure === "storage limit") throw stopped;
      }
      return write(...args);
    };
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        largest = Math.max(largest, bytes.length);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const operation = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 10} : {}}).execute({
      fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(["--convert-to", "odt", "/input.docx"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "none") {assert.equal((await operation()).exitCode, 0); assert.ok(largest > 0 && largest <= 16384);}
    else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
    fs.read = read;
    assert.ok(created > 0 && writes > 0); assert.equal(closed, created);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.odt"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});

for (const kind of ["footnote", "endnote"] as const) {
  for (const sample of [
    {flag: "1", xml: "*", label: "*"},
    {flag: "true", xml: "†", label: "†"},
    {flag: "on", xml: "&amp;&lt;&gt;&quot;&apos;", label: String.fromCharCode(38, 60, 62, 34, 39)},
    {flag: "0", xml: "*", label: undefined},
    {flag: "false", xml: "†", label: undefined},
    {flag: undefined, xml: "", label: undefined}
  ]) it(`retains authored ODT ${kind} custom label (${sample.flag})`, async () => {
    const result = (await convert(fixture(kind, "1", "decimal", undefined, undefined, sample)))!;
    const notes = result.content.filter(node => node.localName === "note");
    assert.deepEqual(notes.map(node => attr(node.children[0]!, "label")), [sample.label, undefined]);
    check(result, kind, {...cases[0]!, start: 1, labels: sample.label ? [sample.label, "1"] : ["1", "2"]}, !!sample.label);
  });
  for (const route of ["file", "command"] as const) it(`exports custom ${kind} labels (${route})`, async () => {
    const result = (await convert(fixture(kind, "9", "decimal", undefined, undefined, {flag: "1", xml: "†"}), route))!;
    const notes = result.content.filter(node => node.localName === "note");
    assert.deepEqual(notes.map(node => attr(node.children[0]!, "label")), ["†", undefined]);
    check(result, kind, {...cases[0]!, labels: ["†", "9"]}, true);
  });
}

// Recorded from @matbee/libreoffice-converter 2.7.2 (LibreOffice WASM).
// Custom labels survive ODT reopening; automatic citations carry no text:label.
for (const sample of customLabels) it(`matches WASM ODT note metadata: ${sample.file}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-custom-mark/${sample.file}`, import.meta.url)));
  const result = (await convert(input))!;
  assert.deepEqual(result.content.filter(node => node.localName === "note").map(node => ({
    kind: attr(node, "note-class"), citation: node.children[0]!.text,
    label: attr(node.children[0]!, "label") ?? null
  })), sample.notes);
});
