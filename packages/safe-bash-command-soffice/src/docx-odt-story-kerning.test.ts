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
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-kerning/${name}.docx`, import.meta.url)));
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-odt-story-kerning/wasm.json", import.meta.url), "utf8")) as {
  text: string; font: string; size: string; color: string;
  cases: {name: string; sha256: string; story: string; kerning: string}[];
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
    return {text: text(span), kerning: attr(properties, "letter-kerning") ?? "false", font: attr(properties, "font-family"), size: attr(properties, "font-size"), color: attr(properties, "color")};
  });
}

// Compact actual Matbee 2.7.2 WASM exports: direct 1/56 and inherited 1 enable
// kerning at 18pt. Empty rPrDefault isolates these from implicit-default behavior.
// All 15 reference ODT rereads matched direct DOCX PDF pages at 144/288 DPI;
// adding only letter-kerning=true repaired the six enabled header/footer cases.
for (const row of recorded.cases) it(`retains recorded ODT kerning: ${row.name}`, async () => {
  const source = input(row.name), saved = source.slice(), files = new Map([["/source.docx", source]]);
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, saved);
  assert.deepEqual(inspect(files.get("/source.odt")!, row.story), [{text: recorded.text, kerning: row.kerning, font: recorded.font, size: recorded.size, color: recorded.color}]);
  if (row.story !== "body") assert.equal(inspect(files.get("/source.odt")!, "body").map(run => run.text).join(""), "Body");
});

function mixedInput() {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (value: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/><w:color w:val="3466A3"/>${properties}</w:rPr>${value}</w:r>`;
  const words = (value: string, properties = "") => run(`<w:t xml:space="preserve">${value}</w:t>`, properties);
  const story = `<w:p>${words("AV", '<w:kern w:val="1"/>')}${words("ATAR", '<w:kern w:val="56"/>')}${words(" reset ", '<w:rStyle w:val="Kern"/><w:kern w:val="0"/>')}${words("omitted")}${words(" inherited ", '<w:rStyle w:val="Kern"/>')}${words("café 🙂 ".repeat(8), '<w:kern w:val="1"/>')}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${words("Body", '<w:kern w:val="0"/>')}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault/></w:docDefaults><w:style w:type="character" w:styleId="Kern"><w:rPr><w:kern w:val="1"/></w:rPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
  });
}

for (const mode of ["async", "file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`preserves story kerning boundaries and bounded atomic output (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = mixedInput(), original = source.slice(), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:letter-kerning="true"')) {
      reached = true;
      if (mode === "storage") throw failure;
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
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const files = new Map([["/source.docx", source], ["/source.odt", saved]]);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "async" ? runSofficeCli(args, files) : mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "async" || mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const output = mode === "async" ? files.get("/source.odt")! : await readFuseFile(backing, "/source.odt");
      for (const kind of ["header", "footer"]) {
        const runs = inspect(output, kind);
        assert.deepEqual(runs.map(({text, kerning}) => ({text, kerning})), [
          {text: "AVATAR", kerning: "true"}, {text: " reset ", kerning: "false"}, {text: "omitted", kerning: "false"},
          {text: " inherited ", kerning: "true"}, {text: "café 🙂 ".repeat(8), kerning: "true"}
        ]);
        for (const run of runs) {assert.equal(run.font, "Arial"); assert.equal(run.size, "18pt"); assert.equal(run.color, "#3466a3");}
      }
      assert.deepEqual(inspect(output, "body"), [{text: "Body", kerning: "false", font: "Arial", size: "18pt", color: "#3466a3"}]);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); if (mode !== "async") assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
