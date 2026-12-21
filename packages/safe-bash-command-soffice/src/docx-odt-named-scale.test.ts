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
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-named-scale/${name}.docx`, import.meta.url)));
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-named-scale/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; sha256: string; commonScale: string; initialPixelsExact144And288Dpi: boolean; originalBody: {text: string; bbox: number[]}; editedBody: {text: string; bbox: number[]}}[];
};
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

// Actual Matbee 2.7.2 WASM exports and rereads: only common Effect scale
// was reset to 100%. The following Normal run moves +37.5pt/-62.55pt for
// inherited/Child runs; direct-same and direct-100% stay unchanged.
for (const row of recorded.cases) it(`keeps named BODY horizontal scaling editable: ${row.name}`, async () => {
  const source = input(row.name), saved = source.slice();
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, saved);
  const {common, styles, body, effect, child, binding, automatic} = inspect(files.get("/source.odt")!);
  const property = effect.children.find(node => node.localName === "text-properties");
  assert.ok(property, "Effect must own its authored horizontal scaling");
  assert.deepEqual(property.attributes.map(a => [a.name, a.value]), [["style:text-scale", row.commonScale]]);
  const opposite = "100%";
  const direct = row.name.includes("direct-") ? row.name.endsWith("same") ? row.commonScale : opposite : undefined;
  if (row.name.endsWith("child")) {
    assert.ok(child);
    assert.equal(attr(child, "parent-style-name"), attr(effect, "name"));
    assert.equal(child.children.length, 0);
  }
  assert.equal(text(body), "AVATAR ToWa Normal");
  assert.equal(text(binding), "AVATAR ToWa");
  const run = automatic.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(run, "text-scale"), direct, "direct-same is still a direct override");
  assert.equal(attr(run, "font-family"), "Arial");
  assert.equal(attr(run, "font-size"), "18pt");
  assert.equal(attr(run, "use-window-font-color"), "true");
  function effective(style: XmlElement | undefined): string | undefined {
    if (!style) return undefined;
    const own = style.children.find(node => node.localName === "text-properties");
    return (own && attr(own, "text-scale")) ?? effective(common.find(node => attr(node, "name") === attr(style, "parent-style-name")));
  }
  const resolved = () => effective(automatic) ?? effective(common.find(style => attr(style, "name") === attr(binding, "style-name")));
  assert.equal(resolved(), direct ?? row.commonScale);
  const normal = [...elements(body)].find(node => node.localName === "span" && text(node) === " Normal")!;
  const normalStyle = styles.find(node => attr(node, "name") === attr(normal, "style-name"))!;
  assert.equal(effective(normalStyle) ?? "100%", "100%");
  // Mutate only the common property, exactly as in the recorded WASM edit.
  common[common.indexOf(effect)] = {...effect, children: [{...property,
    attributes: property.attributes.map(a => a.localName === "text-scale" ? {...a, value: opposite} : a)
  }]};
  assert.equal(resolved(), direct ?? opposite, "inherited/Child text must respond to the named edit");
  assert.equal(effective(normalStyle) ?? "100%", "100%", "the following Normal run must stay independent");
  assert.ok(row.initialPixelsExact144And288Dpi);
  assert.equal(row.originalBody.text, row.editedBody.text);
  const delta = row.editedBody.bbox[2]! - row.originalBody.bbox[2]!;
  assert.ok(Math.abs(delta - (direct ? 0 : row.commonScale === "70%" ? 37.5 : -62.55)) < 0.001);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps named scaling output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = input("narrow-child"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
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
      assert.equal(attr(effect.children[0]!, "text-scale"), "70%");
      assert.equal(attr(automatic.children[0]!, "text-scale"), undefined);
      assert.equal(text(body), "AVATAR ToWa Normal");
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

for (const scale of [70, 150, 100, 1, 600, 0, 601]) it(`keeps scale ownership, resets and other named properties (${scale})`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const normalized = scale >= 1 && scale <= 600 ? scale : 100;
  const spacing = scale === 70 ? 40 : scale === 150 ? -20 : 0;
  const values = [undefined, scale, scale === 70 ? 150 : 70, 100];
  const input = createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault/></w:docDefaults>
      <w:style w:type="character" w:styleId="Effect"><w:name w:val="Effect"/><w:rPr>
        <w:rFonts w:ascii="Arial" w:eastAsia="SimSun"/><w:sz w:val="36"/><w:b/><w:i/><w:u w:val="single" w:color="123456"/><w:color w:val="654321"/>
        <w:kern w:val="${spacing ? 24 : 0}"/><w:spacing w:val="${spacing}"/><w:w w:val="${scale}"/>
      </w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Effect"/></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${values.map((value, index) =>
      `<w:r><w:rPr><w:rStyle w:val="Child"/>${value === undefined ? "" : `<w:w w:val="${value}"/>`}</w:rPr><w:t>Run${index}</w:t></w:r>`).join("")}<w:r><w:t xml:space="preserve"> Normal</w:t></w:r></w:p></w:body></w:document>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {effect, child, body, styles} = inspect(files.get("/source.odt")!);
  const properties = effect.children[0]!;
  for (const [name, value] of [["text-scale", `${normalized}%`], ["letter-spacing", spacing ? `${spacing / 20}pt` : "normal"], ["letter-kerning", spacing ? "true" : "false"],
    ["font-family", "Arial"], ["font-family-asian", "SimSun"], ["font-size", "18pt"], ["font-weight", "bold"], ["font-style", "italic"],
    ["text-underline-style", "solid"], ["text-underline-color", "#123456"], ["color", "#654321"]]) assert.equal(attr(properties, name!), value);
  assert.equal(child!.children.length, 0);
  const bindings = [...elements(body)].filter(node => node.localName === "span" && attr(node, "style-name") === attr(child!, "name"));
  assert.equal(bindings.length, 4);
  for (const [index, binding] of bindings.entries()) {
    const automatic = styles.find(style => attr(style, "name") === attr(binding.children[0]!, "style-name"))!;
    const run = automatic.children[0]!;
    const value = values[index];
    assert.equal(attr(run, "text-scale"), value === undefined ? undefined : `${value >= 1 && value <= 600 ? value : 100}%`);
    assert.equal(attr(run, "letter-spacing"), undefined, "scaling must not flatten signed or zero named spacing");
    assert.equal(attr(run, "letter-kerning"), undefined, "scaling must not flatten named automatic kerning");
    assert.equal(text(binding), `Run${index}`);
  }
  assert.equal(text(body), "Run0Run1Run2Run3 Normal");
});
