import assert from "node:assert/strict";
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
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const common = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))].filter(node => node.localName === "style" && attr(node, "display-name"));
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const body = nodes.find(node => node.localName === "body")!;
  const bindings = [...elements(body)].filter(node => node.localName === "span").flatMap(node => {
    const style = common.find(style => attr(style, "name") === attr(node, "style-name"));
    return style ? [{text: text(node), name: attr(style, "display-name"), node}] : [];
  });
  return {common, bindings, text: text(body), nodes};
}
function document(font: string, mode: string, direct = "", parentColor = "", childColor = "", parentSize = "", childSize = "", parentFont = "", childFont = "", parentUnderline = "", childUnderline = "", parentBold = "", parentItalic = "", parentUnderlineColor = "", childUnderlineColor = "") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${ns}>${parentFont ? `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/></w:rPr></w:rPrDefault></w:docDefaults>` : ""}<w:style w:type="character" w:styleId="Parent"><w:name w:val="Custom &amp; Character"/>${parentColor || parentSize || parentFont || parentUnderline || parentBold || parentItalic ? `<w:rPr>${parentItalic ? `<w:i w:val="${parentItalic}"/>` : ""}${parentBold ? `<w:b w:val="${parentBold}"/>` : ""}${parentUnderline ? `<w:u w:val="${parentUnderline}"${parentUnderlineColor ? ` w:color="${parentUnderlineColor}"` : ""}/>` : ""}${parentFont ? `<w:rFonts w:ascii="${parentFont}" w:hAnsi="${parentFont}"/>` : ""}${parentColor ? `<w:color w:val="${parentColor}"/>` : ""}${parentSize ? `<w:sz w:val="${parentSize}"/>` : ""}</w:rPr>` : ""}</w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child Character"/><w:basedOn w:val="Parent"/>${childColor || childSize || childFont || childUnderline ? `<w:rPr>${childUnderline ? `<w:u w:val="${childUnderline}"${childUnderlineColor ? ` w:color="${childUnderlineColor}"` : ""}/>` : ""}${childFont ? `<w:rFonts w:ascii="${childFont}" w:hAnsi="${childFont}"/>` : ""}${childColor ? `<w:color w:val="${childColor}"/>` : ""}${childSize ? `<w:sz w:val="${childSize}"/>` : ""}</w:rPr>` : ""}</w:style></w:styles>`),
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${["AV ", "VA", " AV"].map((value, index) => `<w:r><w:rPr>${mode === "all" || index === 1 && mode !== "none" ? `<w:rStyle w:val="${mode === "child" ? "Child" : mode === "missing" ? "Missing" : "Parent"}"/>` : ""}${font && !parentFont ? `<w:rFonts w:ascii="${font}" w:hAnsi="${font}"/>${parentSize ? "" : '<w:sz w:val="24"/>'}` : ""}${direct}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`).join("")}</w:p></w:body></w:document>`)
  });
}
async function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  return files.get("/source.odt")!;
}

// Recorded LibreOffice WASM 2.7.2 controls: the empty named style must remain
// editable without adding any visual property or changing direct formatting.
for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const mode of ["none", "middle", "all", "child"])
it(`preserves used named character styles (${font}, ${mode})`, async () => {
  const result = inspect(await convert(document(font, mode)));
  assert.equal(result.text, "AV VA AV");
  assert.deepEqual(result.common.map(node => attr(node, "display-name")).sort(), mode === "none" ? [] : mode === "child" ? ["Child Character", "Custom & Character"] : ["Custom & Character"]);
  assert.deepEqual(result.bindings.map(({text, name}) => ({text, name})), mode === "none" ? [] : [{text: mode === "all" ? "AV VA AV" : "VA", name: mode === "child" ? "Child Character" : "Custom & Character"}]);
  for (const style of result.common) assert.equal(style.children.length, 0, "empty source styles must not gain formatting");
  if (mode === "child") {
    const child = result.common.find(node => attr(node, "display-name") === "Child Character")!;
    const parent = result.common.find(node => attr(node, "display-name") === "Custom & Character")!;
    assert.equal(attr(child, "parent-style-name"), attr(parent, "name"));
  }
  for (const binding of result.bindings) {
    const inner = binding.node.children[0]!;
    const style = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), font);
    assert.equal(attr(properties, "font-size"), "12pt");
    assert.equal(attr(properties, "color"), undefined, "a later named color edit must inherit");
  }
});

it("keeps style-only runs, ignores missing styles, and retains direct color precedence", async () => {
  assert.equal(inspect(await convert(document("", "middle"))).bindings[0]?.text, "VA");
  assert.equal(inspect(await convert(document("Arial", "missing"))).bindings.length, 0);
  const result = inspect(await convert(document("Arial", "child", '<w:color w:val="0000FF"/>')));
  const inner = result.bindings[0]!.node.children[0]!;
  const style = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
  assert.equal(attr(style.children[0]!, "color"), "#0000ff");
});

it("streams long Unicode style names without truncating their identity", async () => {
  const parts = readZipArchiveEntries(document("Arial", "child"));
  const name = "名😀&amp;".repeat(4096);
  parts.set("word/styles.xml", encode(decode(parts.get("word/styles.xml")).replace("Custom &amp; Character", name)));
  const result = inspect(await convert(createStoredZipArchive(Object.fromEntries(parts))));
  assert.ok(result.common.some(node => attr(node, "display-name") === "名😀&".repeat(4096)));
  assert.equal(result.bindings[0]?.text, "VA");
});

it("ignores historical assignments and does not bind a paragraph style as a character style", async () => {
  const parts = readZipArchiveEntries(document("Arial", "middle"));
  parts.set("word/styles.xml", encode(decode(parts.get("word/styles.xml")).replace('w:type="character"', 'w:type="paragraph"')));
  assert.equal(inspect(await convert(createStoredZipArchive(Object.fromEntries(parts)))).common.length, 0);
  parts.set("word/styles.xml", readZipArchiveEntries(document("Arial", "middle")).get("word/styles.xml")!);
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace('<w:rStyle w:val="Parent"/>', '<w:rPrChange><w:rPr><w:rStyle w:val="Parent"/></w:rPr></w:rPrChange>')));
  assert.equal(inspect(await convert(createStoredZipArchive(Object.fromEntries(parts)))).common.length, 0);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps named character style output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document("Arial", "child", "", "0000FF", "", "36", "", "Courier New", "", "single", "", "", "1", "0000FF"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:display-name=')) {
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
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const output = inspect(await readFuseFile(backing, "/source.odt"));
      assert.equal(output.bindings[0]?.text, "VA");
      const parent = output.common.find(node => attr(node, "display-name") === "Custom & Character")!;
      assert.equal(parent.children[0] && attr(parent.children[0], "color"), "#0000ff");
      const inner = output.bindings[0]!.node.children[0]!;
      const automatic = output.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
      assert.equal(attr(automatic.children[0]!, "color"), undefined);
      assert.equal(attr(parent.children[0]!, "font-size"), "18pt");
      assert.equal(attr(parent.children[0]!, "font-family"), "Courier New");
      assert.equal(attr(automatic.children[0]!, "font-family"), undefined);
      assert.equal(attr(automatic.children[0]!, "font-size"), undefined);
      assert.equal(attr(parent.children[0]!, "text-underline-style"), "solid");
      assert.equal(attr(parent.children[0]!, "text-underline-type"), "single");
      assert.equal(attr(parent.children[0]!, "text-underline-color"), "#0000ff");
      assert.equal(attr(automatic.children[0]!, "text-underline-color"), undefined);
      assert.equal(attr(automatic.children[0]!, "text-underline-style"), undefined);
      for (const property of ["font-style", "font-style-asian"]) {
        assert.equal(attr(parent.children[0]!, property), "italic");
        assert.equal(attr(automatic.children[0]!, property), undefined);
      }
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

// Recorded WASM controls: editing only the common parent/child color changes
// inherited text, while genuinely direct overrides (even equal RGB) stay fixed.
for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const mode of ["middle", "all", "child", "direct-override", "child-override", "none", "direct-same"])
it(`keeps named character color editable (${font}, ${mode})`, async () => {
  const child = mode === "child" || mode === "child-override";
  const direct = mode === "direct-override" ? "008800" : mode === "direct-same" ? "0000FF" : "";
  const result = inspect(await convert(document(font, child ? "child" : mode,
    direct ? `<w:color w:val="${direct}"/>` : "", "0000FF", mode === "child-override" ? "008800" : "")));
  assert.equal(result.text, "AV VA AV");
  const parent = result.common.find(node => attr(node, "display-name") === "Custom & Character");
  if (mode === "none") {assert.equal(result.common.length, 0); assert.equal(result.bindings.length, 0); return;}
  assert.ok(parent);
  assert.equal(parent.children[0] && attr(parent.children[0], "color"), "#0000ff");
  const namedChild = result.common.find(node => attr(node, "display-name") === "Child Character");
  if (child) {
    assert.ok(namedChild);
    assert.equal(attr(namedChild, "parent-style-name"), attr(parent, "name"));
    assert.equal(namedChild.children[0] && attr(namedChild.children[0], "color"), mode === "child-override" ? "#008800" : undefined);
  }
  assert.deepEqual(result.bindings.map(binding => binding.text), [mode === "all" ? "AV VA AV" : "VA"]);
  const inner = result.bindings[0]!.node.children[0]!;
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
  assert.equal(attr(automatic.children[0]!, "color"), direct ? `#${direct.toLowerCase()}` : undefined);
});

// Recorded LibreOffice WASM 2.7.2 controls: authored sizes belong to the named
// parent/child; only true run overrides belong to the automatic inner span.
for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const mode of ["middle", "all", "child", "direct-override", "child-override", "none", "direct-same"])
it(`keeps named character size editable (${font}, ${mode})`, async () => {
  const child = mode === "child" || mode === "child-override";
  const direct = mode === "direct-override" ? "28" : mode === "direct-same" ? "36" : "";
  const result = inspect(await convert(document(font, child ? "child" : mode,
    direct ? `<w:sz w:val="${direct}"/>` : "", "0000FF", "", "36", mode === "child-override" ? "28" : "")));
  assert.equal(result.text, "AV VA AV");
  if (mode === "none") {assert.equal(result.common.length, 0); assert.equal(result.bindings.length, 0); return;}
  const parent = result.common.find(node => attr(node, "display-name") === "Custom & Character")!;
  assert.ok(parent);
  const namedChild = result.common.find(node => attr(node, "display-name") === "Child Character");
  if (child) {
    assert.ok(namedChild);
    assert.equal(attr(namedChild, "parent-style-name"), attr(parent, "name"));
  }
  assert.deepEqual(result.bindings.map(binding => binding.text), [mode === "all" ? "AV VA AV" : "VA"]);
  const inner = result.bindings[0]!.node.children[0]!;
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
  for (const property of ["font-size", "font-size-asian"]) {
    assert.equal(attr(parent.children[0]!, property), "18pt");
    assert.equal(namedChild?.children[0] && attr(namedChild.children[0], property), mode === "child-override" ? "14pt" : undefined);
    assert.equal(attr(automatic.children[0]!, property), direct ? `${Number(direct) / 2}pt` : undefined);
  }
  assert.equal(attr(parent.children[0]!, "color"), "#0000ff", "preserve color ownership alongside size");
  assert.equal(attr(automatic.children[0]!, "color"), undefined);
});

// Recorded LibreOffice WASM 2.7.2 controls: editing the named family must reach
// inherited text, while child and direct overrides retain their own ownership.
for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const mode of ["middle", "all", "child", "direct-override", "child-override", "none", "direct-same"])
it(`keeps named character font editable (${font}, ${mode})`, async () => {
  const child = mode === "child" || mode === "child-override";
  const direct = mode === "direct-override" ? "Times New Roman" : mode === "direct-same" ? "Courier New" : "";
  const result = inspect(await convert(document(font, child ? "child" : mode,
    direct ? `<w:rFonts w:ascii="${direct}" w:hAnsi="${direct}"/>` : "", "", "", "", "", "Courier New", mode === "child-override" ? "Times New Roman" : "")));
  assert.equal(result.text, "AV VA AV");
  if (mode === "none") {assert.equal(result.common.length, 0); assert.equal(result.bindings.length, 0); return;}
  const parent = result.common.find(node => attr(node, "display-name") === "Custom & Character")!;
  assert.ok(parent);
  assert.equal(parent.children[0] && attr(parent.children[0], "font-family"), "Courier New");
  const namedChild = result.common.find(node => attr(node, "display-name") === "Child Character");
  if (child) {
    assert.ok(namedChild);
    assert.equal(attr(namedChild, "parent-style-name"), attr(parent, "name"));
    assert.equal(namedChild.children[0] && attr(namedChild.children[0], "font-family"), mode === "child-override" ? "Times New Roman" : undefined);
  }
  assert.deepEqual(result.bindings.map(binding => binding.text), [mode === "all" ? "AV VA AV" : "VA"]);
  const inner = result.bindings[0]!.node.children[0]!;
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
  assert.equal(attr(automatic.children[0]!, "font-family"), direct || undefined);
  assert.equal(attr(automatic.children[0]!, "font-name"), undefined);
});

for (const slot of ["ascii", "hAnsi"])
it(`preserves explicit named font ownership with only the ${slot} slot`, async () => {
  const parts = readZipArchiveEntries(document("Arial", "child", "", "", "", "", "", "Courier New"));
  const other = slot === "ascii" ? "hAnsi" : "ascii";
  parts.set("word/styles.xml", encode(decode(parts.get("word/styles.xml"))
    .replaceAll(` w:${other}="Arial"`, "").replaceAll(` w:${other}="Courier New"`, "")));
  const result = inspect(await convert(createStoredZipArchive(Object.fromEntries(parts))));
  const parent = result.common.find(node => attr(node, "display-name") === "Custom & Character")!;
  assert.equal(attr(parent.children[0]!, "font-family"), "Courier New");
  const inner = result.bindings[0]!.node.children[0]!;
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
  assert.equal(attr(automatic.children[0]!, "font-family"), undefined);
});

it("preserves the resolved family when named and paragraph Latin slots differ", async () => {
  const parts = readZipArchiveEntries(document("Arial", "child", "", "", "", "", "", "Courier New"));
  parts.set("word/styles.xml", encode(decode(parts.get("word/styles.xml")).replace(' w:ascii="Courier New"', "")));
  const result = inspect(await convert(createStoredZipArchive(Object.fromEntries(parts))));
  const inner = result.bindings[0]!.node.children[0]!;
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
  assert.equal(attr(automatic.children[0]!, "font-family"), "Arial");
});

// Recorded WASM 2.7.2 controls: parent/child underline edits must reach only
// inherited text. Equal direct values are still authored overrides.
for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const mode of ["middle", "all", "child", "direct-override", "child-override", "none", "direct-same", "direct-none", "child-none", "dotted"])
it(`keeps named character underline editable (${font}, ${mode})`, async () => {
  const child = mode === "child" || mode === "child-override" || mode === "child-none";
  const direct = mode === "direct-override" ? "double" : mode === "direct-same" ? "single" : mode === "direct-none" ? "none" : "";
  const childUnderline = mode === "child-override" ? "double" : mode === "child-none" ? "none" : "";
  const result = inspect(await convert(document(font, child ? "child" : mode,
    direct ? `<w:u w:val="${direct}"/>` : "", "", "", "", "", "", "", mode === "dotted" ? "dotted" : "single", childUnderline)));
  assert.equal(result.text, "AV VA AV");
  if (mode === "none") {assert.equal(result.common.length, 0); assert.equal(result.bindings.length, 0); return;}
  const parent = result.common.find(node => attr(node, "display-name") === "Custom & Character")!;
  assert.ok(parent);
  assert.equal(parent.children[0] && attr(parent.children[0], "text-underline-style"), mode === "dotted" ? "dotted" : "solid");
  assert.equal(attr(parent.children[0]!, "text-underline-type"), "single");
  const namedChild = result.common.find(node => attr(node, "display-name") === "Child Character");
  if (child) {
    assert.ok(namedChild);
    assert.equal(attr(namedChild, "parent-style-name"), attr(parent, "name"));
    assert.equal(namedChild.children[0] && attr(namedChild.children[0], "text-underline-style"), childUnderline === "none" ? "none" : childUnderline ? "solid" : undefined);
    assert.equal(namedChild.children[0] && attr(namedChild.children[0], "text-underline-type"), childUnderline === "double" ? "double" : undefined);
  }
  assert.deepEqual(result.bindings.map(binding => binding.text), [mode === "all" ? "AV VA AV" : "VA"]);
  const inner = result.bindings[0]!.node.children[0]!;
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
  assert.equal(attr(automatic.children[0]!, "text-underline-style"), direct === "none" ? "none" : direct ? "solid" : undefined);
  assert.equal(attr(automatic.children[0]!, "text-underline-type"), direct === "double" ? "double" : direct === "single" ? "single" : undefined);
});

// Recorded WASM controls: inherited bold follows edits to the named parent;
// explicit on/off overrides retain their value, including on equal to the parent.
for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const mode of ["middle", "all", "child", "direct-on", "direct-off", "none"])
it(`keeps named character bold editable (${font}, ${mode})`, async () => {
  const direct = mode === "direct-on" ? "1" : mode === "direct-off" ? "0" : "";
  const result = inspect(await convert(document(font, mode,
    direct ? `<w:b w:val="${direct}"/>` : "", "", "", "", "", "", "", "", "", "1")));
  assert.equal(result.text, "AV VA AV");
  if (mode === "none") {assert.equal(result.common.length, 0); assert.equal(result.bindings.length, 0); return;}
  const parent = result.common.find(node => attr(node, "display-name") === "Custom & Character")!;
  assert.ok(parent);
  const child = result.common.find(node => attr(node, "display-name") === "Child Character");
  if (mode === "child") {
    assert.ok(child);
    assert.equal(attr(child, "parent-style-name"), attr(parent, "name"));
    assert.equal(child.children.length, 0);
  }
  assert.deepEqual(result.bindings.map(binding => binding.text), [mode === "all" ? "AV VA AV" : "VA"]);
  const inner = result.bindings[0]!.node.children[0]!;
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
  for (const property of ["font-weight", "font-weight-asian"]) {
    assert.equal(parent.children[0] && attr(parent.children[0], property), "bold");
    const override = attr(automatic.children[0]!, property);
    assert.equal(override, direct === "1" ? "bold" : direct === "0" ? "normal" : undefined);
    assert.equal(override ?? attr(parent.children[0]!, property), direct === "0" ? "normal" : "bold");
    const edited = {...parent.children[0]!, attributes: parent.children[0]!.attributes.map(attribute => attribute.localName === property ? {...attribute, value: "normal"} : attribute)};
    assert.equal(override ?? attr(edited, property), direct === "1" ? "bold" : "normal");
  }
  assert.equal(attr(automatic.children[0]!, "font-family"), font);
  assert.equal(attr(automatic.children[0]!, "font-style"), "normal");
});

it("preserves the resolved bold toggle across paragraph and character layers in ODT", async () => {
  const parts = readZipArchiveEntries(document("Arial", "middle", "", "", "", "", "", "", "", "", "", "1"));
  parts.set("word/styles.xml", encode(decode(parts.get("word/styles.xml")).replace("</w:styles>", '<w:style w:type="paragraph" w:styleId="BoldParagraph"><w:rPr><w:b/></w:rPr></w:style></w:styles>')));
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace("<w:p>", '<w:p><w:pPr><w:pStyle w:val="BoldParagraph"/></w:pPr>')));
  const result = inspect(await convert(createStoredZipArchive(Object.fromEntries(parts))));
  const inner = result.bindings[0]!.node.children[0]!;
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
  for (const property of ["font-weight", "font-weight-asian"]) assert.equal(attr(automatic.children[0]!, property), "normal");
});

// Recorded WASM controls: inherited italic follows edits to the named parent;
// explicit on/off overrides retain their value, including on equal to the parent.
for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const mode of ["middle", "all", "child", "direct-on", "direct-off", "none"])
it(`keeps named character italic editable (${font}, ${mode})`, async () => {
  const direct = mode === "direct-on" ? "1" : mode === "direct-off" ? "0" : "";
  const result = inspect(await convert(document(font, mode,
    direct ? `<w:i w:val="${direct}"/>` : "", "", "", "", "", "", "", "", "", "", "1")));
  assert.equal(result.text, "AV VA AV");
  if (mode === "none") {assert.equal(result.common.length, 0); assert.equal(result.bindings.length, 0); return;}
  const parent = result.common.find(node => attr(node, "display-name") === "Custom & Character")!;
  assert.ok(parent);
  const child = result.common.find(node => attr(node, "display-name") === "Child Character");
  if (mode === "child") {
    assert.ok(child);
    assert.equal(attr(child, "parent-style-name"), attr(parent, "name"));
    assert.equal(child.children.length, 0);
  }
  assert.deepEqual(result.bindings.map(binding => binding.text), [mode === "all" ? "AV VA AV" : "VA"]);
  const inner = result.bindings[0]!.node.children[0]!;
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
  for (const property of ["font-style", "font-style-asian"]) {
    assert.equal(parent.children[0] && attr(parent.children[0], property), "italic");
    const override = attr(automatic.children[0]!, property);
    assert.equal(override, direct === "1" ? "italic" : direct === "0" ? "normal" : undefined);
    assert.equal(override ?? attr(parent.children[0]!, property), direct === "0" ? "normal" : "italic");
    const edited = {...parent.children[0]!, attributes: parent.children[0]!.attributes.map(attribute => attribute.localName === property ? {...attribute, value: "normal"} : attribute)};
    assert.equal(override ?? attr(edited, property), direct === "1" ? "italic" : "normal");
  }
  assert.equal(attr(automatic.children[0]!, "font-family"), font);
  assert.equal(attr(automatic.children[0]!, "font-weight"), "normal");
});

it("preserves the resolved italic toggle across paragraph and character layers in ODT", async () => {
  const parts = readZipArchiveEntries(document("Arial", "middle", "", "", "", "", "", "", "", "", "", "", "1"));
  parts.set("word/styles.xml", encode(decode(parts.get("word/styles.xml")).replace("</w:styles>", '<w:style w:type="paragraph" w:styleId="ItalicParagraph"><w:rPr><w:i/></w:rPr></w:style></w:styles>')));
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace("<w:p>", '<w:p><w:pPr><w:pStyle w:val="ItalicParagraph"/></w:pPr>')));
  const result = inspect(await convert(createStoredZipArchive(Object.fromEntries(parts))));
  const inner = result.bindings[0]!.node.children[0]!;
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
  for (const property of ["font-style", "font-style-asian"]) assert.equal(attr(automatic.children[0]!, property), "normal");
});

for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const mode of ["middle", "all", "child", "child-green", "direct-green", "direct-same", "direct-kind", "none"])
it(`keeps named underline RGB editable (${font}, ${mode})`, async () => {
  const direct = mode === "direct-green" ? "008800" : mode === "direct-same" ? "0000FF" : "";
  const result = inspect(await convert(document(font, mode.startsWith("child") ? "child" : mode,
    direct ? `<w:u w:val="single" w:color="${direct}"/>` : mode === "direct-kind" ? '<w:u w:val="double"/>' : "",
    "", "", "", "", "", "", "single", mode === "child-green" ? "single" : "", "", "", "0000FF", mode === "child-green" ? "008800" : "")));
  assert.equal(result.text, "AV VA AV");
  if (mode === "none") {assert.equal(result.common.length, 0); return;}
  const parent = result.common.find(node => attr(node, "display-name") === "Custom & Character")!;
  assert.equal(attr(parent.children[0]!, "text-underline-color"), "#0000ff");
  assert.equal(attr(parent.children[0]!, "text-underline-style"), "solid");
  const child = result.common.find(node => attr(node, "display-name") === "Child Character");
  if (child) {
    assert.equal(attr(child, "parent-style-name"), attr(parent, "name"));
    assert.equal(child.children[0] && attr(child.children[0], "text-underline-color"), mode === "child-green" ? "#008800" : undefined);
  }
  const inner = result.bindings[0]!.node.children[0]!;
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(inner, "style-name"))!;
  const override = attr(automatic.children[0]!, "text-underline-color");
  assert.equal(override, direct ? `#${direct.toLowerCase()}` : undefined);
  assert.equal(attr(automatic.children[0]!, "text-underline-style"), direct || mode === "direct-kind" ? "solid" : undefined);
  for (const edited of ["#ff0000", "#000000"]) {
    assert.equal(override ?? (child?.children[0] && attr(child.children[0], "text-underline-color")) ?? edited,
      direct ? `#${direct.toLowerCase()}` : mode === "child-green" ? "#008800" : edited);
  }
});

// Thick underline width belongs to the authored style. A thinner override must
// reset inherited bold width, while an unauthored width remains editable.
for (const [parentKind, childKind, direct] of [
  ["thick", "", ""], ["single", "", ""], ["dash", "", ""], ["wave", "", ""],
  ["thick", "single", ""], ["single", "thick", ""],
  ["thick", "", "single"], ["single", "", "thick"],
  ["thick", "", "thick"], ["thick", "none", ""], ["thick", "", "none"]])
it(`keeps named underline width editable (${parentKind}, ${childKind}, ${direct})`, async () => {
  const result = inspect(await convert(document("Arial", "child", direct ? `<w:u w:val="${direct}"/>` : "",
    "", "", "", "", "", "", parentKind, childKind)));
  assert.equal(result.text, "AV VA AV");
  const parent = result.common.find(node => attr(node, "display-name") === "Custom & Character")!;
  const child = result.common.find(node => attr(node, "display-name") === "Child Character")!;
  assert.equal(attr(child, "parent-style-name"), attr(parent, "name"));
  assert.equal(attr(parent.children[0]!, "text-underline-width"), parentKind === "thick" ? "bold" : "auto");
  assert.equal(attr(parent.children[0]!, "text-underline-style"), parentKind === "dash" || parentKind === "wave" ? parentKind : "solid");
  assert.equal(attr(parent.children[0]!, "text-underline-type"), "single");
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(result.bindings[0]!.node.children[0]!, "style-name"))!;
  for (const [style, kind] of [[child, childKind], [automatic, direct]] as const) {
    const properties = style.children.find(node => node.localName === "text-properties");
    assert.equal(properties && attr(properties, "text-underline-width"), kind === "thick" ? "bold" : kind === "single" ? "auto" : undefined);
    assert.equal(properties && attr(properties, "text-underline-style"), kind === "none" ? "none" : kind ? "solid" : undefined);
    assert.equal(properties && attr(properties, "text-underline-type"), kind && kind !== "none" ? "single" : undefined);
  }
  for (const edited of ["auto", "bold"]) {
    const childWidth = child.children[0] && attr(child.children[0], "text-underline-width");
    const directWidth = attr(automatic.children[0]!, "text-underline-width");
    assert.equal(directWidth ?? childWidth ?? edited,
      direct === "thick" || !direct && childKind === "thick" ? "bold" : direct === "single" || !direct && childKind === "single" ? "auto" : edited);
  }
});

// Recorded LibreOffice WASM 2.7.2: dashLong uses long-dash/single/auto;
// wavyDouble uses wave/double/auto; dotDash and dotDotDash use dot-dash and dot-dot-dash/single/auto.
// dottedHeavy, dashedHeavy, dashLongHeavy, dashDotHeavy and dashDotDotHeavy use dotted/dash/long-dash/dot-dash/dot-dot-dash with single type and bold width. Keep properties on their authoring style so later named edits can inherit.
// wavyHeavy uses wave/single/bold.
for (const variant of ["dashLong", "wavyDouble", "dotDash", "dotDotDash", "dottedHeavy", "dashedHeavy", "dashLongHeavy", "dashDotHeavy", "dashDotDotHeavy", "wavyHeavy"])
for (const [parentKind, childKind, direct] of [
  [variant, "", ""], [variant, "single", ""], ["single", variant, ""],
  [variant, "", "single"], ["single", "", variant],
  [variant, "", variant], [variant, variant, ""],
  [variant, "none", ""], [variant, "", "none"]])
it(`keeps named underline pattern editable (${parentKind}, ${childKind}, ${direct})`, async () => {
  const result = inspect(await convert(document("Arial", "child", direct ? `<w:u w:val="${direct}"/>` : "",
    "", "", "", "", "", "", parentKind, childKind)));
  assert.equal(result.text, "AV VA AV");
  const parent = result.common.find(node => attr(node, "display-name") === "Custom & Character")!;
  const child = result.common.find(node => attr(node, "display-name") === "Child Character")!;
  assert.equal(attr(child, "parent-style-name"), attr(parent, "name"));
  assert.deepEqual(result.bindings.map(binding => binding.text), ["VA"]);
  const automatic = result.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(result.bindings[0]!.node.children[0]!, "style-name"))!;
  for (const [style, kind] of [[parent, parentKind], [child, childKind], [automatic, direct]] as const) {
    const properties = style.children.find(node => node.localName === "text-properties");
    assert.equal(properties && attr(properties, "text-underline-style"), kind === "dashedHeavy" ? "dash" : kind === "dottedHeavy" ? "dotted" : kind === "dotDotDash" || kind === "dashDotDotHeavy" ? "dot-dot-dash" : kind === "dotDash" || kind === "dashDotHeavy" ? "dot-dash" : kind === "wavyDouble" || kind === "wavyHeavy" ? "wave" : kind === "dashLong" || kind === "dashLongHeavy" ? "long-dash" : kind === "single" ? "solid" : kind || undefined);
    assert.equal(properties && attr(properties, "text-underline-type"), kind === "wavyDouble" ? "double" : kind && kind !== "none" ? "single" : undefined);
    assert.equal(properties && attr(properties, "text-underline-width"), kind === "dottedHeavy" || kind === "dashedHeavy" || kind === "dashLongHeavy" || kind === "dashDotHeavy" || kind === "dashDotDotHeavy" || kind === "wavyHeavy" ? "bold" : kind && kind !== "none" ? "auto" : undefined);
  }
});
