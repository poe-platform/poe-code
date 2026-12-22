import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-odt-section-boundaries/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attributes = (node: XmlElement) => Object.fromEntries(node.attributes.map(attribute => [attribute.name, attribute.value]));
function tree(node: XmlElement): unknown {return {name: node.name, attributes: attributes(node), content: node.content.map(part => part.kind === "element" ? tree(part) : part)};}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  const content = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const nodes = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true})), ...elements(content)];
  const styles = new Map(nodes.filter(node => node.name === "style:style").map(node => [`${attr(node, "style:family")}:${attr(node, "style:name")}`, node]));
  const defaults = nodes.find(node => node.name === "style:default-style" && attr(node, "style:family") === "paragraph")!;
  function layers(family: string, name: string | undefined, seen = new Set<string>()): XmlElement[] {
    if (!name) return [];
    assert.ok(!seen.has(name), "cyclic paragraph/text style"); seen.add(name);
    const style = styles.get(`${family}:${name}`); assert.ok(style, name);
    return [...layers(family, attr(style, "style:parent-style-name"), seen), style];
  }
  function properties(chain: XmlElement[], kind: string) {
    return Object.assign({} as Record<string, string>, ...chain.flatMap(style => style.children.filter(child => child.name === `style:${kind}`).map(attributes)));
  }
  const body = [...elements(content)].find(node => node.name === "office:text")!;
  const paragraphs = [...elements(body)].filter(node => node.name === "text:p").map(paragraph => {
    const chain = [defaults, ...layers("paragraph", attr(paragraph, "text:style-name"))];
    const paragraphProperties = properties(chain, "paragraph-properties"), textProperties = properties(chain, "text-properties");
    const paragraphChildren = Object.assign({} as Record<string, unknown>, ...chain.flatMap(style => style.children.filter(child => child.name === "style:paragraph-properties").map(child => Object.fromEntries(child.children.map(node => [node.name, tree(node)])))));
    const characters: {text: string; properties: Record<string, string>}[] = [];
    function visit(node: XmlElement, inherited: Record<string, string>) {
      const local = {...inherited, ...properties(layers("text", attr(node, "text:style-name")), "text-properties")};
      const literal = node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.name === "text:tab" ? "\t" : node.name === "text:line-break" ? "\n" : undefined;
      if (literal !== undefined) {for (const text of literal) characters.push({text, properties: local}); return;}
      for (const part of node.content) {
        if (part.kind === "element") visit(part, local);
        else if (part.kind === "text" || part.kind === "cdata") for (const text of part.text) characters.push({text, properties: local});
      }
    }
    for (const part of paragraph.content) {
      if (part.kind === "element") visit(part, textProperties);
      else if (part.kind === "text" || part.kind === "cdata") for (const text of part.text) characters.push({text, properties: textProperties});
    }
    const master = chain.map(node => attr(node, "style:master-page-name")).reverse().find(value => value !== undefined);
    return {text: characters.map(character => character.text).join(""), master, paragraphProperties, paragraphChildren, textProperties, characters};
  });
  const masters = nodes.filter(node => node.name === "style:master-page").map(node => ({name: attr(node, "style:name"), layout: attr(node, "style:page-layout-name"), children: node.children.map(tree)}));
  const layouts = nodes.filter(node => node.name === "style:page-layout").map(node => node.children.map(tree));
  const fonts = new Map(nodes.filter(node => node.name === "style:font-face").map(node => [attr(node, "style:name"), attr(node, "svg:font-family")]));
  return {paragraphs, masters, layouts, fonts, sections: [...elements(body)].filter(node => node.name === "text:section").map(tree)};
}
function fontFamily(document: ReturnType<typeof inspect>, properties: Record<string, string>) {
  const family = properties["fo:font-family"] ?? document.fonts.get(properties["style:font-name"]);
  assert.ok(family, "font family or declared font-face must resolve");
  return family;
}
function unpack(record: {base64: string; sha256: string; parts: Record<string, string>}) {
  const bytes = new Uint8Array(Buffer.from(record.base64, "base64"));
  assert.equal(sha(bytes), record.sha256);
  assert.deepEqual(Object.fromEntries([...readZipArchiveEntries(bytes)].map(([name, value]) => [name, sha(value)])), record.parts);
  return bytes;
}
function check(output: Uint8Array, sample: typeof recorded.cases[number]) {
  const reference = inspect(unpack(sample.reference)), before = inspect(unpack(sample.before)), actual = inspect(output);
  assert.deepEqual(actual.paragraphs.map(p => p.text), reference.paragraphs.map(p => p.text));
  // Names are writer-local; compare each paragraph's exact master ownership and
  // the complete pairwise layout sharing relation against the raw reference.
  const owners = (document: ReturnType<typeof inspect>) => document.paragraphs.map((p, i) => document.masters.findIndex(master => master.name === (i === 0 ? p.master ?? "Standard" : p.master)));
  assert.deepEqual(owners(actual), owners(reference));
  assert.equal(actual.masters.length, reference.masters.length);
  assert.deepEqual(actual.masters.map(a => actual.masters.map(b => a.layout === b.layout)), reference.masters.map(a => reference.masters.map(b => a.layout === b.layout)));
  assert.deepEqual(actual.layouts, before.layouts, "existing page geometry and layout properties");
  for (const master of actual.masters) assert.deepEqual(master.children, before.masters[0]!.children);
  const expected = sample.retainedBeforeParagraphs.map((index, at) => {
    const paragraph = structuredClone(before.paragraphs[index]!);
    delete paragraph.paragraphProperties["fo:break-before"];
    const auto = reference.paragraphs[at]!.paragraphProperties["style:page-number"];
    if (auto !== undefined) paragraph.paragraphProperties["style:page-number"] = auto;
    paragraph.master = actual.paragraphs[at]!.master;
    return paragraph;
  });
  // Every other effective paragraph property, child, font and character survives.
  assert.deepEqual(actual.paragraphs, expected);
  actual.paragraphs.forEach((paragraph, index) => {
    assert.equal(paragraph.paragraphProperties["fo:break-before"], reference.paragraphs[index]!.paragraphProperties["fo:break-before"]);
    assert.equal(paragraph.paragraphProperties["style:page-number"], reference.paragraphs[index]!.paragraphProperties["style:page-number"]);
    assert.equal(paragraph.textProperties["fo:font-size"], reference.paragraphs[index]!.textProperties["fo:font-size"]);
    assert.equal(fontFamily(actual, paragraph.textProperties), fontFamily(reference, reference.paragraphs[index]!.textProperties));
    paragraph.characters.forEach((character, at) => {
      assert.equal(character.properties["fo:font-size"], reference.paragraphs[index]!.characters[at]!.properties["fo:font-size"]);
      assert.equal(fontFamily(actual, character.properties), fontFamily(reference, reference.paragraphs[index]!.characters[at]!.properties));
    });
  });
  // Continuous text:section metadata is a recorded residual, not tree parity.
  assert.equal(reference.sections.length, sample.continuous ? 1 : 0);
  assert.deepEqual(actual.sections, before.sections);
  const parts = readZipArchiveEntries(output);
  assert.deepEqual([...parts.keys()].sort(), Object.keys(sample.before.parts).sort());
  for (const [name, hash] of Object.entries(sample.before.parts)) if (name !== "content.xml" && name !== "styles.xml") assert.equal(sha(parts.get(name)!), hash, name);
}

for (const sample of recorded.cases) for (const mode of ["async", "file", "command"] as const) it(`retains qualified ${sample.id} section paragraph and master ownership (${mode})`, async () => {
  const input = unpack(sample.input), files = new Map([["/source.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", "odt", "/source.docx"];
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = mode === "async" ? await runSofficeCli(args, files) : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    check(mode === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"), sample);
    assert.equal(sha(mode === "async" ? files.get("/source.docx")! : await readFuseFile(fs, "/source.docx")), sample.input.sha256);
  } finally {await fs.destroy();}
});
for (const sample of recorded.cases) it(`rejects qualified ${sample.id} sync ODT atomically`, () => {
  const input = unpack(sample.input), saved = new TextEncoder().encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/source.docx"], files);
  assert.deepEqual(result, {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual(files, new Map([["/source.docx", input], ["/source.odt", saved]]));
});
for (const mode of ["input limit", "output limit", "storage", "cancel storage", "cancel publish"] as const) it(`keeps section master conversion bounded and atomic (${mode})`, async t => {
  const sample = recorded.cases[0]!, input = unpack(sample.input), saved = new TextEncoder().encode("previous ODT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  let diagnostic = "", opened = 0;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:master-page style:name="Page')) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const result = await fs.createAnonymous!(...args); scratch.add(result.fh); opened++; return result;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 16384); return fs.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publish") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: backing, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"));}
    else await assert.rejects(pending, error => mode === "cancel storage" || mode === "cancel publish" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved); assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
    assert.equal(scratch.size, 0); if (mode !== "input limit") assert.ok(opened > 0);
  } finally {await fs.destroy();}
});
