import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
type Kind = "footnote" | "endnote";
function fixture(kind: Kind, section?: string, settings?: string, count = 2) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const properties = (format?: string) => format === undefined ? "" : `<w:${kind}Pr><w:numFmt w:val="${format}"/></w:${kind}Pr>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body><w:p>${Array.from({length: count}, (_, i) => `<w:r><w:t>Body${i + 1}</w:t><w:${kind}Reference w:id="${count - i}"/></w:r>`).join("")}</w:p><w:sectPr>${properties(section)}</w:sectPr></w:body></w:document>`),
    "word/settings.xml": encode(`<w:settings xmlns:w="${w}">${properties(settings)}</w:settings>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${w}">${Array.from({length: count}, (_, i) => `<w:${kind} w:id="${i + 1}"><w:p><w:r><w:${kind}Ref/><w:t>Note${count - i}</w:t></w:r></w:p></w:${kind}>`).join("")}</w:${kind}s>`)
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
// Recorded from the ten supplied DOCX -> ODT -> PDF controls in actual
// LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2).
const formats = [
  {source: "decimal", odt: "1", labels: ["1", "2"]},
  {source: "upperRoman", odt: "I", labels: ["I", "II"]},
  {source: "lowerRoman", odt: "i", labels: ["i", "ii"]},
  {source: "upperLetter", odt: "A", labels: ["A", "B"]},
  {source: "lowerLetter", odt: "a", labels: ["a", "b"]}
];
function check(result: NonNullable<Awaited<ReturnType<typeof convert>>>, kind: Kind, format: typeof formats[number]) {
  const configuration = result.styles.find(node => node.localName === "notes-configuration" && attr(node, "note-class") === kind);
  assert.ok(configuration, `${kind} automatic numbering configuration`);
  assert.equal(attr(configuration, "num-format"), format.odt);
  assert.equal(attr(configuration, "num-letter-sync"), format.source.endsWith("Letter") ? "true" : undefined);
  const notes = result.content.filter(node => node.localName === "note");
  assert.equal(new Set(notes.map(node => attr(node, "id"))).size, format.labels.length);
  assert.deepEqual(notes.map(node => attr(node, "note-class")), format.labels.map(() => kind));
  assert.deepEqual(notes.map(node => node.children[0]!.text), format.labels);
  assert.ok(notes.every(node => attr(node.children[0]!, "label") === undefined), "citations stay automatic and editable");
  assert.deepEqual(notes.map(node => [...elements(node.children[1]!)].map(child => child.text).join("")), format.labels.map((_, i) => `Note${i + 1}`));
}
for (const kind of ["footnote", "endnote"] as const) {
  for (const format of formats) it(`retains automatic ${kind} ${format.source} numbering in ODT`, async () => {
    check((await convert(fixture(kind, format.source)))!, kind, format);
  });
  for (const route of ["file", "command"] as const) it(`inherits ${kind} settings and lets section format override them (${route})`, async () => {
    check((await convert(fixture(kind, undefined, "upperLetter"), route))!, kind, formats[3]!);
    check((await convert(fixture(kind, "lowerRoman", "upperLetter"), route))!, kind, formats[2]!);
  });
  it(`preserves default ${kind} numbering`, async () => {
    check((await convert(fixture(kind)))!, kind, formats[kind === "footnote" ? 0 : 2]!);
  });
  it(`keeps repeated-letter ${kind} numbering after Z`, async () => {
    const labels = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", "AA", "BB"];
    check((await convert(fixture(kind, "upperLetter", undefined, labels.length)))!, kind, {...formats[3]!, labels});
  });
  for (const route of ["async", "file", "command"] as const) it(`rejects unsupported ${kind} formats without replacing output (${route})`, async () => {
    await convert(fixture(kind, "unknown"), route, false);
  });
}

for (const route of ["async", "file", "command"] as const) it(`retains unnumbered endnote bodies and empty automatic citations (${route})`, async () => {
  check((await convert(fixture("endnote", "none"), route))!, "endnote", {source: "none", odt: "", labels: ["", ""]});
});

// Recorded WASM exports retain semantic notes with empty citations and num-format="".
for (const variant of ["one", "two", "bold", "unicode", "decimal"]) it(`retains the supplied ${variant} endnotes and their formatting`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-endnote-none/odt-unnumbered-endnotes-${variant}.docx`, import.meta.url)));
  const result = (await convert(input))!;
  const notes = result.content.filter(node => node.localName === "note");
  assert.equal(new Set(notes.map(node => attr(node, "id"))).size, variant === "one" ? 1 : 2);
  assert.deepEqual(notes.map(node => node.children[0]!.text), notes.map((_, i) => variant === "decimal" ? String(i + 1) : ""));
  assert.ok(notes.every(node => attr(node.children[0]!, "label") === undefined));
  const configuration = result.styles.find(node => node.localName === "notes-configuration" && attr(node, "note-class") === "endnote")!;
  assert.equal(attr(configuration, "num-format"), variant === "decimal" ? "1" : "");
  for (const [index, note] of notes.entries()) {
    const paragraphs = note.children[1]!.children;
    assert.equal(paragraphs.length, 2);
    assert.deepEqual(paragraphs.map(text), [index ? "Before Note two After" : variant === "unicode" ? "café naïve – résumé Abc xyz After" : "Before Abc xyz After", "Second paragraph"]);
    const firstSpan = paragraphs[0]!.children[0]!;
    const style = result.content.find(node => attr(node, "name") === attr(firstSpan, "style-name"))!;
    assert.equal(attr(style.children[0]!, "font-weight"), variant === "bold" && !index ? "bold" : "normal");
    const bodyParagraph = result.content.find(node => node.localName === "text")!.children[index]!;
    assert.ok([...elements(bodyParagraph)].includes(note));
  }
});
for (const placement of ["start", "end", "alone", "adjacent", "repeated"]) it(`retains zero-width endnote anchors at ${placement}`, async () => {
  const parts = Object.fromEntries(readZipArchiveEntries(fixture("endnote", "none")));
  const reference = '<w:endnoteReference w:id="2"/>';
  const body = placement === "start" ? reference + '<w:t>Body</w:t>' : placement === "end" ? '<w:t>Body</w:t>' + reference : placement === "alone" ? reference : reference + `<w:endnoteReference w:id="${placement === "repeated" ? 2 : 1}"/>`;
  parts["word/document.xml"] = encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r>${body}</w:r></w:p><w:sectPr><w:endnotePr><w:numFmt w:val="none"/></w:endnotePr></w:sectPr></w:body></w:document>`);
  const result = (await convert(createStoredZipArchive(parts)))!;
  const notes = result.content.filter(node => node.localName === "note");
  assert.deepEqual(notes.map(node => [...elements(node.children[1]!)].map(child => child.text).join("")), placement === "adjacent" ? ["Note1", "Note2"] : ["Note1"]);
  assert.ok(notes.every(node => node.children[0]!.text === ""));
  const references = result.content.filter(node => node.localName === "note-ref");
  assert.equal(references.length, placement === "repeated" ? 1 : 0);
  if (references.length) {assert.equal(attr(references[0]!, "ref-name"), attr(notes[0]!, "id")); assert.equal(references[0]!.text, "");}
});
