import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {retainTextOdt} from "./retained-odt-writer.js";

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function source(kind: "header" | "footer", family: string, explicit: boolean) {
  const font = (name: string) => `<w:rFonts w:ascii="${name}" w:hAnsi="${name}"/>`;
  const run = (text: string, properties = "") => `<w:r><w:rPr><w:sz w:val="22"/><w:color w:val="123456"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const paragraph = (style: string, runs: string) => `<w:p><w:pPr><w:pStyle w:val="${style}"/><w:spacing w:line="276" w:lineRule="auto"/></w:pPr>${runs}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("", run("Body", font("Courier New")))}<w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${font("Arial")}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr>${font(family)}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="Override"><w:basedOn w:val="Child"/><w:rPr>${font("Arial")}</w:rPr></w:style><w:style w:type="character" w:styleId="Character"><w:rPr>${font("Arial")}</w:rPr></w:style><w:style w:type="character" w:styleId="CharacterChild"><w:basedOn w:val="Character"/></w:style></w:styles>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}>` +
      paragraph("Child", run("Alpha", explicit ? font("Arial") : "") + run("Beta", font("Arial")) + run("Gamma", explicit ? font("Arial") : "")) +
      paragraph("Override", run("Override")) +
      paragraph("Child", run("Character", '<w:rStyle w:val="CharacterChild"/>')) +
      paragraph("", run("Default")) +
      paragraph("Child", "") +
      `</w:${kind === "header" ? "hdr" : "ftr"}>`)
  });
}

function inspect(bytes: Uint8Array, kind: "header" | "footer", family: string, explicit: boolean) {
  const parts = readZipArchiveEntries(bytes);
  const styles = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml"))))];
  const properties = (node: XmlElement) => styles.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!.children.find(child => child.localName === "text-properties")!;
  const familyOf = (node: XmlElement): string | undefined => {
    let name = attr(node, "style-name");
    for (let depth = 0; name && depth < styles.length; depth++) {
      const style = styles.find(node => node.localName === "style" && attr(node, "name") === name)!;
      const properties = style.children.find(node => node.localName === "text-properties");
      const family = properties && attr(properties, "font-family");
      if (family) return family;
      name = attr(style, "parent-style-name");
    }
    return undefined;
  };
  const story = styles.find(node => node.localName === kind)!;
  const paragraphs = story.children.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(familyOf), [family, "Arial", family, "Arial", family]);
  for (const paragraph of paragraphs) {
    const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    assert.equal(attr(properties(paragraph), "font-family"), undefined, "inherited paragraph family stays in a named parent");
    const parent = styles.find(node => node.localName === "style" && attr(node, "name") === attr(style, "parent-style-name"))!;
    assert.ok(styles.find(node => node.localName === "styles")!.children.includes(parent));
  }
  const runs = [...elements(story)].filter(node => node.localName === "span" && node.text.trim());
  assert.deepEqual(runs.flatMap(node => [...node.text].map(character => [character, attr(properties(node), "font-family")])), [
    ["Alpha", explicit ? "Arial" : undefined], ["Beta", "Arial"], ["Gamma", explicit ? "Arial" : undefined],
    ["Override", undefined], ["Character", "Arial"], ["Default", undefined]
  ].flatMap(([text, name]) => [...text!].map(character => [character, name])));
  for (const run of runs) {
    assert.equal(attr(properties(run), "font-name"), undefined);
    assert.equal(attr(properties(run), "font-size"), "11pt");
    assert.equal(attr(properties(run), "color"), "#123456");
  }
  // The recorded WASM controls change only the paragraph family. Inherited
  // Alpha/Gamma follow it; explicit Arial stays Arial even in the equal-face case.
  const firstRuns = [...elements(paragraphs[0]!)].filter(node => node.localName === "span");
  for (const edited of [false, true]) {
    const paragraphFont = edited ? "Times New Roman" : familyOf(paragraphs[0]!);
    assert.deepEqual(firstRuns.flatMap(node => [...node.text].map(character => [character, attr(properties(node), "font-family") ?? paragraphFont])), [
      ["Alpha", explicit ? "Arial" : paragraphFont], ["Beta", "Arial"], ["Gamma", explicit ? "Arial" : paragraphFont]
    ].flatMap(([text, name]) => [...text!].map(character => [character, name])));
  }
  assert.equal(paragraphs[4]!.text, "");
  const body = [...elements(parseXml(new TextDecoder().decode(parts.get("content.xml"))))];
  const span = body.find(node => node.localName === "span" && node.text === "Body")!;
  const bodyProperties = body.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(bodyProperties, "font-family"), "Courier New");
}

for (const kind of ["header", "footer"] as const) for (const family of ["Arial", "Courier New"]) for (const explicit of [false, true]) {
  it(`retains ${kind} ${family} paragraph family with ${explicit ? "explicit" : "mixed"} Arial runs`, async () => {
    const input = source(kind, family, explicit), original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, kind, family, explicit);
    assert.deepEqual(input, original);
  });
}

for (const mode of ["file", "command", "storage", "cancel storage"] as const) it(`keeps paragraph family export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer", "Courier New", false), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes('fo:font-family="Courier New"')) {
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
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), "footer", "Courier New", false);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.ok(reached);
    assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

for (const kind of ["header", "footer"] as const) it(`keeps direct ${kind} paragraph fonts on the automatic style`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  try {
    const document = new RetainedOfficeBlocks(storage, signal);
    await document.paragraph({position: await storage.append(encode("Body")), size: 4}, false);
    document.stories = {header: [], footer: [], margins: {top: 72, bottom: 72, left: 72, right: 72, header: 36, footer: 36}};
    // Equal resolved fonts retain distinct inheritance and direct-format origins.
    document.stories[kind] = [
      {alignment: "left", paragraphFont: {sourceFontFamily: "Arial", inheritedFamily: true}},
      {text: "Inherited", fontFamily: "Helvetica", inheritedFamily: true},
      {alignment: "left", paragraphFont: {sourceFontFamily: "Arial", size: 18, inheritedSize: true}},
      {text: "Direct", fontFamily: "Helvetica", inheritedFamily: true}
    ];
    const archive = await retainTextOdt(storage, document, signal), chunks = [];
    for await (const chunk of archive.read()) chunks.push(chunk);
    const parts = readZipArchiveEntries(Buffer.concat(chunks));
    const styles = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml"))))];
    const story = styles.find(node => node.localName === kind)!;
    const paragraphs = story.children.filter(node => node.localName === "p");
    const automatic = paragraphs.map(paragraph => styles.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!);
    const parents = automatic.map(style => styles.find(node => node.localName === "style" && attr(node, "name") === attr(style, "parent-style-name"))!);
    const family = (style: XmlElement) => style.children.find(node => node.localName === "text-properties")?.attributes.find(attribute => attribute.localName === "font-family")?.value;
    assert.deepEqual(automatic.map(family), [undefined, "Arial"]);
    assert.deepEqual(parents.map(family), ["Arial", undefined]);
  } finally {await storage.close(); await fs.destroy();}
});
