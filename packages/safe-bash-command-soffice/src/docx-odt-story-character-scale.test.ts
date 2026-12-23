import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "line-break") return "\n";
  if (node.localName === "tab") return "\t";
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-odt-story-character-scale/wasm.json", import.meta.url), "utf8")) as {
  text: string; font: string; size: string; color: string;
  cases: {name: string; sha256: string; story: string; scale: string}[];
};
function inspect(output: Uint8Array, kind: string) {
  const parts = readZipArchiveEntries(output);
  const nodes = ["styles.xml", "content.xml"].flatMap(name => [...elements(parseXml(decode(parts.get(name)), {retainContent: true}))]);
  const styles = nodes.filter(node => node.localName === "style");
  const story = nodes.find(node => node.localName === kind)!;
  assert.ok(story, kind);
  return [...elements(story)].filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = styles.find(node => attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    return {text: text(span), scale: attr(properties, "text-scale"), spacing: attr(properties, "letter-spacing") ?? "normal", kerning: attr(properties, "letter-kerning") ?? "false", font: attr(properties, "font-family"), size: attr(properties, "font-size"), color: attr(properties, "color")};
  });
}

// Actual Matbee 2.7.2 WASM ODT exports retain 70%, 100% and 130% at 18pt.
// All nine reference ODT rereads matched direct DOCX PDF pages at 144/288 DPI;
// the four non-normal story exports lost scale, while BODY and 100% controls matched.
// LibreOffice xmloff/source/text/txtprmap.cxx maps CharScaleWidth to style:text-scale.
for (const row of recorded.cases) it(`retains recorded ODT story scale: ${row.name}`, async () => {
  const source = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-character-scale/${row.name}.docx`, import.meta.url)));
  const saved = source.slice(), files = new Map([["/source.docx", source]]);
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, saved);
  assert.deepEqual(inspect(files.get("/source.odt")!, row.story).map(run => ({...run, scale: run.scale ?? "100%"})), [{text: recorded.text, scale: row.scale, spacing: "normal", kerning: "false", font: recorded.font, size: recorded.size, color: recorded.color}]);
  if (row.story !== "body") assert.equal(inspect(files.get("/source.odt")!, "body").map(run => run.text).join(""), "Body");
});

function mixedInput() {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const words = (value: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/><w:color w:val="3466A3"/>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const story = `<w:p><w:pPr><w:pStyle w:val="Expanded"/></w:pPr>${words("Inherited")}${words(" equivalent", '<w:rStyle w:val="Child"/>')}${words(" direct", '<w:w w:val="130"/>')}${words("Narrow", '<w:rStyle w:val="Child"/><w:w w:val="70"/>')}${words("Reset", '<w:rStyle w:val="Child"/><w:w w:val="100"/>')}${words(" inherited normal", '<w:rStyle w:val="Normal"/>')}${words("Tracked", '<w:w w:val="70"/><w:spacing w:val="40"/>')}${words("Tight", '<w:w w:val="70"/><w:spacing w:val="-20"/>')}${words("Kerned", '<w:kern w:val="1"/>')}${words(" unkerned", '<w:kern w:val="0"/>')}</w:p><w:p>${words("Narrow inherited", '<w:rStyle w:val="NarrowChild"/>')}${words(" reset", '<w:rStyle w:val="NarrowChild"/><w:w w:val="100"/>')}${words("Omitted")}${words(" normal", '<w:w w:val="100"/>')}</w:p><w:p>${words("Before", '<w:w w:val="130"/>')}<w:bookmarkStart w:id="0" w:name="Target"/><w:hyperlink r:id="link">${words("Target", '<w:w w:val="130"/>')}</w:hyperlink><w:bookmarkEnd w:id="0"/>${words("After", '<w:w w:val="130"/>')}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${words("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault/></w:docDefaults><w:style w:type="paragraph" w:styleId="Expanded"><w:rPr><w:w w:val="130"/></w:rPr></w:style><w:style w:type="character" w:styleId="Parent"><w:rPr><w:w w:val="130"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style><w:style w:type="character" w:styleId="Narrow"><w:rPr><w:w w:val="70"/></w:rPr></w:style><w:style w:type="character" w:styleId="NarrowChild"><w:basedOn w:val="Narrow"/></w:style><w:style w:type="character" w:styleId="Normal"><w:basedOn w:val="Parent"/><w:rPr><w:w w:val="100"/></w:rPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/_rels/header.xml.rels": encode('<Relationships><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.test/target" TargetMode="External"/></Relationships>'),
    "word/_rels/footer.xml.rels": encode('<Relationships><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.test/target" TargetMode="External"/></Relationships>'),
    "word/header.xml": encode(`<w:hdr ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${story}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${story}</w:ftr>`)
  });
}

it("preserves story scale transitions, inherited values, resets and equivalent runs", async () => {
  const source = mixedInput(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const kind of ["header", "footer"]) {
    const runs = inspect(files.get("/source.odt")!, kind);
    assert.deepEqual(runs.map(({text, scale, spacing, kerning}) => ({text, scale, spacing, kerning})), [
      {text: "Inherited", scale: "130%", spacing: "normal", kerning: "false"},
      {text: " equivalent", scale: "130%", spacing: "normal", kerning: "false"},
      {text: " direct", scale: "130%", spacing: "normal", kerning: "false"},
      {text: "Narrow", scale: "70%", spacing: "normal", kerning: "false"},
      {text: "Reset", scale: "100%", spacing: "normal", kerning: "false"},
      {text: " inherited normal", scale: "100%", spacing: "normal", kerning: "false"},
      {text: "Tracked", scale: "70%", spacing: "2pt", kerning: "false"},
      {text: "Tight", scale: "70%", spacing: "-1pt", kerning: "false"},
      {text: "Kerned", scale: "130%", spacing: "normal", kerning: "true"},
      {text: " unkerned", scale: "130%", spacing: "normal", kerning: "false"},
      {text: "Narrow inherited", scale: "70%", spacing: "normal", kerning: "false"},
      {text: " reset", scale: "100%", spacing: "normal", kerning: "false"},
      {text: "Omitted normal", scale: "100%", spacing: "normal", kerning: "false"},
      ...["Before", "Target", "After"].map(text => ({text, scale: "130%", spacing: "normal", kerning: "false"}))
    ]);
    for (const run of runs) {assert.equal(run.font, "Arial"); assert.equal(run.size, "18pt"); assert.equal(run.color, "#3466a3");}
    const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("styles.xml")), {retainContent: true}))];
    const paragraph = nodes.find(node => node.localName === kind)!.children.filter(node => node.localName === "p").at(-1)!;
    assert.deepEqual(paragraph.children.map(node => node.localName), ["span", "bookmark-start", "a", "bookmark-end", "span"]);
    assert.equal(attr(paragraph.children[1]!, "name"), "Target");
    assert.equal(attr(paragraph.children[2]!, "href"), "https://example.test/target");
    assert.equal(text(paragraph.children[2]!), "Target");
    assert.equal(attr(paragraph.children[3]!, "name"), "Target");
  }
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps story scale bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = mixedInput(), original = source.slice(), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:text-scale="70%"')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", source); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const output = await readFuseFile(backing, "/source.odt");
      for (const kind of ["header", "footer"]) assert.equal(inspect(output, kind).find(run => run.text === "Narrow")?.scale, "70%");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
