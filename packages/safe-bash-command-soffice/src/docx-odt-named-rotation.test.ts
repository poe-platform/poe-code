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
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-named-rotation/${name}.docx`, import.meta.url)));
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

// Recorded actual WASM exports/rereads: edit only common Effect text-rotation-angle to 0.
// Inherited/Child become horizontal; authored direct-same and direct-horizontal stay unchanged.
for (const name of ["inherited", "child", "direct-same", "direct-off"]) it(`keeps named BODY rotation editable: ${name}`, async () => {
  const source = input(name), saved = source.slice();
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, saved);
  const {common, styles, body, effect, child, binding, automatic} = inspect(files.get("/source.odt")!);
  const property = effect.children.find(node => node.localName === "text-properties");
  assert.ok(property, "Effect must own its authored rotation");
  assert.deepEqual(property.attributes.map(a => [a.name, a.value]), [["style:text-rotation-angle", "90"], ["style:text-rotation-scale", "line-height"]]);
  const opposite = "0";
  const direct = name.includes("direct-") ? name.endsWith("same") ? "90" : "0" : undefined;
  if (name.endsWith("child")) {
    assert.ok(child);
    assert.equal(attr(child, "parent-style-name"), attr(effect, "name"));
    assert.equal(child.children.length, 0);
  }
  assert.equal(text(body), "AB CD Normal");
  assert.equal(text(binding), "AB CD");
  const run = automatic.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(run, "text-rotation-angle"), direct, "direct-same is still a direct override");
  assert.equal(attr(run, "font-family"), "Arial");
  assert.equal(attr(run, "font-size"), "18pt");

  function effective(style: XmlElement | undefined): string | undefined {
    if (!style) return undefined;
    const own = style.children.find(node => node.localName === "text-properties");
    return (own && attr(own, "text-rotation-angle")) ?? effective(common.find(node => attr(node, "name") === attr(style, "parent-style-name")));
  }
  const resolved = () => effective(automatic) ?? effective(common.find(style => attr(style, "name") === attr(binding, "style-name")));
  assert.equal(resolved(), direct ?? "90");
  const normal = [...elements(body)].find(node => node.localName === "span" && text(node) === " Normal")!;
  const normalStyle = styles.find(node => attr(node, "name") === attr(normal, "style-name"))!;
  assert.equal(effective(normalStyle) ?? "0", "0");
  // Mutate only the common property, exactly as in the recorded WASM edit.
  common[common.indexOf(effect)] = {...effect, children: [{...property,
    attributes: property.attributes.map(a => a.localName === "text-rotation-angle" ? {...a, value: opposite} : a)
  }]};
  assert.equal(resolved(), direct ?? opposite, "inherited/Child text must respond to the named edit");
  assert.equal(effective(normalStyle) ?? "0", "0", "the following Normal run must stay independent");
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps named rotation output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = input("child"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:text-rotation-angle="90"')) {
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
      assert.equal(attr(effect.children[0]!, "text-rotation-angle"), "90");
      assert.equal(attr(automatic.children[0]!, "text-rotation-angle"), undefined);
      assert.equal(text(body), "AB CD Normal");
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

for (const vert of ["0", "1"]) it(`keeps named rotation ${vert} distinct from unrelated layout and direct resets`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [
    ["Inherited", "", undefined],
    ["Empty", "<w:eastAsianLayout/>", undefined],
    ["Id", '<w:eastAsianLayout w:id="1"/>', undefined],
    ["Combine", '<w:eastAsianLayout w:combine="0"/>', undefined],
    ["Brackets", '<w:eastAsianLayout w:combineBrackets="none"/>', undefined],
    ["Compression", '<w:eastAsianLayout w:vertCompress="0"/>', "0"],
    ["Horizontal", '<w:eastAsianLayout w:vert="0"/>', "0"],
    ["Vertical", '<w:eastAsianLayout w:vert="1"/>', "90"]
  ] as const;
  const files = new Map([["/source.docx", createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:eastAsianLayout w:vert="1"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Effect"><w:rPr><w:eastAsianLayout w:vert="${vert}"/><w:em w:val="dot"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Effect"/><w:rPr><w:eastAsianLayout w:id="1"/></w:rPr></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${cases.map(([label, properties]) => `<w:r><w:rPr><w:rStyle w:val="Child"/>${properties}<w:rFonts w:ascii="Arial"/><w:b/><w:i/><w:color w:val="123456"/><w:sz w:val="24"/></w:rPr><w:t>${label} café 🙂</w:t></w:r>`).join("")}</w:p></w:body></w:document>`)
  })]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {effect, child, styles, body} = inspect(files.get("/source.odt")!);
  assert.equal(attr(effect.children[0]!, "text-rotation-angle"), vert === "1" ? "90" : "0");
  assert.equal(attr(effect.children[0]!, "text-rotation-scale"), "line-height");
  assert.equal(attr(effect.children[0]!, "text-emphasize"), "dot above", "rotation and emphasis must coexist");
  assert.equal(child!.children.length, 0, "an unrelated layout item must not reset inherited rotation");
  const bindings = [...elements(body)].filter(node => node.localName === "span" && attr(node, "style-name") === attr(child!, "name"));
  const runs = bindings.flatMap(binding => [...elements(binding)].filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span"))).map(span => {
    const style = styles.find(node => attr(node, "name") === attr(span, "style-name"))!;
    return {value: text(span), properties: style.children.find(node => node.localName === "text-properties")!};
  });
  assert.equal(runs.map(run => run.value).join(""), cases.map(([label]) => `${label} café 🙂`).join(""));
  assert.deepEqual(runs.flatMap(run => Array.from(run.value, () => attr(run.properties, "text-rotation-angle"))), cases.flatMap(([label, , direct]) => Array.from(`${label} café 🙂`, () => direct)));
  for (const {properties} of runs) {
    assert.equal(attr(properties, "text-rotation-scale"), attr(properties, "text-rotation-angle") === undefined ? undefined : "line-height");
    for (const [name, value] of [["font-weight", "bold"], ["font-style", "italic"], ["color", "#123456"], ["font-family", "Arial"], ["font-size", "12pt"]]) assert.equal(attr(properties, name!), value);
  }
});
