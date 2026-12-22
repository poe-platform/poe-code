import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-drop-caps/wasm.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports (wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0), using these exact DOCX inputs.
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function inspect(bytes: Uint8Array) {
  const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml")), {retainContent: true});
  const styles = new Map([...elements(root)].filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const read = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1))
    : node.content.map(child => child.kind === "element" ? read(child) : child.kind === "text" ? child.text : "").join("");
  const paragraphs = [...elements(root)].filter(node => node.name === "text:p");
  return {styles, paragraphs, read};
}
const paragraph = `Amber begins this paragraph. ${Array.from({length: 60}, (_, i) => `B${String(i + 1).padStart(2, "0")}`).join(" ")}`;
const following = "FOLLOWING paragraph remains after the decorated paragraph.";

for (const reference of references) it(`preserves editable DOCX drop caps in ODT: ${reference.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-drop-caps/${reference.name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  const {styles, paragraphs, read} = inspect(files.get("/input.odt")!);
  assert.deepEqual(paragraphs.map(read), [paragraph, following]);
  const firstStyle = styles.get(attr(paragraphs[0]!, "text:style-name"))!;
  const cap = [...elements(firstStyle)].find(node => node.name === "style:drop-cap");
  assert.deepEqual(cap ? Object.fromEntries(cap.attributes.map(attribute => [attribute.name.slice("style:".length), attribute.value])) : null, reference.dropCap);
  const followingStyle = styles.get(attr(paragraphs[1]!, "text:style-name"))!;
  assert.ok(![...elements(followingStyle)].some(node => node.name === "style:drop-cap"));
  assert.ok(!paragraphs.some(node => [...elements(node)].some(child => child.name === "text:line-break")));
  const spans = [...elements(paragraphs[0]!)].filter(node => node.name === "text:span");
  for (const span of spans) {
    const properties = styles.get(attr(span, "text:style-name"))!.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-size"), "18pt");
    const styledCap = reference.name.endsWith("styled-letter") && read(span) === "A";
    assert.equal(attr(properties, "fo:font-weight"), styledCap ? "bold" : "normal");
    assert.equal(attr(properties, "fo:color")?.toLowerCase(), styledCap ? "#0066cc" : "#222222");
    assert.equal(attr(properties, "fo:font-family"), styledCap || reference.name.includes("-times-") ? "Times New Roman" : "Arial");
  }
});

it("exposes editable drop caps through the command with unchanged input bytes", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-drop-caps/docx-drop-caps-arial-distance6.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--convert-to", "odt", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const {paragraphs, read} = inspect(await readFuseFile(fs, "/input.odt"));
    assert.deepEqual(paragraphs.map(read), [paragraph, following]);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const cap = (text: string, properties = 'w:dropCap="drop" w:lines="3"') => `<w:p><w:pPr><w:framePr ${properties}/></w:pPr>${run(text)}</w:p>`;
async function convertBody(body: string) {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  return inspect(files.get("/input.odt")!);
}

for (const [name, body, expected] of [
  ["orphan fragment", cap("A"), ["A"]],
  ["ordinary frame", cap("A", 'w:dropCap="none" w:lines="3"') + `<w:p>${run("body")}</w:p>`, ["A", "body"]],
  ["table boundary", cap("A") + `<w:tbl><w:tr><w:tc><w:p>${run("cell")}</w:p></w:tc></w:tr></w:tbl><w:p>${run("body")}</w:p>`, ["A", "cell", "body"]],
  ["section boundary", `<w:p><w:pPr><w:framePr w:dropCap="drop" w:lines="3"/><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:pPr>${run("A")}</w:p><w:p>${run("body")}</w:p>`, ["A", "body"]]
] as const) it(`retains paragraph boundaries around a drop-cap ${name}`, async () => {
  const {paragraphs, read, styles} = await convertBody(body);
  assert.deepEqual(paragraphs.map(read), expected);
  assert.ok(![...styles.values()].some(style => [...elements(style)].some(node => node.name === "style:drop-cap")));
});

it("keeps multiple initial runs, bookmark offsets and body paragraph formatting", async () => {
  const body = `<w:p><w:pPr><w:framePr w:dropCap="drop" w:lines="2"/></w:pPr><w:bookmarkStart w:id="0" w:name="Initial"/>${run("É", '<w:b/><w:color w:val="0066CC"/>')}${run("m", "<w:i/>")}<w:bookmarkEnd w:id="0"/></w:p>` +
    `<w:p><w:pPr><w:jc w:val="right"/><w:spacing w:before="120" w:after="240"/></w:pPr>${run("ber ", "<w:u w:val=\"single\"/>")}${run("body")}</w:p><w:p>${run("following")}</w:p>`;
  const {paragraphs, read, styles} = await convertBody(body);
  assert.deepEqual(paragraphs.map(read), ["Émber body", "following"]);
  const style = styles.get(attr(paragraphs[0]!, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:paragraph-properties")!;
  assert.equal(attr(properties, "fo:text-align"), "right");
  assert.equal(attr(properties, "fo:margin-top"), "6pt");
  assert.equal(attr(properties, "fo:margin-bottom"), "12pt");
  const drop = properties.children.find(node => node.name === "style:drop-cap")!;
  assert.equal(attr(drop, "style:length"), "2");
  const spans = [...elements(paragraphs[0]!)].filter(node => node.name === "text:span");
  assert.deepEqual(spans.map(read), ["É", "m", "ber ", "body"]);
  const runProperties = spans.map(span => styles.get(attr(span, "text:style-name"))!.children.find(node => node.name === "style:text-properties")!);
  assert.equal(attr(runProperties[0]!, "fo:font-weight"), "bold");
  assert.equal(attr(runProperties[0]!, "fo:color"), "#0066cc");
  assert.equal(attr(runProperties[1]!, "fo:font-style"), "italic");
  assert.equal(attr(runProperties[2]!, "style:text-underline-style"), "solid");
  assert.deepEqual(paragraphs[0]!.children.filter(node => node.name.startsWith("text:bookmark")).map(node => [node.name, attr(node, "text:name")]), [["text:bookmark-start", "Initial"], ["text:bookmark-end", "Initial"]]);
});
