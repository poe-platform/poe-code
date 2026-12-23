import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const tab = (position: number, alignment: string, leader?: string) => `<w:tab w:pos="${position}" w:val="${alignment}"${leader ? ` w:leader="${leader}"` : ""}/>`;
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t>${value.split("\t").join("</w:t><w:tab/><w:t>")}</w:t></w:r>`;
const paragraph = (runs: string, stops = "", style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}<w:jc w:val="right"/><w:spacing w:before="120" w:after="240" w:line="360" w:lineRule="auto"/><w:tabs>${stops}</w:tabs></w:pPr>${runs}</w:p>`;
function source(story: string, styles = "", interval?: number) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`),
    ...(interval === undefined ? {} : {"word/settings.xml": encode(`<w:settings ${ns}><w:defaultTabStop w:val="${interval}"/></w:settings>`)})
  });
}
function inspect(output: Uint8Array, interval = 35.45) {
  const parts = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Body"]);
  const defaults = styles.find(node => node.localName === "default-style" && attr(node, "family") === "paragraph")!;
  const defaultProperties = defaults.children.find(node => node.localName === "paragraph-properties");
  assert.ok(defaultProperties, "Preserve the document default tab interval");
  assert.equal(attr(defaultProperties, "tab-stop-distance"), `${interval}pt`);
  return ["header", "footer"].map(kind => styles.find(node => node.localName === kind)!.children.map(p => {
    const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(p, "style-name"))!;
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    assert.equal(attr(properties, "text-align"), "right");
    assert.equal(attr(properties, "margin-top"), "6pt");
    assert.equal(attr(properties, "margin-bottom"), "12pt");
    assert.equal(attr(properties, "line-height"), "150%");
    const tabs = properties.children.find(node => node.localName === "tab-stops");
    assert.ok(tabs, "Reset reader-provided header/footer stops when source stops are absent");
    const stops = tabs.children;
    return {text: text(p), stops: stops.map(stop => [attr(stop, "position"), attr(stop, "type") ?? "left", attr(stop, "char"), attr(stop, "leader-style"), attr(stop, "leader-text")]),
      fields: [...elements(p)].filter(node => node.localName === "page-number" || node.localName === "page-count").map(node => node.localName)};
  }));
}

// Recorded LibreOffice WASM 2.7.2 ODT: a 2880-twip stop is 2in;
// left omits type, center/right retain type, decimal uses type="char" char=".".
for (const alignment of ["left", "center", "right", "decimal"]) for (const split of [false, true]) it(`retains ${alignment} story tabs with ${split ? "split" : "single"} runs`, async () => {
  const runs = split ? run("A\t12", "<w:b/>") + run(".34", "<w:i/>") : run("A\t12.34");
  const input = source(paragraph(runs, tab(2880, alignment)) + paragraph(run("A    12.34")) + paragraph(run("A\t12.34")));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const story of inspect(files.get("/source.odt")!)) assert.deepEqual(story, [
    {text: "A\t12.34", stops: [["144pt", alignment === "decimal" ? "char" : alignment, alignment === "decimal" ? "." : undefined, undefined, undefined]], fields: []},
    {text: "A    12.34", stops: [], fields: []}, {text: "A\t12.34", stops: [], fields: []}
  ]);
  assert.deepEqual(input, original);
});

it("merges inherited and direct stops, clears individual stops, and preserves page fields", async () => {
  const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(1440, "left")}${tab(2880, "decimal")}${tab(4320, "right")}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
  const fields = run("A\t") + '<w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple>' + run("\t") + '<w:fldSimple w:instr="NUMPAGES"><w:r><w:t>1</w:t></w:r></w:fldSimple>';
  const input = source(paragraph(fields, "", "Child") + paragraph(run("B\t12.34\tC"), tab(1440, "clear") + tab(2880, "center") + tab(3600, "left"), "Child") + paragraph(run("D\tE")), styles);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const story of inspect(files.get("/source.odt")!)) assert.deepEqual(story, [
    {text: "A\t1\t1", stops: [["72pt", "left", undefined, undefined, undefined], ["144pt", "char", ".", undefined, undefined], ["216pt", "right", undefined, undefined, undefined]], fields: ["page-number", "page-count"]},
    {text: "B\t12.34\tC", stops: [["144pt", "center", undefined, undefined, undefined], ["180pt", "left", undefined, undefined, undefined], ["216pt", "right", undefined, undefined, undefined]], fields: []},
    {text: "D\tE", stops: [], fields: []}
  ]);
});

// Recorded LibreOffice WASM 2.7.2 exports use dotted/"." and solid/"-".
it("retains direct and inherited story tab leaders without leaking into unfilled stops or paragraphs", async () => {
  const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(2880, "right", "dot")}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
  const leaders = [["dot", "dotted", "."], ["hyphen", "solid", "-"], ["underscore", "solid", "_"], ["middleDot", "solid", "·"]] as const;
  const runs = run("A\t12.34\tB", '<w:rFonts w:ascii="Arial"/><w:sz w:val="22"/>');
  const input = source(leaders.map(([leader]) => paragraph(runs, tab(2880, "right", leader) + tab(4320, "left"))).join("") +
    paragraph(run("A\t12.34"), "", "Child") +
    paragraph(run("A\t12.34"), tab(2880, "right", "none"), "Child") +
    paragraph(run("A\t12.34"), tab(2880, "right"), "Child") +
    paragraph(run("A\t12.34")), styles);
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const story of inspect(files.get("/source.odt")!)) assert.deepEqual(story, [
    ...leaders.map(([, style, character]) => ({text: "A\t12.34\tB", stops: [["144pt", "right", undefined, style, character], ["216pt", "left", undefined, undefined, undefined]], fields: []})),
    {text: "A\t12.34", stops: [["144pt", "right", undefined, "dotted", "."]], fields: []},
    {text: "A\t12.34", stops: [["144pt", "right", undefined, undefined, undefined]], fields: []},
    {text: "A\t12.34", stops: [["144pt", "right", undefined, undefined, undefined]], fields: []},
    {text: "A\t12.34", stops: [], fields: []}
  ]);
  assert.deepEqual(input, original);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "too many stops"] as const) it(`retains story tabs with bounded IO and atomic output (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source(paragraph(run("A\t12.34"), mode === "too many stops" ? Array.from({length: 65}, (_, index) => tab(2880 + index, "decimal")).join("") : tab(2880, "decimal", "dot")) + paragraph(run("B\t\tC")));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<style:tab-stop ")) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel") controller.abort(failure);
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      for (const story of inspect(await readFuseFile(backing, "/source.odt"))) assert.deepEqual(story, [{text: "A\t12.34", stops: [["144pt", "char", ".", "dotted", "."]], fields: []}, {text: "B\t\tC", stops: [], fields: []}]);
    } else {
      if (mode === "too many stops" || mode === "storage") {
        assert.equal((await pending).exitCode, 1);
        assert.ok(diagnostic.includes(mode === "storage" ? "conversion failed: storage" : "more than 64 stops"), diagnostic);
      } else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

for (const interval of [undefined, 360, 720, 1440]) it(`preserves the document default tab interval ${interval ?? "implicit"} and story resets`, async () => {
  const base = '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>' + tab(2880, "right") + '</w:tabs></w:pPr></w:style>';
  const absent = '<w:p><w:pPr><w:jc w:val="right"/><w:spacing w:before="120" w:after="240" w:line="360"/></w:pPr>' + run("A\t\t12.34") + '</w:p>';
  const input = source(absent + paragraph(run("B\tC"), tab(2880, "clear"), "Base") + paragraph(run("D\tE"), "", "Base"), base, interval);
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const story of inspect(files.get("/source.odt")!, (interval ?? 709) / 20)) assert.deepEqual(story, [
    {text: "A\t\t12.34", stops: [], fields: []},
    {text: "B\tC", stops: [], fields: []},
    {text: "D\tE", stops: [["144pt", "right", undefined, undefined, undefined]], fields: []}
  ]);
  assert.deepEqual(input, original);
});

// Recorded WASM default intervals: 360/720/1440 twips = 18/36/72pt.
// Without a settings part, the qualified Writer profile retains 709 twips.
for (const interval of [undefined, 360, 720, 1440]) it(`keeps the default tab grid in ordinary body paragraphs (${interval ?? "implicit"})`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${run("A\tB\tC")}</w:p><w:sectPr><w:pgMar w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`),
    ...(interval === undefined ? {} : {"word/settings.xml": encode(`<w:settings ${ns}><w:defaultTabStop w:val="${interval}"/></w:settings>`)})
  });
  const files = new Map([["/body.docx", input]]);
  const exported = await runSofficeCli(["--convert-to", "odt", "/body.docx"], files);
  assert.equal(exported.exitCode, 0, exported.stderr);
  const parts = readZipArchiveEntries(files.get("/body.odt")!);
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const defaults = styles.find(node => node.localName === "default-style" && attr(node, "family") === "paragraph")!;
  const properties = defaults.children.find(node => node.localName === "paragraph-properties");
  assert.ok(properties);
  assert.equal(attr(properties, "tab-stop-distance"), `${(interval ?? 709) / 20}pt`);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["A\tB\tC"]);
  assert.deepEqual(files.get("/body.docx"), input);
});
