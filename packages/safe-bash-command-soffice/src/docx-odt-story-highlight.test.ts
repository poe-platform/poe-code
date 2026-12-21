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
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-odt-story-highlight/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; region: string; sha256: string; background: string | null; text: string; font: string; size: string; color: string; directPixels: unknown; referencePixels: unknown; beforePixels: unknown; propertyOnlyRepairExact?: boolean}[];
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
    return {text: text(span), background: attr(properties, "background-color")?.toLowerCase() ?? null, properties};
  });
}
async function convert(source: Uint8Array) {
  const saved = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(source, saved);
  return files.get("/source.odt")!;
}

// Recorded actual WASM exports/reopens: only direct header/footer yellow failed.
// Inherited-on is deliberately unhighlighted; this is not an inheritance repair.
for (const row of recorded.cases) it(`retains recorded WASM ODT story highlighting: ${row.name}`, async () => {
  const source = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-highlight/${row.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  assert.deepEqual(row.referencePixels, row.directPixels);
  if (row.propertyOnlyRepairExact) assert.notDeepEqual(row.beforePixels, row.referencePixels);
  else assert.deepEqual(row.beforePixels, row.referencePixels);
  const output = await convert(source), runs = inspect(output, row.region);
  assert.deepEqual(runs.map(({text, background}) => ({text, background})), [{text: row.text, background: row.background}]);
  for (const {properties} of runs) {
    assert.equal(attr(properties, "font-family"), row.font);
    assert.equal(attr(properties, "font-size"), row.size);
    assert.equal(attr(properties, "color")?.toLowerCase(), row.color);
  }
  if (row.region !== "body") assert.deepEqual(inspect(output, "body").map(({text, background}) => ({text, background})), [{text: "Body", background: null}]);
});

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(paragraph: (region: string) => string) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${paragraph("header")}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph("footer")}</w:ftr>`)
  });
}

for (const mode of ["file", "command", "storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps highlighted story ODT export bounded, atomic and clean (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = document(region => `<w:p>${run(region + "Mixed Case", '<w:highlight w:val="yellow"/>')}${run("After")}</w:p>`);
  const original = source.slice(), saved = encode("previous ODT"), scratch = new Set<unknown>();
  const expected = await convert(source);
  let opened = 0, reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:background-color=')) {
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

it("keeps palette colors scoped to mixed story spans and preserves run and paragraph geometry", async () => {
  const palette = [
    ["yellow", "ffff00"], ["black", "000000"], ["blue", "0000ff"], ["cyan", "00ffff"],
    ["green", "00ff00"], ["magenta", "ff00ff"], ["red", "ff0000"], ["white", "ffffff"],
    ["darkBlue", "000080"], ["darkCyan", "008080"], ["darkGreen", "008000"], ["darkMagenta", "800080"],
    ["darkRed", "800000"], ["darkYellow", "808000"], ["darkGray", "808080"], ["lightGray", "c0c0c0"]
  ] as const;
  const effects = '<w:rFonts w:ascii="Arial"/><w:sz w:val="36"/><w:color w:val="3466A3"/><w:b/><w:i/><w:caps/><w:smallCaps/><w:spacing w:val="-17"/><w:w w:val="130"/><w:kern w:val="24"/>';
  const paragraph = (highlighted: boolean) => document(() => `<w:p><w:pPr><w:jc w:val="right"/><w:ind w:left="240" w:right="120" w:hanging="80"/><w:spacing w:before="100" w:after="160" w:line="400" w:lineRule="exact"/></w:pPr>${run("Before", effects)}${palette.map(([name]) => run(name, effects + (highlighted ? `<w:highlight w:val="${name}"/>` : ""))).join("")}${run("Reset", effects + '<w:highlight w:val="none"/>')}${run("After", effects)}</w:p>`);
  const output = await convert(paragraph(true)), plain = await convert(paragraph(false));
  for (const region of ["header", "footer"]) {
    const runs = inspect(output, region), control = inspect(plain, region);
    assert.deepEqual(runs.map(({text, background}) => [text, background]), [["Before", null], ...palette.map(([name, color]) => [name, "#" + color]), ["ResetAfter", null]]);
    assert.equal(runs.map(run => run.text).join(""), control[0]!.text);
    for (const {properties} of runs) {
      assert.deepEqual(properties.attributes.filter(attribute => attribute.localName !== "background-color"), control[0]!.properties.attributes);
      for (const [name, value] of Object.entries({"font-family": "Arial", "font-size": "18pt", "font-weight": "bold", "font-style": "italic", "text-transform": "uppercase", "color": "#3466a3", "letter-spacing": "-0.85pt", "text-scale": "130%", "letter-kerning": "true"})) assert.equal(attr(properties, name), value, name);
    }
  }
  const paragraphProperties = (bytes: Uint8Array) => [...elements(parseXml(decode(readZipArchiveEntries(bytes).get("styles.xml"))))].filter(node => node.localName === "paragraph-properties");
  assert.deepEqual(paragraphProperties(output), paragraphProperties(plain));
});

it("coalesces equivalent highlighted story runs while retaining literal editable letters", async () => {
  const properties = '<w:smallCaps/><w:highlight w:val="yellow"/><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/>';
  const whole = await convert(document(region => `<w:p>${run(region + "Mixed Case", properties)}</w:p>`));
  const split = await convert(document(region => `<w:p>${run(region + "Mixed", properties)}${run(" Case", properties)}</w:p>`));
  assert.deepEqual(split, whole);
  for (const region of ["header", "footer"]) assert.equal(attr(inspect(split, region)[0]!.properties, "font-variant"), "small-caps");
  for (const region of ["header", "footer"]) assert.deepEqual(inspect(split, region).map(({text, background}) => ({text, background})), [{text: region + "Mixed Case", background: "#ffff00"}]);
});

it("streams Unicode highlighted stories across bounded storage chunks without painting neighbors", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    reads++; assert.ok(size <= 65536); return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    writes++; assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  const literal = "MiXeD café🙂".repeat(400);
  const output = await convert(document(region => `<w:p>${run(region + literal, '<w:highlight w:val="yellow"/><w:sz w:val="2"/>')}${run("After", '<w:sz w:val="2"/>')}</w:p>`));
  for (const region of ["header", "footer"]) assert.deepEqual(inspect(output, region).map(({text, background}) => ({text, background})), [{text: region + literal, background: "#ffff00"}, {text: "After", background: null}]);
  assert.ok(reads > 1 && writes > 1);
});

for (const region of ["header", "footer"]) it(`removing only the ${region} highlight restores the recorded off document`, async () => {
  const fixture = (mode: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-highlight/${region}-${mode}.docx`, import.meta.url)));
  const output = await convert(fixture("on")), off = await convert(fixture("off"));
  const parts = readZipArchiveEntries(output), control = readZipArchiveEntries(off);
  const runs = inspect(output, region);
  assert.deepEqual(runs.map(({text, background}) => ({text, background})), [{text: "Mixed Case", background: "#ffff00"}]);
  const background = runs[0]!.properties.attributes.find(attribute => attribute.localName === "background-color")!;
  for (const name of ["styles.xml", "content.xml"]) {
    const xml = decode(parts.get(name));
    parts.set(name, encode(xml.replace(` ${background.name}="${background.value}"`, "")));
  }
  // Byte equality of every XML part proves text, fonts, paragraph geometry,
  // page layout, body content and style references survive property removal.
  assert.deepEqual(parts, control);
  const edited = createStoredZipArchive(Object.fromEntries(parts));
  assert.deepEqual(inspect(edited, region).map(({text, background}) => ({text, background})), [{text: "Mixed Case", background: null}]);
});
