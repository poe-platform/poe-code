import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-bullet-list.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
const child = (node: XmlElement | undefined, name: string) => node?.children.find(n => n.name === name);
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function paragraphText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(c => c.kind === "element" ? paragraphText(c) : c.kind === "text" || c.kind === "cdata" ? c.text : "").join("");
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(rtf: string, target: string, route: "file" | "sync" | "command" | "async") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", target, "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    assert.deepEqual(files.get("/input.rtf"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get(`/input.${target}`)! : await readFuseFile(fs, `/input.${target}`);
  } finally {await fs.destroy();}
}

function inspectDocx(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  assert.ok(parts.has("word/numbering.xml"), "native numbering part");
  const numbering = parseXml(decode(parts.get("word/numbering.xml")));
  const rels = parseXml(decode(parts.get("word/_rels/document.xml.rels")));
  assert.ok(rels.children.some(n => attr(n, "Target") === "numbering.xml" && attr(n, "Type")?.endsWith("/numbering")));
  assert.ok(parseXml(decode(parts.get("[Content_Types].xml"))).children.some(n => attr(n, "PartName") === "/word/numbering.xml"));
  const body = child(parseXml(decode(parts.get("word/document.xml"))), "w:body")!;
  return body.children.filter(n => n.name === "w:p").map(p => {
    const text = [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join("");
    const properties = child(child(p, "w:pPr"), "w:numPr");
    if (!properties) return {text};
    const id = attr(child(properties, "w:numId"), "w:val");
    const num = numbering.children.find(n => n.name === "w:num" && attr(n, "w:numId") === id);
    const definition = numbering.children.find(n => n.name === "w:abstractNum" && attr(n, "w:abstractNumId") === attr(child(num, "w:abstractNumId"), "w:val"));
    const level = definition?.children.find(n => n.name === "w:lvl" && attr(n, "w:ilvl") === attr(child(properties, "w:ilvl"), "w:val"));
    assert.ok(level, "paragraph references a defined list level");
    return {text, id, format: attr(child(level, "w:numFmt"), "w:val"), label: attr(child(level, "w:lvlText"), "w:val")};
  });
}

for (const sample of recorded.cases) for (const route of sample.target === "odt" ? ["file", "async"] as const : ["file", "sync"] as const)
it(`imports recorded RTF bullets into ${sample.target} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  const output = await convert(sample.rtf, sample.target, route);
  if (sample.target === "docx") {
    const paragraphs = inspectDocx(output);
    assert.deepEqual(paragraphs.map(p => p.text), sample.paragraphs, "labels are not body text");
    assert.deepEqual(paragraphs.map(p => p.label), [sample.label, sample.label, undefined]);
    assert.deepEqual(paragraphs.map(p => p.format), [sample.format, sample.format, undefined]);
    assert.equal(paragraphs[0]!.id, paragraphs[1]!.id, "one native list");
  } else if (sample.target === "odt") {
    const parts = readZipArchiveEntries(output), content = parseXml(decode(parts.get("content.xml")), {retainContent: true});
    const nodes = [...elements(content)], body = nodes.find(n => n.name === "office:text")!;
    const list = body.children.find(n => n.name === "text:list");
    assert.ok(list, "native ODT list");
    const styles = [...nodes, ...elements(parseXml(decode(parts.get("styles.xml"))))];
    const style = styles.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(list, "text:style-name"));
    assert.equal(attr(child(style, "text:list-level-style-bullet"), "text:bullet-char"), sample.label);
    assert.equal(list.children.filter(n => n.name === "text:list-item").length, 2);
    assert.deepEqual(nodes.filter(n => n.name === "text:p").map(paragraphText), sample.paragraphs);
    assert.equal(body.children.at(-1)?.name, "text:p", "AFTER stays outside the list");
  } else if (sample.target === "pdf") {
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    const expected = sample.glyphs!.filter(g => g.c.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.c).join(""));
    const origin = glyphs.find(g => g.unicode === "A")!.matrix[4], referenceOrigin = expected.find(g => g.c === "A")!.x;
    for (const [i, glyph] of glyphs.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - origin - (expected[i]!.x - referenceOrigin)) < 0.06, `glyph ${i} horizontal placement`);
      assert.ok(Math.abs(792 - glyph.baselineY - expected[i]!.y) < 0.06, `glyph ${i} baseline`);
    }
  } else {
    // BOM and final-newline handling are independent of list import.
    assert.equal(decode(output).trimEnd(), sample.text!.trimEnd());
  }
});

for (const route of ["command", "async"] as const)
it(`exposes native RTF bullets through ${route}`, async () => {
  const sample = recorded.cases[0]!;
  const paragraphs = inspectDocx(await convert(sample.rtf, "docx", route));
  assert.deepEqual(paragraphs.map(p => p.label), [sample.label, sample.label, undefined]);
  assert.deepEqual(paragraphs.map(p => p.text), sample.paragraphs);
});

for (const route of ["file", "sync"] as const)
it(`ignores cached bullet labels and preserves authored body spaces (${route})`, async () => {
  const sample = recorded.cases[0]!;
  const input = sample.rtf.replace("First item.", String.raw`{\listtext 99.\tab} First item.`)
    .replace("Second item.", String.raw`{\listtext 99.\tab} Second item.`);
  const paragraphs = inspectDocx(await convert(input, "docx", route));
  assert.deepEqual(paragraphs.map(p => p.text), [" First item.", " Second item.", "AFTER."]);
  assert.deepEqual(paragraphs.map(p => p.label), [sample.label, sample.label, undefined]);
});

for (const route of ["file", "sync"] as const)
it(`does not list ordinary paragraphs when a bullet definition is unused (${route})`, async () => {
  const sample = recorded.cases[0]!;
  const parts = readZipArchiveEntries(await convert(sample.rtf.replaceAll(String.raw`\ls1\ilvl0`, ""), "docx", route));
  const body = child(parseXml(decode(parts.get("word/document.xml"))), "w:body")!;
  assert.ok(![...elements(body)].some(n => n.name === "w:numPr"));
  assert.deepEqual(body.children.filter(n => n.name === "w:p").map(p => [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join("")), sample.paragraphs);
});

for (const mode of ["cancel", "cancel numbering", "input limit", "output limit", "publish"] as const)
it(`keeps bullet source and existing output intact on ${mode}`, async t => {
  const input = encode(recorded.cases[0]!.rtf), previous = encode("previous DOCX"), backing = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error(mode), handles = new Set<unknown>();
  let numberingWritten = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes('<w:numFmt w:val="bullet"')) {
      numberingWritten = true;
      if (mode === "cancel numbering") controller.abort(reason);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw reason; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, ...sinks, signal: controller.signal,
      inputBudget: {check() {if (mode === "cancel") controller.abort(reason);}},
      limits: mode === "input limit" ? {maxInputBytes: 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}}));
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), previous);
    assert.equal(handles.size, 0);
    if (mode === "cancel numbering") assert.ok(numberingWritten, "cancellation happens during native list serialization");
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});
