import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-list-hanging.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, target: string, route: "file" | "sync" | "async" | "command") {
  const original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", target, "--outdir", "/output", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get(`/output/input.${target}`)! : await readFuseFile(fs, `/output/input.${target}`);
  } finally {await fs.destroy();}
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(child => child.kind === "element" ? text(child) : child.kind === "text" || child.kind === "cdata" ? child.text : "").join("");
}
function twips(value: string | undefined): number {
  assert.ok(value !== undefined, "explicit indentation is retained");
  return Number(value.slice(0, -2)) * (value.endsWith("in") ? 1440 : 20);
}
function inspect(output: Uint8Array, sample: typeof cases[number]) {
  const parts = readZipArchiveEntries(output), docx = sample.target === "docx";
  const nodes = [...elements(parseXml(decode(parts.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  const paragraphs = nodes.filter(n => n.name === (docx ? "w:p" : "text:p"));
  assert.deepEqual(paragraphs.map(text).filter(Boolean), ["First item.", "Second item.", "AFTER."]);
  if (docx) {
    const numbering = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))];
    const level = numbering.find(n => n.name === "w:lvl")!, properties = level.children.find(n => n.name === "w:pPr");
    const indent = properties?.children.find(n => n.name === "w:ind");
    assert.equal(attr(indent, "w:hanging"), String(sample.hanging));
    assert.equal(attr(indent, "w:left"), String(sample.left));
    const ids = paragraphs.map(p => attr([...elements(p)].find(n => n.name === "w:numId"), "w:val"));
    assert.ok(ids[0]); assert.deepEqual(ids, [ids[0], ids[0], undefined]);
    for (const paragraph of paragraphs.slice(0, 2)) {
      const indent = [...elements(paragraph)].find(n => n.name === "w:ind");
      assert.equal(attr(indent, "w:left"), String(sample.paragraphLeft));
      const first = attr(indent, "w:firstLine"), hanging = attr(indent, "w:hanging");
      assert.ok(first !== undefined || hanging !== undefined, "paragraph zero overrides list indentation");
      assert.equal(Number(first ?? 0) - Number(hanging ?? 0), sample.paragraphFirst);
    }
  } else {
    const list = nodes.find(n => n.name === "text:list")!;
    const style = nodes.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(list, "text:style-name"))!;
    const alignment = [...elements(style.children[0]!)].find(n => n.name === "style:list-level-label-alignment");
    assert.equal(twips(attr(alignment, "fo:text-indent")), sample.hanging === 0 ? 0 : -sample.hanging);
    assert.equal(twips(attr(alignment, "fo:margin-left")), sample.left);
    for (const paragraph of paragraphs.slice(0, 2)) {
      const style = nodes.find(n => n.name === "style:style" && attr(n, "style:name") === attr(paragraph, "text:style-name"));
      const properties = style?.children.find(n => n.name === "style:paragraph-properties");
      assert.equal(twips(attr(properties, "fo:margin-left")), sample.paragraphLeft);
      assert.equal(twips(attr(properties, "fo:text-indent")), sample.paragraphFirst);
    }
    assert.ok(nodes.find(n => n.name === "office:text")!.children.some(n => n.name === "text:p" && text(n) === "AFTER."));
  }
}

// Exact sources and active list properties recorded with LibreOffice WASM
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Paragraph indentation is independent: pard retains explicit zero overrides.
for (const sample of cases) for (const route of sample.target === "odt" ? ["file"] as const : ["file", "sync"] as const)
it(`retains list hanging indentation and paragraph overrides: ${sample.target}/${sample.variant} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.sha256);
  inspect(await convert(encode(sample.rtf), sample.target, route), sample);
});

for (const route of ["async", "command"] as const) for (const target of ["docx", "odt"] as const) it(`retains list hanging indentation through ${route} (${target})`, async () => {
  const sample = cases.find(c => c.target === target && c.variant === "wide-hang")!;
  inspect(await convert(encode(sample.rtf), sample.target, route), sample);
});

for (const route of ["file", "sync"] as const) it(`scopes signed, zero and absent first-line indentation to each list level (${route})`, async () => {
  const firstLines = [-360, -720, 0, 360, undefined, -37, -1440, 720, -180];
  const source = String.raw`{\rtf1{\*\listtable{\list${firstLines.map(first => String.raw`{\listlevel\levelnfc0${first === undefined ? "" : String.raw`\fi${first}`}}`).join("")}\listid1}{\list{\listlevel\levelnfc0}\listid2}}{\*\listoverridetable{\listoverride\listid1\ls1}{\listoverride\listid2\ls2}}${firstLines.map((_, level) => String.raw`\pard\ls1\ilvl${level} Item\par`).join("")}\pard\ls2 Other\par\pard AFTER\par}`;
  const parts = readZipArchiveEntries(await convert(encode(source), "docx", route));
  const definitions = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))].filter(n => n.name === "w:abstractNum");
  assert.equal(definitions.length, 2);
  assert.deepEqual(definitions[0]!.children.filter(n => n.name === "w:lvl").map(level => {
    const indent = [...elements(level)].find(n => n.name === "w:ind");
    return indent ? Number(attr(indent, "w:firstLine") ?? 0) - Number(attr(indent, "w:hanging") ?? 0) : undefined;
  }), firstLines);
  assert.equal([...elements(definitions[1]!)].some(n => n.name === "w:ind"), false);
});

it("ignores first-line controls inside nested list destinations", async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "far")!;
  const input = sample.rtf.replace(String.raw`\fi-360`, String.raw`\fi-360{\*\unknown\fi-720}`);
  inspect(await convert(encode(input), "docx", "sync"), sample);
});

for (const value of ["", "9007199254740991"]) it(`rejects invalid list first-line indentation atomically (${value || "missing"})`, async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "far")!;
  const input = encode(sample.rtf.replace(String.raw`\fi-360`, String.raw`\fi${value}`)), previous = encode("previous DOCX");
  const files = new Map([["/input.rtf", input], ["/input.docx", previous]]);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.rtf"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Invalid RTF list first-line indent"));
  assert.deepEqual(files.get("/input.docx"), previous);
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const target of ["docx", "odt"] as const) it(`changes only the stored hanging indent across the reference variants (${target})`, async () => {
  let previous: unknown;
  for (const variant of ["far", "wide-hang", "no-hang"]) {
    const sample = cases.find(c => c.target === target && c.variant === variant)!;
    const parts = readZipArchiveEntries(await convert(encode(sample.rtf), target, "file"));
    const root = parseXml(decode(parts.get(target === "docx" ? "word/numbering.xml" : "content.xml")), {retainContent: true});
    // Only the list definition changes; paragraph overrides, labels, tabs and body stay identical.
    function withoutListIndent(node: XmlElement): unknown {
      return [node.name, node.attributes.filter(a => !(node.name === "w:ind" && a.name === "w:hanging" || node.name === "style:list-level-label-alignment" && a.name === "fo:text-indent")),
        node.content.map(child => child.kind === "element" ? withoutListIndent(child) : child)];
    }
    const actual = {root: withoutListIndent(root), document: target === "docx" ? decode(parts.get("word/document.xml")) : undefined};
    if (previous) assert.deepEqual(actual, previous);
    previous = actual;
  }
});

it("cleans up list hanging indentation storage atomically on cancellation", async t => {
  const input = encode(cases.find(c => c.target === "docx" && c.variant === "wide-hang")!.rtf);
  const previous = encode("previous DOCX"), fs = createMemoryFuseFileSystem(), handles = new Set<unknown>();
  const controller = new AbortController(), cancelled = new Error("cancelled"), write = PagedStorage.prototype.write;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('w:hanging="720"')) controller.abort(cancelled);
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal, ...sinks}), error => error === cancelled);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
