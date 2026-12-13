import assert from "node:assert/strict";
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
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function source(distance: number | undefined, paragraphs = ["Footer"], footer = true) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/>${footer ? '<w:footerReference w:type="default" r:id="footer"/>' : ""}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800" w:header="720"${distance === undefined ? "" : ` w:footer="${distance * 20}"`}/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}><w:p><w:r><w:t>Header</w:t></w:r></w:p></w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraphs.map((value, index) => `<w:p><w:pPr><w:jc w:val="${["left", "center", "right"][index % 3]}"/></w:pPr>${value ? `<w:r><w:rPr><w:b/></w:rPr><w:t>${value}</w:t></w:r>${paragraphs.length > 1 ? '<w:r><w:rPr><w:b w:val="0"/></w:rPr><w:br/><w:t>tail</w:t></w:r>' : ""}` : ""}</w:p>`).join("")}</w:ftr>`)
  });
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Body"]);
  const layout = styles.find(node => node.localName === "page-layout-properties")!;
  for (const [name, value] of Object.entries({"page-width": "612pt", "page-height": "792pt", "margin-top": "36pt", "margin-left": "90pt", "margin-right": "90pt"})) assert.equal(attr(layout, name), value);
  const header = styles.find(node => node.localName === "header-style")!.children[0]!;
  assert.deepEqual(header.attributes.map(attribute => [attribute.name, attribute.value]), [["fo:min-height", "36pt"]]);
  assert.deepEqual(styles.find(node => node.localName === "header")!.children.map(text), ["Header"]);
  return {styles, layout, footer: styles.find(node => node.localName === "footer-style")?.children[0]};
}
function check(output: Uint8Array, distance: number, height: number, gap: number, paragraphs: string[]) {
  const {styles, layout, footer} = inspect(output);
  assert.equal(attr(layout, "margin-bottom"), `${distance}pt`);
  assert.ok(footer);
  assert.equal(attr(footer, "dynamic-spacing"), "true");
  for (const [name, expected] of [["min-height", height], ["margin-top", gap]] as const) {
    const value = attr(footer, name);
    assert.ok(value && value.endsWith("pt"), name);
    assert.ok(Math.abs(parseFloat(value) - expected) < 0.03, `${name}: ${value}, expected ${expected}pt`);
  }
  const outputParagraphs = styles.find(node => node.localName === "footer")!.children;
  assert.deepEqual(outputParagraphs.map(text), paragraphs.map(value => value && paragraphs.length > 1 ? `${value}\ntail` : value));
  assert.deepEqual(outputParagraphs.map(paragraph => {
    const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    return attr(style.children.find(node => node.localName === "paragraph-properties")!, "text-align");
  }), paragraphs.map((_, index) => ["left", "center", "right"][index % 3]));
}

// Recorded LibreOffice WASM 2.7.2 footer properties: for 18/36/54pt
// distances, minimum heights are 54/36/18pt and body gaps 51.1344/33.1344/15.1344pt.
// Dynamic spacing consumes the gap as footer content grows; the minimum
// footer region is 1mm even when the footer reaches or exceeds the body margin.
for (const [distance, height, gap] of [
  [undefined, 36, 33.15], [0, 72, 69.15], [18, 54, 51.15], [36, 36, 33.15],
  [54, 18, 15.15], [71, 2.85, 0], [72, 2.85, 0], [90, 2.85, 0]
] as const) for (const paragraphs of [["Footer"], ["First", "", "Last"]]) it(`retains footer distance ${distance ?? "default"} with ${paragraphs.length} paragraphs`, async () => {
  const input = source(distance, paragraphs), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/source.odt")!, distance ?? 36, height, gap, paragraphs);
  assert.deepEqual(input, original);
});

it("does not reserve a footer region without a footer", async () => {
  const files = new Map([["/source.docx", source(18, [], false)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {layout, footer} = inspect(files.get("/source.odt")!);
  assert.equal(attr(layout, "margin-bottom"), "72pt");
  assert.equal(footer, undefined);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel"] as const) it(`retains footer geometry and atomic output through ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), paragraphs = ["First", "", "Last"], input = source(18, paragraphs), saved = encode("previous");
  const controller = new AbortController(), failure = new Error(mode);
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout, stderr}) : runSofficeFileCli(args, {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(failure); return fs.publish!(...args);}} : fs,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, stdout, stderr
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0);
      check(await readFuseFile(fs, "/source.odt"), 18, 54, 51.15, paragraphs);
    } else {
      await assert.rejects(async () => await pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
