import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-decimal-hierarchy.json" with {type: "json"};
import mixedCases from "./fixtures/rtf-mixed-hierarchy.json" with {type: "json"};
import legalCases from "./fixtures/rtf-legal-hierarchy.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(rtf: string, target: string, route: "sync" | "async" | "file" | "command") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--convert-to", target, "--outdir", "/output", "/input.rtf"], fs = createMemoryFuseFileSystem();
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
function paragraphText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(node.attributes.find(a => a.localName === "c")?.value ?? 1));
  return node.content.map(child => child.kind === "element" ? paragraphText(child) : child.kind === "text" || child.kind === "cdata" ? child.text : "").join("");
}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function checkEditable(output: Uint8Array, target: string, paragraphs: string[], variant = "decimal") {
  const plain = variant === "plain", mixed = variant === "mixed" || variant === "legal";
  const parts = readZipArchiveEntries(output), docx = target === "docx";
  const root = parseXml(decode(parts.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true});
  const nodes = [...elements(root)], body = nodes.filter(n => n.name === (docx ? "w:p" : "text:p"));
  assert.deepEqual(body.map(paragraphText), paragraphs);
  if (docx) {
    const levels = nodes.filter(n => n.name === "w:ilvl").map(n => attr(n, "w:val"));
    assert.deepEqual(levels, plain ? [] : ["0", "1", "1", "0", "1"]);
    if (!plain) {
      const ids = nodes.filter(n => n.name === "w:numId").map(n => attr(n, "w:val"));
      assert.equal(new Set(ids).size, 1);
      const numbering = parseXml(decode(parts.get("word/numbering.xml")));
      assert.deepEqual([...elements(numbering)].filter(n => n.name === "w:numFmt").map(n => attr(n, "w:val")), mixed ? ["upperRoman", "lowerLetter"] : ["decimal", "decimal"]);
      assert.deepEqual([...elements(numbering)].filter(n => n.name === "w:lvlText").map(n => attr(n, "w:val")), ["%1.", "%1.%2."]);
      assert.deepEqual([...elements(numbering)].filter(n => n.name === "w:lvl").map(n => n.children.some(c => c.name === "w:isLgl")), [false, variant === "legal"]);
      assert.ok(decode(parts.get("word/_rels/document.xml.rels")).includes('Target="numbering.xml"'));
      assert.ok(decode(parts.get("[Content_Types].xml")).includes('PartName="/word/numbering.xml"'));
    }
    assert.ok(![...elements(body.at(-1)!)].some(n => n.name === "w:numPr"));
  } else {
    const flow = nodes.find(n => n.name === "office:text")!;
    assert.equal(flow.children.at(-1)!.name, "text:p");
    const lists = flow.children.filter(n => n.name === "text:list");
    assert.equal(lists.length, plain ? 0 : 1);
    if (!plain) {
      const items = lists[0]!.children.filter(n => n.name === "text:list-item");
      assert.equal(items.length, 2);
      assert.deepEqual(items.map(n => n.children.find(c => c.name === "text:list")!.children.length), [2, 1]);
      const styles = [...nodes, ...elements(parseXml(decode(parts.get("styles.xml"))))];
      for (const list of nodes.filter(n => n.name === "text:list")) {
        const style = styles.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(list, "text:style-name"))!;
        assert.deepEqual(style.children.map(n => attr(n, "style:num-format")), mixed ? ["I", "a"] : ["1", "1"]);
        assert.deepEqual(style.children.map(n => attr(n, "loext:is-legal")), [undefined, variant === "legal" ? "true" : undefined]);
      }
      assert.ok(styles.some(n => n.name === "text:list-level-style-number" && attr(n, "text:level") === "2" && attr(n, "text:display-levels") === "2"));
    }
  }
}
// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Decimal, mixed and legal ancestor formats with plain controls; no live reference tool in tests.
for (const route of ["file", "sync"] as const) for (const sample of [...cases, ...mixedCases, ...legalCases]) if (sample.target !== "odt" || route === "file")
it(`preserves two-level lists: ${sample.target}/${sample.variant} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.sha256);
  const output = await convert(sample.rtf, sample.target, route);
  if (sample.target !== "pdf") checkEditable(output, sample.target, sample.paragraphs, sample.variant);
  else {
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode.trim()).join(""), sample.glyphs.map(g => g.c.trim()).join(""));
    const actual = glyphs.filter(g => g.unicode.trim()), expected = sample.glyphs.filter(g => g.c.trim());
    assert.equal(actual.length, expected.length);
    for (const [index, glyph] of actual.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - expected[index]!.x) < 0.02, `${glyph.unicode} x`);
      assert.ok(Math.abs(792 - glyph.baselineY - expected[index]!.y) < 0.02, `${glyph.unicode} y`);
    }
  }
});
for (const route of ["async", "command"] as const) for (const variant of ["decimal", "mixed", "legal"])
it(`resets child counters after the next parent: ${variant} (${route})`, async () => {
  const sample = [...cases, ...mixedCases, ...legalCases].find(c => c.target === "pdf" && c.variant === variant)!;
  assert.equal(decode(await convert(sample.rtf, "txt", route)), variant === "mixed"
    ? "    I. Parent one.\n        I.a. Child one.\n        I.b. Child two.\n    II. Parent two.\n        II.a. Child three.\nAFTER.\n"
    : variant === "legal" ? "    I. Parent one.\n        1.1. Child one.\n        1.2. Child two.\n    II. Parent two.\n        2.1. Child three.\nAFTER.\n"
    : "    1. Parent one.\n        1.1. Child one.\n        1.2. Child two.\n    2. Parent two.\n        2.1. Child three.\nAFTER.\n");
});
for (const variant of ["decimal", "mixed", "legal"]) it(`retains editable ${variant} hierarchy when reopening DOCX as ODT`, async () => {
  const sample = [...cases, ...mixedCases, ...legalCases].find(c => c.target === "docx" && c.variant === variant)!;
  const output = await convert(sample.rtf, "docx", "file");
  const files = new Map([["/input.docx", output]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  checkEditable(files.get("/input.odt")!, "odt", sample.paragraphs, variant);
  const pdf = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(pdf.exitCode, 0, pdf.stderr);
  assert.equal(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode.trim()).join(""),
    variant === "mixed" ? "I.Parentone.I.a.Childone.I.b.Childtwo.II.Parenttwo.II.a.Childthree.AFTER."
      : variant === "legal" ? "I.Parentone.1.1.Childone.1.2.Childtwo.II.Parenttwo.2.1.Childthree.AFTER."
      : "1.Parentone.1.1.Childone.1.2.Childtwo.2.Parenttwo.2.1.Childthree.AFTER.");
});

it("retains independent label sizes alongside the child legal flag", async () => {
  const sample = legalCases.find(c => c.target === "docx")!;
  const source = sample.rtf.replace(String.raw`\levelnfc1`, String.raw`\levelnfc1\fs20`).replace(String.raw`\levelnfc4`, String.raw`\levelnfc4\fs32`);
  const output = await convert(source, "docx", "sync");
  checkEditable(output, "docx", sample.paragraphs, "legal");
  const numbering = parseXml(decode(readZipArchiveEntries(output).get("word/numbering.xml")));
  assert.deepEqual([...elements(numbering)].filter(n => n.name === "w:sz").map(n => attr(n, "w:val")), ["20", "32"]);
});

for (const flag of ["", String.raw`\levellegal0`, String.raw`\levellegal1\levellegal0`])
it(`keeps mixed formats when legal numbering is disabled: ${flag}`, async () => {
  const sample = legalCases.find(c => c.target === "docx")!;
  const source = sample.rtf.replace(String.raw`\levellegal1`, flag);
  checkEditable(await convert(source, "docx", "sync"), "docx", sample.paragraphs, "mixed");
  assert.equal(decode(await convert(source, "txt", "sync")), "    I. Parent one.\n        I.a. Child one.\n        I.b. Child two.\n    II. Parent two.\n        II.a. Child three.\nAFTER.\n");
});
it("does not inherit the legal flag from the parent level", async () => {
  const source = legalCases[0]!.rtf.replace(String.raw`\levellegal1`, "").replace(String.raw`\levelnfc1`, String.raw`\levelnfc1\levellegal1`);
  assert.equal(decode(await convert(source, "txt", "sync")), "    1. Parent one.\n        I.a. Child one.\n        I.b. Child two.\n    2. Parent two.\n        II.a. Child three.\nAFTER.\n");
});

for (const failure of ["cancel", "output-limit", "publish", "child-overflow", "levels", "label", "rendered-label"] as const)
it(`keeps hierarchical list output bounded and atomic on ${failure}`, async t => {
  const sample = legalCases.find(c => c.target === "docx")!;
  let source = sample.rtf;
  if (failure === "child-overflow") source = source.replace(String.raw`levelstartat1\levellegal1{\leveltext\'04`, String.raw`levelstartat2147483647\levellegal1{\leveltext\'04`);
  if (failure === "levels") source = source.replace(String.raw`\listid1}}`, String.raw`{\listlevel\levelnfc0\levelstartat1}`.repeat(8) + String.raw`\listid1}}`);
  if (failure === "label") source = source.replace(String.raw`{\leveltext\'02\'00.;}`, `{\\leveltext ${"x".repeat(258)};}`);
  if (failure === "rendered-label") source = String.raw`{\rtf1{\*\listtable{\list{\listlevel\levelnfc1\levelstartat999999{\leveltext\'ff` + String.raw`\'00`.repeat(255) + String.raw`;}}\listid1}}{\*\listoverridetable{\listoverride\listid1\ls1}}\pard\ls1 One\par}`;
  const target = failure === "rendered-label" ? "txt" : "docx";
  const input = encode(source), previous = encode("previous output"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), cancelled = new Error(failure), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "publish") throw cancelled; return fs.publish!(...args);}
  };
  let serializedChild = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('<w:ilvl w:val="1"/>')) {serializedChild = true; if (failure === "cancel") controller.abort(cancelled);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, `/input.${target}`, previous);
    let diagnostic = "";
    const args = ["--convert-to", target, "/input.rtf"];
    const operation = runSofficeFileCli(args, {filesystem, signal: controller.signal,
      limits: failure === "output-limit" ? {maxOutputBytes: 100} : {}, stdout: sinks.stdout,
      stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (failure === "cancel" || failure === "output-limit" || failure === "publish") {
      await assert.rejects(operation, error => failure === "output-limit" ? error instanceof RangeError : error === cancelled);
      if (failure === "cancel") assert.ok(serializedChild);
    } else {
      assert.equal((await operation).exitCode, 1);
      assert.ok(diagnostic.includes("RTF list"), diagnostic);
      const files = new Map([["/input.rtf", input], [`/input.${target}`, previous]]);
      assert.equal(runSofficeCliSync(args, files).exitCode, 1);
      assert.deepEqual(files.get(`/input.${target}`), previous);
    }
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, `/input.${target}`), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), [`input.${target}`, "input.rtf"].sort());
  } finally {await fs.destroy();}
});
