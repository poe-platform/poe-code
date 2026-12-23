import assert from "node:assert/strict";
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
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-named-complex-font/${name}.docx`, import.meta.url)));
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const common = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))].filter(node => node.localName === "style");
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...common, ...nodes.filter(node => node.localName === "style")];
  const body = nodes.find(node => node.localName === "body")!;
  const effect = common.find(node => attr(node, "display-name") === "Effect")!;
  const child = common.find(node => attr(node, "display-name") === "Child");
  const binding = [...elements(body)].find(node => node.localName === "span" && attr(node, "style-name") === attr(child ?? effect, "name"))!;
  const inner = binding.children.find(node => node.localName === "span")!;
  const automatic = styles.find(node => attr(node, "name") === attr(inner, "style-name"))!;
  return {common, styles, body, effect, child, binding, automatic};
}

// Recorded LibreOfficeDev 24.8.8.0.0 Emscripten exports keep the complex
// family on Effect. Editing only that family changes inherited/Child text;
// explicit Times New Roman and DejaVu Sans overrides stay independent.
for (const mode of ["inherited", "child", "direct-same", "direct-off"]) it(`keeps named BODY complex font editable: ${mode}`, async () => {
  const source = input(mode), saved = source.slice();
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, saved);
  const {common, styles, body, effect, child, binding, automatic} = inspect(files.get("/source.odt")!);
  const property = effect.children.find(node => node.localName === "text-properties");
  assert.ok(property, "Effect must own its authored complex font family");
  assert.deepEqual(property.attributes.map(a => [a.name, a.value]), [
    ["style:font-family-complex", "Times New Roman"]
  ]);
  const direct = mode === "direct-same" ? "Times New Roman" : mode === "direct-off" ? "DejaVu Sans" : undefined;
  if (mode === "child") {
    assert.ok(child);
    assert.equal(attr(child, "parent-style-name"), attr(effect, "name"));
    assert.equal(child.children.length, 0);
  }
  assert.equal(text(body), "ABC אבג 123 Normal");
  assert.equal(text(binding), "ABC אבג 123");
  const run = automatic.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(run, "font-family-complex"), direct, "direct-same remains an explicit override");
  assert.equal(attr(run, "font-family-asian"), "Arial");
  assert.equal(attr(run, "font-size-complex"), "12pt");
  assert.equal(attr(run, "font-weight-complex"), "normal");
  assert.equal(attr(run, "font-style-complex"), "normal");
  assert.equal(attr(run, "font-family"), "Arial");
  assert.equal(attr(run, "font-size"), "18pt");
  function effective(style: XmlElement | undefined): string | undefined {
    if (!style) return undefined;
    const own = style.children.find(node => node.localName === "text-properties");
    return (own && attr(own, "font-family-complex")) ?? effective(common.find(node => attr(node, "name") === attr(style, "parent-style-name")));
  }
  const resolved = () => effective(automatic) ?? effective(common.find(style => attr(style, "name") === attr(binding, "style-name")));
  assert.equal(resolved(), direct ?? "Times New Roman");
  const normal = [...elements(body)].find(node => node.localName === "span" && text(node) === " Normal")!;
  const normalStyle = styles.find(node => attr(node, "name") === attr(normal, "style-name"))!;
  assert.equal(effective(normalStyle), "Arial");
  common[common.indexOf(effect)] = {...effect, children: [{...property,
    attributes: property.attributes.map(a => ({...a, value: "DejaVu Sans"}))
  }]};
  assert.equal(resolved(), direct ?? "DejaVu Sans", "inherited/Child text must respond to the common-style edit");
  assert.equal(effective(normalStyle), "Arial", "the Normal run stays independent");
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps named complex-font style output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = input("child"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:font-family-complex="Times New Roman"')) {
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
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const output = await readFuseFile(backing, "/source.odt");
      const files = new Map([["/source.docx", source]]);
      assert.equal((await runSofficeCli(args, files)).exitCode, 0);
      assert.deepEqual(output, files.get("/source.odt"), "file and command outputs must be byte-identical");
      const {effect, automatic, body} = inspect(output);
      assert.equal(attr(effect.children[0]!, "font-family-complex"), "Times New Roman");
      assert.equal(attr(automatic.children[0]!, "font-family-complex"), undefined);
      assert.equal(text(body), "ABC אבג 123 Normal");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

for (const [name, parent, child, direct, family, automatic] of [
  ["parent theme over explicit", 'w:cs="Times New Roman" w:cstheme="minorBidi"', "", "", "DejaVu Sans", true],
  ["child theme over parent", 'w:cs="Times New Roman"', 'w:cstheme="minorBidi"', "", "DejaVu Sans", true],
  ["same direct theme", 'w:cs="Times New Roman"', "", 'w:cstheme="majorBidi"', "Times New Roman", true],
  ["opposite direct theme", 'w:cs="Times New Roman"', "", 'w:cs="Times New Roman" w:cstheme="minorBidi"', "DejaVu Sans", true],
  ["explicit child over theme", 'w:cstheme="minorBidi"', 'w:cs="Times New Roman"', "", "Times New Roman", false],
  ["escaped authored family", 'w:cs="A&amp;B &quot;Complex&quot;"', "", "", 'A&B "Complex"', false]
] as const) it(`preserves named complex-script font priorities: ${name}`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:r><w:rPr><w:rStyle w:val="Child"/><w:rFonts w:ascii="Arial" w:eastAsia="Arial" ${direct}/></w:rPr><w:t>ABC אבג</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:bidi="he-IL"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Effect"><w:rPr><w:rFonts ${parent}/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Effect"/>${child ? `<w:rPr><w:rFonts ${child}/></w:rPr>` : ""}</w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
    "word/theme/theme1.xml": encode('<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme><a:majorFont><a:cs typeface="Times New Roman"/></a:majorFont><a:minorFont><a:cs typeface="DejaVu Sans"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>')
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const common = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const span = content.find(node => node.localName === "span" && !node.children.some(child => child.localName === "span"))!;
  const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
  const properties = style.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(properties, "font-family-complex"), automatic ? family : undefined);
  assert.equal(attr(properties, "font-family"), "Arial");
  assert.equal(attr(properties, "font-family-asian"), "Arial");
  assert.equal(text(span), "ABC אבג");
  if (!automatic) {
    const owner = common.find(node => attr(node, "display-name") === (child ? "Child" : "Effect"))!;
    assert.equal(attr(owner.children[0]!, "font-family-complex"), family);
  }
});
