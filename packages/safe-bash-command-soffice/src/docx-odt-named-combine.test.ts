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
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-named-combine/${name}.docx`, import.meta.url)));
const names = ["text-combine", "text-combine-start-char", "text-combine-end-char"];
// LibreOffice owns these three properties as one item: any direct member masks
// the complete inherited item, including unspecified brackets and the flag.
function item(style: XmlElement): string[] | undefined {
  const properties = style.children.find(node => node.localName === "text-properties");
  if (!properties || !names.some(name => attr(properties, name) !== undefined)) return undefined;
  return names.map((name, index) => attr(properties, name) ?? (index ? "" : "none"));
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const common = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))].filter(node => node.localName === "style");
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...common, ...nodes.filter(node => node.localName === "style")];
  const body = nodes.find(node => node.localName === "body")!;
  const effect = common.find(node => attr(node, "display-name") === "Effect")!;
  const child = common.find(node => attr(node, "display-name") === "Child");
  const binding = [...elements(body)].find(node => node.localName === "span" && attr(node, "style-name") === attr(child ?? effect, "name"))!;
  const automatic = styles.find(node => attr(node, "name") === attr(binding.children[0]!, "style-name"))!;
  return {common, styles, body, effect, child, binding, automatic};
}
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-named-combine/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; sha256: string; common: string[]; edited: string[]; repairedOriginalPixelsExact144dpi: boolean; repairedEditedPixelsExact144dpi: boolean}[];
};
for (const row of recorded.cases) it(`keeps the named BODY two-line item editable: ${row.name}`, async () => {
  const source = input(row.name), saved = source.slice(), files = new Map([["/source.docx", source]]);
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, saved);
  const {common, styles, body, effect, child, binding, automatic} = inspect(files.get("/source.odt")!);
  assert.deepEqual(item(effect), row.common, "the common style must own the entire two-line item");
  if (row.name.endsWith("child")) {
    assert.ok(child);
    assert.equal(attr(child, "parent-style-name"), attr(effect, "name"));
    assert.equal(child.children.length, 0);
  }
  const direct = row.name.includes("direct-") ? row.name.endsWith("same") ? row.common
    : row.name.startsWith("combine-") ? ["none", "", ""] : ["lines", "", ""] : undefined;
  assert.deepEqual(item(automatic), direct, "inherited brackets must not mask the named flag or brackets");
  const properties = automatic.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(properties, "font-family"), "Arial");
  assert.equal(attr(properties, "font-family-asian"), "Noto Sans CJK SC");
  assert.equal(attr(properties, "font-size"), "18pt");
  assert.equal(text(body), "AB CD Normal");
  assert.equal(text(binding), "AB CD");
  const normal = [...elements(body)].find(node => node.localName === "span" && text(node) === " Normal")!;
  assert.equal(item(styles.find(style => attr(style, "name") === attr(normal, "style-name"))!), undefined);
  function effective(style: XmlElement | undefined): string[] | undefined {
    if (!style) return undefined;
    return item(style) ?? effective(common.find(node => attr(node, "name") === attr(style, "parent-style-name")));
  }
  const resolved = () => effective(automatic) ?? effective(common.find(style => attr(style, "name") === attr(binding, "style-name")));
  assert.deepEqual(resolved(), direct ?? row.common);
  // Replay the recorded edit: disable plain combine, or clear just the brackets.
  const own = effect.children.find(node => node.localName === "text-properties")!;
  common[common.indexOf(effect)] = {...effect, children: [{...own, attributes: own.attributes
    .filter(attribute => !names.includes(attribute.localName) || row.edited[names.indexOf(attribute.localName)])
    .map(attribute => names.includes(attribute.localName) ? {...attribute, value: row.edited[names.indexOf(attribute.localName)]!} : attribute)
  }]};
  assert.deepEqual(resolved(), direct ?? row.edited, "editing Effect must reach inherited and Child runs");
  assert.ok(row.repairedOriginalPixelsExact144dpi);
  assert.ok(row.repairedEditedPixelsExact144dpi);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps named combined-text output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = input("bracket-round-child"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:text-combine="lines"')) {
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
      assert.deepEqual(item(effect), ["lines", "(", ")"]);
      assert.equal(item(automatic), undefined);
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


for (const [name, parent, child, direct, commonItem, childItem, directItem] of [
  ["empty layout inherits", 'w:combine="1" w:combineBrackets="round"', "", "", ["lines", "(", ")"], undefined, undefined],
  ["rotation does not own combine", 'w:combine="1" w:combineBrackets="square"', 'w:vert="1"', 'w:vert="0"', ["lines", "[", "]"], undefined, undefined],
  ["child combine clears parent brackets", 'w:combine="1" w:combineBrackets="round"', 'w:combine="1"', "", ["lines", "(", ")"], ["lines", "", ""], undefined],
  ["child bracket alone disables combine", 'w:combine="1"', 'w:combineBrackets="square"', "", ["lines", "", ""], ["none", "[", "]"], undefined],
  ["child false remains editable", 'w:combine="1" w:combineBrackets="round"', 'w:combine="0"', "", ["lines", "(", ")"], ["none", "", ""], undefined],
  ["direct combine resets bracket-only style", 'w:combineBrackets="round"', "", 'w:combine="1"', ["none", "(", ")"], undefined, ["lines", "", ""]],
  ["direct bracket alone replaces item", 'w:combine="1" w:combineBrackets="round"', "", 'w:combineBrackets="square"', ["lines", "(", ")"], undefined, ["none", "[", "]"]],
  ["direct false retains authored brackets", 'w:combine="1"', "", 'w:combine="0" w:combineBrackets="round"', ["lines", "", ""], undefined, ["none", "(", ")"]],
  ["named false retains brackets", 'w:combine="0" w:combineBrackets="square"', "", "", ["none", "[", "]"], undefined, undefined],
  ["angle brackets are escaped", 'w:combine="true" w:combineBrackets="angle"', "", "", ["lines", "<", ">"], undefined, undefined],
  ["curly brackets", 'w:combine="on" w:combineBrackets="curly"', "", "", ["lines", "{", "}"], undefined, undefined],
  ["rotation-only style owns no item", 'w:vert="0"', "", "", undefined, undefined, undefined]
] as const) it(`preserves complete two-line item priority: ${name}`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const source = createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Effect"><w:name w:val="Effect"/><w:rPr><w:eastAsianLayout ${parent}/><w:i/><w:color w:val="123456"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Effect"/><w:rPr><w:eastAsianLayout ${child}/></w:rPr></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:r><w:rPr><w:rStyle w:val="Child"/><w:eastAsianLayout ${direct}/><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>AB CD</w:t></w:r><w:r><w:t xml:space="preserve"> Normal</w:t></w:r></w:p></w:body></w:document>`)
  });
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {effect, child: childStyle, automatic, body} = inspect(files.get("/source.odt")!);
  assert.deepEqual(item(effect), commonItem);
  assert.deepEqual(item(childStyle!), childItem);
  assert.deepEqual(item(automatic), directItem);
  assert.equal(attr(effect.children[0]!, "font-style"), "italic");
  assert.equal(attr(effect.children[0]!, "color"), "#123456");
  assert.equal(attr(automatic.children[0]!, "font-size"), "12pt");
  assert.equal(text(body), "AB CD Normal");
});
