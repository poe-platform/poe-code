import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function source(kind: "header" | "footer", size: number, explicit: boolean) {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const reset = '<w:sz w:val="22"/>';
  const paragraph = (style: string, runs: string) => `<w:p><w:pPr><w:pStyle w:val="${style}"/><w:spacing w:line="276" w:lineRule="auto"/></w:pPr>${runs}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("", run("Body", '<w:sz w:val="28"/>'))}<w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:sz w:val="${size * 2}"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="Override"><w:basedOn w:val="Child"/><w:rPr><w:sz w:val="22"/></w:rPr></w:style><w:style w:type="character" w:styleId="Character"><w:rPr><w:sz w:val="22"/></w:rPr></w:style><w:style w:type="character" w:styleId="CharacterChild"><w:basedOn w:val="Character"/></w:style></w:styles>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}>` +
      paragraph("Child", run("Alpha", explicit ? reset : "") + run("Beta", reset) + run("Gamma", explicit ? reset : "")) +
      paragraph("Override", run("Override")) +
      paragraph("", run("Character", '<w:rStyle w:val="CharacterChild"/>')) +
      paragraph("Child", "") +
      paragraph("Child", run("Trailing", reset) + "<w:r><w:br/></w:r>") +
      `</w:${kind === "header" ? "hdr" : "ftr"}>`)
  });
}

for (const mode of ["file", "command", "storage", "cancel storage"] as const) it(`keeps paragraph size export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer", 18, false), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes('fo:font-size="18pt"')) {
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
      inspect(await readFuseFile(backing, "/source.odt"), "footer", 18, false);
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

function inspect(bytes: Uint8Array, kind: "header" | "footer", size: number, explicit: boolean) {
  const parts = readZipArchiveEntries(bytes);
  const styles = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml"))))];
  const fontSize = (node: XmlElement): string | undefined => {
    let name = attr(node, "style-name");
    for (let depth = 0; name && depth < styles.length; depth++) {
      const style = styles.find(style => style.localName === "style" && attr(style, "name") === name);
      const properties = style?.children.find(child => child.localName === "text-properties");
      const size = properties && attr(properties, "font-size");
      if (size) return size;
      name = style && attr(style, "parent-style-name");
    }
    return undefined;
  };
  const story = styles.find(node => node.localName === kind)!;
  const paragraphs = story.children.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(fontSize), [`${size}pt`, "11pt", "12pt", `${size}pt`, `${size}pt`]);
  for (const paragraph of paragraphs) {
    const style = styles.find(style => style.localName === "style" && attr(style, "name") === attr(paragraph, "style-name"))!;
    assert.equal(style.children.find(child => child.localName === "text-properties")?.attributes.find(attribute => attribute.localName === "font-size"), undefined, "inherited paragraph size stays in a named parent");
    const parent = styles.find(node => node.localName === "style" && attr(node, "name") === attr(style, "parent-style-name"))!;
    assert.ok(styles.find(node => node.localName === "styles")!.children.includes(parent));
  }
  const runs = [...elements(story)].filter(node => node.localName === "span" && node.text.trim());
  assert.deepEqual(runs.flatMap(node => [...node.text].map(character => [character, fontSize(node)])), [
    ["Alpha", explicit ? "11pt" : undefined], ["Beta", "11pt"], ["Gamma", explicit ? "11pt" : undefined],
    ["Override", undefined], ["Character", "11pt"], ["Trailing", "11pt"]
  ].flatMap(([text, size]) => [...text!].map(character => [character, size])));
  // Editing only the paragraph size must affect inherited spans, including
  // when their original resolved size equalled the explicit 11pt override.
  const firstRuns = [...elements(paragraphs[0]!)].filter(node => node.localName === "span" && node.text.trim());
  assert.deepEqual(firstRuns.flatMap(node => [...node.text].map(character => [character, fontSize(node) ?? "42pt"])), [
    ["Alpha", explicit ? "11pt" : "42pt"], ["Beta", "11pt"], ["Gamma", explicit ? "11pt" : "42pt"]
  ].flatMap(([text, size]) => [...text!].map(character => [character, size])));
  assert.equal(paragraphs[3]!.text, "");
  assert.equal([...elements(story)].filter(node => node.localName === "line-break").length, 1);
  const body = [...elements(parseXml(new TextDecoder().decode(parts.get("content.xml"))))];
  const bodyStyle = body.find(node => node.localName === "span" && node.text === "Body")!;
  const properties = body.find(node => node.localName === "style" && attr(node, "name") === attr(bodyStyle, "style-name"))!.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(properties, "font-size"), "14pt");
}

// Recorded LibreOffice WASM controls retain paragraph size independently of runs.
for (const kind of ["header", "footer"] as const) for (const size of [8.5, 11, 12, 18, 24, 36]) for (const explicit of [false, true]) {
  it(`retains ${kind} paragraph ${size}pt with ${explicit ? "explicit" : "mixed"} 11pt runs`, async () => {
    const input = source(kind, size, explicit), original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, kind, size, explicit);
    assert.deepEqual(input, original);
  });
}
