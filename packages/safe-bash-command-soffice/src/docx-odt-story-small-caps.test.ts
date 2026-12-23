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
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-odt-story-small-caps/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; fixture: string; region: string; sha256: string; fontVariant: string; text: string; font: string; size: string; color: string; directPixels: unknown; referencePixels: unknown; beforePixels: unknown; propertyOnlyRepairExact?: boolean}[];
};
function inspect(output: Uint8Array, kind: string) {
  const parts = readZipArchiveEntries(output);
  const nodes = ["styles.xml", "content.xml"].flatMap(name => [...elements(parseXml(decode(parts.get(name)), {retainContent: true}))]);
  const styles = nodes.filter(node => node.localName === "style");
  const story = nodes.find(node => node.localName === kind);
  assert.ok(story, kind);
  return [...elements(story)].filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = styles.find(node => attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    let variant = attr(properties, "font-variant");
    const wrapper = [...elements(story)].find(node => node.children.includes(span))!;
    let named = styles.find(node => attr(node, "name") === attr(wrapper, "style-name"));
    while (named && variant === undefined) {
      const inherited = named.children.find(node => node.localName === "text-properties");
      variant = inherited && attr(inherited, "font-variant");
      named = styles.find(node => attr(node, "name") === attr(named!, "parent-style-name"));
    }
    return {text: text(span), variant: variant ?? "normal", properties};
  });
}
async function convert(source: Uint8Array) {
  const saved = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, saved);
  return files.get("/source.odt")!;
}

// These expectations come from actual WASM exports/reopens, without a live oracle.
// Only enabling small caps in the four story outputs repaired their full-page renders.
for (const row of recorded.cases) it(`retains recorded WASM ODT small caps: ${row.name}`, async () => {
  const source = new Uint8Array(readFileSync(new URL(`./fixtures/${row.fixture}`, import.meta.url)));
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  assert.deepEqual(row.referencePixels, row.directPixels);
  if (row.propertyOnlyRepairExact) assert.notDeepEqual(row.beforePixels, row.referencePixels);
  else assert.deepEqual(row.beforePixels, row.referencePixels);
  const output = await convert(source), runs = inspect(output, row.region);
  assert.deepEqual(runs.map(({text, variant}) => ({text, variant})), [{text: row.text, variant: row.fontVariant}]);
  for (const {properties} of runs) {
    assert.equal(attr(properties, "font-family"), row.font);
    assert.equal(attr(properties, "font-size"), row.size);
    assert.equal(attr(properties, "color"), row.color);
  }
  if (row.region !== "body") assert.equal(inspect(output, "body").map(run => run.text).join(""), "Body");
});

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(paragraph: (region: string) => string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${paragraph("header")}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph("footer")}</w:ftr>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}

for (const inheritance of ["none", "defaults", "paragraph"] as const)
it(`scopes story small caps and editable letters across mixed/reset neighbors (${inheritance})`, async () => {
  const cases = [
    ["Before", "", inheritance !== "none"],
    ["Inherited", '<w:rStyle w:val="Child"/>', inheritance === "none"],
    ["DirectOff", '<w:rStyle w:val="Child"/><w:smallCaps w:val="0"/>', false],
    ["InheritedOff", '<w:rStyle w:val="OffChild"/>', false],
    ["Enabled", '<w:smallCaps/>', true],
    ["Same", '<w:smallCaps w:val="true"/>', true],
    ["Off", '<w:smallCaps w:val="false"/>', false],
    ["After", "", inheritance !== "none"],
    ["Uppercase", "<w:caps/>", false]
  ] as const;
  const styles = `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/>${inheritance === "defaults" ? '<w:smallCaps/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>` +
    '<w:style w:type="paragraph" w:styleId="Paragraph"><w:rPr><w:smallCaps/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ParagraphChild"><w:basedOn w:val="Paragraph"/></w:style>' +
    '<w:style w:type="character" w:styleId="Caps"><w:rPr><w:smallCaps/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Caps"/></w:style>' +
    '<w:style w:type="character" w:styleId="Off"><w:basedOn w:val="Caps"/><w:rPr><w:smallCaps w:val="off"/></w:rPr></w:style><w:style w:type="character" w:styleId="OffChild"><w:basedOn w:val="Off"/></w:style>';
  const effects = '<w:b/><w:i/><w:u w:val="single"/><w:strike/><w:color w:val="3466A3"/><w:spacing w:val="-17"/><w:w w:val="130"/><w:kern w:val="24"/>';
  const output = await convert(document(region => `<w:p>${inheritance === "paragraph" ? '<w:pPr><w:pStyle w:val="ParagraphChild"/></w:pPr>' : ""}${cases.map(([text, properties]) => run(region + text, properties + effects)).join("")}</w:p>`, styles));
  for (const region of ["header", "footer"]) {
    const runs = inspect(output, region);
    assert.equal(runs.map(run => run.text).join(""), cases.map(([text]) => region + text).join(""));
    for (const [text, , caps] of cases) assert.equal(runs.find(run => run.text.includes(region + text))?.variant, caps ? "small-caps" : "normal", text);
    assert.ok(runs.some(run => run.text.includes(region + "Enabled" + region + "Same")), "equivalent adjacent properties share a span");
    for (const {text, properties} of runs) {
      assert.equal(attr(properties, "text-transform") ?? "none", text.includes("Uppercase") ? "uppercase" : "none");
      for (const [name, value] of Object.entries({"font-weight": "bold", "font-style": "italic", "text-underline-style": "solid", "text-line-through-style": "solid", "color": "#3466a3", "letter-spacing": "-0.85pt", "text-scale": "130%", "letter-kerning": "true"})) assert.equal(attr(properties, name), value, name);
    }
  }
});

it("coalesces equivalent split small-capped story runs without changing original letters", async () => {
  const styles = '<w:style w:type="character" w:styleId="Caps"><w:rPr><w:smallCaps/><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/></w:rPr></w:style>';
  const inherited = '<w:rStyle w:val="Caps"/>';
  const whole = await convert(document(region => `<w:p>${run(region + "Mixed Case", inherited)}</w:p>`, styles));
  const split = await convert(document(region => `<w:p>${run(region + "Mixed", inherited)}${run(" Case", inherited + '<w:smallCaps w:val="1"/>')}</w:p>`, styles));
  assert.deepEqual(split, whole);
  for (const region of ["header", "footer"]) assert.deepEqual(inspect(split, region).map(({text, variant}) => ({text, variant})), [{text: region + "Mixed Case", variant: "small-caps"}]);
});

it("keeps Unicode small-capped story letters intact across bounded storage chunks", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    reads++; assert.ok(size <= 65536); return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    writes++; assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  const text = "MiXeD café🙂".repeat(400);
  const output = await convert(document(region => `<w:p>${run(region + text, '<w:smallCaps/><w:sz w:val="2"/>')}${run("After", '<w:sz w:val="2"/>')}</w:p>`));
  for (const region of ["header", "footer"]) assert.deepEqual(inspect(output, region).map(({text, variant}) => ({text, variant})), [{text: region + text, variant: "small-caps"}, {text: "After", variant: "normal"}]);
  assert.ok(reads > 1 && writes > 1);
});

for (const mode of ["file", "command", "storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps small-capped story ODT export bounded, atomic and clean (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = document(region => `<w:p>${run(region + "Mixed Case", '<w:smallCaps/>')}${run("After")}</w:p>`);
  const original = source.slice(), saved = encode("previous ODT"), scratch = new Set<unknown>();
  const expected = await convert(source);
  let opened = 0, reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:font-variant="small-caps"')) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", source); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "--outdir", "/", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: expected.length - 1} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), expected, "command/file outputs must be byte-identical");
    } else {
      if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

it("keeps story letters editable when the exported small-caps property is reset", async () => {
  const output = await convert(document(region => `<w:p>${run(region + "Mixed Case", "<w:smallCaps/>")}${run("After")}</w:p>`));
  for (const region of ["header", "footer"]) assert.deepEqual(inspect(output, region).map(({text, variant}) => ({text, variant})), [
    {text: region + "Mixed Case", variant: "small-caps"}, {text: "After", variant: "normal"}
  ]);
  const parts = readZipArchiveEntries(output);
  for (const name of ["styles.xml", "content.xml"]) parts.set(name, encode(decode(parts.get(name)).replaceAll('fo:font-variant="small-caps"', 'fo:font-variant="normal"')));
  const editedOdt = createStoredZipArchive(Object.fromEntries(parts));
  for (const region of ["header", "footer"]) assert.deepEqual(inspect(editedOdt, region).map(({text, variant}) => ({text, variant})), [
    {text: region + "Mixed Case", variant: "normal"}, {text: "After", variant: "normal"}
  ]);
  const files = new Map([["/edited.odt", editedOdt]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/edited.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const edited = readZipArchiveEntries(files.get("/edited.docx")!);
  for (const region of ["header", "footer"]) {
    const part = [...edited].find(([name]) => name.startsWith(`word/${region}`) && name.endsWith(".xml"))!;
    const root = parseXml(decode(part[1]), {retainContent: true});
    assert.equal(text(root), region + "Mixed CaseAfter");
    assert.equal([...elements(root)].some(node => node.localName === "smallCaps" && attr(node, "val") !== "0"), false);
  }
});
