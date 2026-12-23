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
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-named-emphasis/${name}.docx`, import.meta.url)));
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-named-emphasis/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; sha256: string; commonEmphasis: string; originalEmphasis: string; editedEmphasis: string}[];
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

// Recorded actual WASM exports/rereads: edit only common Effect text-emphasize to none.
// Inherited/Child respond; direct-same retains its mark; direct-off remains none.
for (const row of recorded.cases) it(`keeps named BODY emphasis marks editable: ${row.name}`, async () => {
  const source = input(row.name), saved = source.slice();
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, saved);
  const {common, styles, body, effect, child, binding, automatic} = inspect(files.get("/source.odt")!);
  const property = effect.children.find(node => node.localName === "text-properties");
  assert.ok(property, "Effect must own its authored emphasis marks");
  assert.equal(attr(property, "text-emphasize"), row.commonEmphasis);
  const opposite = "none";
  const direct = row.name.includes("direct-") ? row.name.endsWith("same") ? row.commonEmphasis : opposite : undefined;
  if (row.name.endsWith("child")) {
    assert.ok(child);
    assert.equal(attr(child, "parent-style-name"), attr(effect, "name"));
    assert.equal(child.children.length, 0);
  }
  assert.equal(text(body), "Mixed Case Normal");
  assert.equal(text(binding), "Mixed Case");
  const run = automatic.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(run, "text-emphasize"), direct, "direct-same is still a direct override");
  assert.equal(attr(run, "font-family"), "Arial");
  assert.equal(attr(run, "font-size"), "18pt");

  function effective(style: XmlElement | undefined): string | undefined {
    if (!style) return undefined;
    const own = style.children.find(node => node.localName === "text-properties");
    return (own && attr(own, "text-emphasize")) ?? effective(common.find(node => attr(node, "name") === attr(style, "parent-style-name")));
  }
  const resolved = () => effective(automatic) ?? effective(common.find(style => attr(style, "name") === attr(binding, "style-name")));
  assert.equal(resolved(), direct ?? row.commonEmphasis);
  const normal = [...elements(body)].find(node => node.localName === "span" && text(node) === " Normal")!;
  const normalStyle = styles.find(node => attr(node, "name") === attr(normal, "style-name"))!;
  assert.equal(effective(normalStyle) ?? "none", "none");
  // Mutate only the common property, exactly as in the recorded WASM edit.
  common[common.indexOf(effect)] = {...effect, children: [{...property,
    attributes: property.attributes.map(a => a.localName === "text-emphasize" ? {...a, value: opposite} : a)
  }]};
  assert.equal(resolved(), direct ?? opposite, "inherited/Child text must respond to the named edit");
  assert.equal(effective(normalStyle) ?? "none", "none", "the following Normal run must stay independent");
  assert.equal(direct ?? row.commonEmphasis, row.originalEmphasis);
  assert.equal(resolved(), row.editedEmphasis);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps named emphasis output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = input("dot-child"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:text-emphasize="dot above"')) {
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
      assert.equal(attr(effect.children[0]!, "text-emphasize"), "dot above");
      assert.equal(attr(automatic.children[0]!, "text-emphasize"), undefined);
      assert.equal(text(body), "Mixed Case Normal");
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

// Omitted values, named resets and nested parents remain distinct from direct formatting.
for (const [parent, childMark, direct, commonMark, childValue, runValue] of [
  ['none', undefined, undefined, 'none', undefined, undefined],
  ['dot', 'none', undefined, 'dot above', 'none', undefined],
  ['dot', 'comma', undefined, 'dot above', 'accent above', undefined],
  ['underDot', undefined, 'circle', 'dot below', undefined, 'circle above'],
  [undefined, undefined, undefined, undefined, undefined, 'dot above']
] as const) it(`retains emphasis resets, nested parents and unrelated properties (${parent}, ${childMark}, ${direct})`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const source = createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${ns}>
      <w:docDefaults><w:rPrDefault><w:rPr><w:em w:val="dot"/></w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="character" w:styleId="Effect"><w:name w:val="Effect"/><w:rPr>${parent === undefined ? '' : `<w:em w:val="${parent}"/>`}<w:b/><w:color w:val="123456"/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="Middle"><w:name w:val="Middle"/><w:basedOn w:val="Effect"/></w:style>
      <w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Middle"/><w:rPr>${childMark === undefined ? '' : `<w:em w:val="${childMark}"/>`}</w:rPr></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:r><w:rPr><w:rStyle w:val="Child"/><w:i/>${direct === undefined ? '' : `<w:em w:val="${direct}"/>`}</w:rPr><w:t>Mixed Case</w:t></w:r></w:p></w:body></w:document>`)
  });
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {common, effect, child, automatic, body} = inspect(files.get("/source.odt")!);
  assert.equal(attr(effect.children[0]!, "text-emphasize"), commonMark);
  assert.equal(child!.children[0] && attr(child!.children[0], "text-emphasize"), childValue);
  const middle = common.find(node => attr(node, "display-name") === "Middle")!;
  assert.equal(attr(child!, "parent-style-name"), attr(middle, "name"));
  assert.equal(attr(middle, "parent-style-name"), attr(effect, "name"));
  assert.equal(middle.children.length, 0);
  assert.equal(attr(automatic.children[0]!, "text-emphasize"), runValue);
  assert.equal(attr(effect.children[0]!, "font-weight"), "bold");
  assert.equal(attr(effect.children[0]!, "color"), "#123456");
  assert.equal(attr(automatic.children[0]!, "font-weight"), undefined);
  assert.equal(attr(automatic.children[0]!, "color"), undefined);
  assert.equal(attr(automatic.children[0]!, "font-style"), "italic");
  assert.equal(text(body), "Mixed Case");
});
