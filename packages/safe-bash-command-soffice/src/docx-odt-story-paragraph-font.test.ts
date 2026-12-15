import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function source(kind: "header" | "footer", family: string) {
  const font = (name: string) => `<w:rFonts w:ascii="${name}" w:hAnsi="${name}"/>`;
  const paragraph = (properties: string, runs = "") => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>${properties}</w:pPr>${runs}</w:p>`;
  const marker = `<w:r><w:rPr>${font("Arial")}<w:sz w:val="22"/></w:rPr><w:t>Story marker</w:t></w:r>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body marker</w:t></w:r></w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${font("Arial")}<w:sz w:val="48"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr>${font(family)}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="Reset"><w:basedOn w:val="Child"/><w:rPr>${font("Arial")}</w:rPr></w:style></w:styles>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}>` +
      paragraph('<w:pStyle w:val="Base"/>') +
      paragraph('<w:pStyle w:val="Child"/>', marker) +
      paragraph('<w:pStyle w:val="Reset"/>') +
      paragraph("") +
      paragraph('<w:pStyle w:val="Child"/>') +
      `</w:${kind === "header" ? "hdr" : "ftr"}>`)
  });
}

function inspect(bytes: Uint8Array, kind: "header" | "footer", family: string) {
  const parts = readZipArchiveEntries(bytes);
  const styles = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml")), {retainContent: true}))];
  const properties = (node: XmlElement) => {
    const style = styles.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"));
    const properties = style?.children.find(child => child.localName === "text-properties");
    assert.ok(properties);
    const parent = styles.find(node => node.localName === "style" && attr(node, "name") === attr(style!, "parent-style-name"));
    const inherited = parent?.children.find(node => node.localName === "text-properties");
    return [attr(properties, "font-family") ?? (inherited && attr(inherited, "font-family")), attr(properties, "font-size") ?? (inherited && attr(inherited, "font-size"))];
  };
  const story = styles.find(node => node.localName === kind)!;
  const paragraphs = story.children.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(properties), [family, family, "Arial", "Arial", family].map(name => [name, "24pt"]));
  assert.deepEqual(paragraphs.map(text), ["", "Story marker", "", "", ""]);
  const runs = [...elements(story)].filter(node => node.localName === "span");
  assert.deepEqual(runs.map(node => [text(node), ...properties(node)]), [["Story marker", "Arial", "11pt"]]);
  const content = [...elements(parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true}))];
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Body marker"]);
}

// The six recorded LibreOffice WASM controls retain the empty paragraph's face.
for (const kind of ["header", "footer"] as const) for (const family of ["Courier New", "Calibri", "Cambria", "Arial", "Times New Roman", "Liberation Sans"]) {
  it(`retains empty ${kind} paragraph family ${family} independently of visible runs`, async () => {
    const input = source(kind, family), original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, kind, family);
    assert.deepEqual(input, original);
  });
}

for (const route of ["file", "command"] as const) it(`retains empty paragraph fonts through ${route}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = source("footer", "Cambria");
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.odt", encode("previous ODT"));
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0);
    inspect(await readFuseFile(fs, "/source.odt"), "footer", "Cambria");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
