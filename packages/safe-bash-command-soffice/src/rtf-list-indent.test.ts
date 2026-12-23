import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-list-indent.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(rtf: string, target: string, route: "sync" | "async" | "file" | "command") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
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
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
const find = (node: XmlElement, name: string) => [...elements(node)].find(n => n.name === name);

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// List LI is editable metadata; pard's zero paragraph overrides remain independent.
for (const sample of cases) for (const route of sample.target === "odt" ? ["file"] as const : ["sync", "file"] as const)
it(`retains RTF list left indentation and paragraph overrides (${sample.target}/${sample.variant}/${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.sha256);
  const parts = readZipArchiveEntries(await convert(sample.rtf, sample.target, route));
  if (sample.target === "docx") {
    const numbering = parseXml(decode(parts.get("word/numbering.xml")));
    const listIndent = find(numbering, "w:ind");
    assert.ok(listIndent, "list definition retains its left indentation");
    assert.equal(attr(listIndent, "w:left"), String(sample.left));
    const body = parseXml(decode(parts.get("word/document.xml")));
    const paragraphs = [...elements(body)].filter(n => n.name === "w:p");
    assert.equal(paragraphs.length, 3);
    const ids = paragraphs.slice(0, 2).map(p => attr(find(p, "w:numId")!, "w:val"));
    assert.equal(ids[0], ids[1]);
    assert.equal(attr(find(numbering, "w:num")!, "w:numId"), ids[0]);
    for (const paragraph of paragraphs.slice(0, 2)) {
      const indent = find(paragraph, "w:ind");
      assert.ok(indent, "list paragraphs retain explicit zero overrides");
      assert.equal(attr(indent, "w:left"), String(sample.paragraphLeft));
      assert.equal(Number(attr(indent, "w:firstLine") ?? 0) - Number(attr(indent, "w:hanging") ?? 0), sample.paragraphFirst);
    }
    assert.equal(find(paragraphs[2]!, "w:numPr"), undefined);
    assert.equal(find(paragraphs[2]!, "w:ind"), undefined);
  } else {
    const root = parseXml(decode(parts.get("content.xml"))), all = [...elements(root), ...elements(parseXml(decode(parts.get("styles.xml"))))];
    const body = find(root, "office:text")!, lists = [...elements(body)].filter(n => n.name === "text:list");
    assert.ok(lists.length);
    assert.equal(new Set(lists.map(n => attr(n, "text:style-name"))).size, 1);
    const style = all.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(lists[0]!, "text:style-name"))!;
    assert.equal(attr(find(style, "style:list-level-label-alignment")!, "fo:margin-left"), `${sample.left / 1440}in`);
    for (const paragraph of lists.flatMap(list => [...elements(list)].filter(n => n.name === "text:p"))) {
      const style = all.find(n => n.name === "style:style" && attr(n, "style:name") === attr(paragraph, "text:style-name"))!;
      const properties = find(style, "style:paragraph-properties")!;
      assert.equal(attr(properties, "fo:margin-left"), `${sample.paragraphLeft / 20}pt`);
      assert.equal(attr(properties, "fo:text-indent"), `${sample.paragraphFirst / 20}pt`);
    }
    assert.equal(body.children.at(-1)!.name, "text:p");
  }
  assert.ok(decode(parts.get(sample.target === "docx" ? "word/document.xml" : "content.xml")).includes("AFTER."));
});

for (const route of ["async", "command"] as const) it(`retains list indentation through the ${route} adapter`, async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "far")!;
  const parts = readZipArchiveEntries(await convert(sample.rtf, "docx", route));
  assert.equal(attr(find(parseXml(decode(parts.get("word/numbering.xml"))), "w:ind")!, "w:left"), "1440");
});

for (const route of ["sync", "file"] as const) it(`keeps paragraph placement independent of stored list left indentation (${route})`, async () => {
  const outputs = await Promise.all(["near", "far"].map(async variant => {
    const sample = cases.find(c => c.target === "docx" && c.variant === variant)!;
    const bytes = await convert(sample.rtf, "docx", route);
    const files = new Map([["/input.docx", bytes]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    return {parts: readZipArchiveEntries(bytes), glyphs: PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs};
  }));
  assert.notDeepEqual(outputs[0]!.parts.get("word/numbering.xml"), outputs[1]!.parts.get("word/numbering.xml"));
  assert.deepEqual(outputs[0]!.parts.get("word/document.xml"), outputs[1]!.parts.get("word/document.xml"));
  assert.deepEqual(outputs[0]!.glyphs, outputs[1]!.glyphs);
});

it("retains native list left indentation when the ODT output is read back", async () => {
  const sample = cases.find(c => c.target === "odt" && c.variant === "far")!;
  const files = new Map([["/input.odt", await convert(sample.rtf, "odt", "file")]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const numbering = parseXml(decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/numbering.xml")));
  assert.equal(attr(find(numbering, "w:ind")!, "w:left"), String(sample.left));
});

for (const route of ["sync", "file"] as const) it(`scopes signed and zero list indentation to each level and definition (${route})`, async () => {
  const levels = [720, 1440, 0, -360, 2880, 3600, 4320, 5040, 5760];
  const source = String.raw`{\rtf1{\*\listtable{\list${levels.map(left => String.raw`{\listlevel\levelnfc0\li${left}}`).join("")}\listid1}{\list{\listlevel\levelnfc0}\listid2}}{\*\listoverridetable{\listoverride\listid1\ls1}{\listoverride\listid2\ls2}}${levels.map((_, index) => String.raw`\pard\ls1\ilvl${index} Item\par`).join("")}\pard\ls2 Other\par\pard AFTER\par}`;
  const parts = readZipArchiveEntries(await convert(source, "docx", route));
  const definitions = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))].filter(n => n.name === "w:abstractNum");
  assert.equal(definitions.length, 2);
  assert.deepEqual(definitions[0]!.children.filter(n => n.name === "w:lvl").map(n => Number(attr(find(n, "w:ind")!, "w:left"))), levels);
  assert.equal(find(definitions[1]!, "w:ind"), undefined);
});

it("ignores left-indent controls inside nested list destinations", async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "far")!;
  const source = sample.rtf.replace(String.raw`\li1440`, String.raw`\li1440{\*\unknown\li720}`);
  const parts = readZipArchiveEntries(await convert(source, "docx", "sync"));
  assert.equal(attr(find(parseXml(decode(parts.get("word/numbering.xml"))), "w:ind")!, "w:left"), "1440");
});

for (const value of ["", "9007199254740991"]) it(`rejects invalid list left indentation atomically (${value || "missing"})`, () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "far")!;
  const input = encode(sample.rtf.replace(String.raw`\li1440`, String.raw`\li${value}`)), previous = encode("previous DOCX");
  const files = new Map([["/input.rtf", input], ["/input.docx", previous]]);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.rtf"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Invalid RTF list left indent"));
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.docx", previous]]);
});

for (const failure of ["cancel", "output-limit"] as const) it(`cleans up retained list-indent storage on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = encode(cases[0]!.rtf), previous = encode("existing document"), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  const write = PagedStorage.prototype.write;
  let serialized = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:abstractNum ") && decode(bytes).includes('w:left="720"')) {serialized = true; if (failure === "cancel") controller.abort(reason);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal, limits: failure === "output-limit" ? {maxOutputBytes: 100} : {}, ...sinks}), error => failure === "cancel" ? error === reason : error instanceof RangeError);
    if (failure === "cancel") assert.ok(serialized);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
