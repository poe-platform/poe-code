import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedRtfText} from "./retained-rtf.js";
import recorded from "./fixtures/rtf-distributed-alignment.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
async function convert(source: string, route: Route, format: string) {
  const input = encode(source), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", format, "/input.rtf"];
  if (route === "sync" || route === "async") {
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get(`/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
function lines(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  const rows = new Map<number, (typeof glyphs)[number][]>();
  for (const glyph of glyphs) {
    if (!rows.has(glyph.baselineY)) rows.set(glyph.baselineY, []);
    rows.get(glyph.baselineY)!.push(glyph);
  }
  return [...rows.values()].map(row => ({text: row.map(g => g.unicode).join("").trim(),
    baseline: page.height - row[0]!.baselineY, font: row[0]!.fontName, size: row[0]!.fontSize,
    words: row.filter((g, i) => g.unicode !== " " && (i === 0 || row[i - 1]!.unicode === " ")).map(g => g.matrix[4])}));
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
function paragraphs(bytes: Uint8Array, format: string) {
  const root = parseXml(decode(readZipArchiveEntries(bytes).get(format === "docx" ? "word/document.xml" : "content.xml")));
  const styles = [...elements(root)].filter(node => node.localName === "style");
  const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "c") ?? 1))
    : node.content.map(child => child.kind === "element" ? text(child) : child.kind === "text" ? child.text : "").join("");
  return [...elements(root)].filter(node => node.localName === "p").map(node => {
    if (format === "docx") return {text: [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join(""),
      alignment: attr(node.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "jc"), "val") ?? "left"};
    const style = styles.find(style => attr(style, "name") === attr(node, "style-name"));
    const properties = style?.children.find(node => node.localName === "paragraph-properties");
    const alignment = attr(properties, "text-align");
    const distributed = alignment === "justify" && attr(properties, "text-align-last") === "justify";
    if (distributed) assert.equal(attr(properties, "justify-single-word"), "false");
    return {text: text(node), alignment: distributed ? "distribute" : alignment === "justify" ? "both" : alignment === "start" || !alignment ? "left" : alignment};
  });
}

// Recorded LibreOffice WASM 2.7.2 output: each renderer runs the matrix once.
// Word origins exclude variable trailing-space rectangles. No runtime oracle.
for (const route of ["command", "sync"] as const) for (const sample of recorded.cases) {
  it(`retains recorded RTF distribution ${sample.name} in PDF (${route})`, async () => {
    assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
    const actual = lines(await convert(sample.rtf, route, "pdf"));
    assert.deepEqual(actual.map(line => line.text), sample.lines.map(line => line.text));
    for (const [index, line] of actual.entries()) {
      const expected = sample.lines[index]!;
      assert.equal(line.size, expected.size);
      assert.ok(line.font?.includes(expected.font.split("+").at(-1)!), `${line.font} vs ${expected.font}`);
      assert.ok(Math.abs(line.baseline - expected.baseline) < 0.001);
      assert.equal(line.words.length, expected.words.length);
      // The existing unshaped RTF painter uses standard-font advances: its
      // recorded Times New Roman drift is <=1.15pt and Carlito <=0.31pt.
      // Keep these bounds explicit; distributed gaps here exceed 80pt.
      const tolerance = sample.name.startsWith("odt-") ? 1.2 : 0.35;
      for (const [word, x] of line.words.entries()) assert.ok(Math.abs(x - expected.words[word]!) < tolerance,
        `line ${index}, word ${word}: ${x} vs ${expected.words[word]}`);
    }
  });
  // ODT's synchronous API is unsupported; async and file share its exporter.
  if (route === "command" || sample.format === "docx")
  it(`retains recorded RTF distribution ${sample.name} in ${sample.format} (${route})`, async () => {
    assert.deepEqual(paragraphs(await convert(sample.rtf, route, sample.format), sample.format), sample.paragraphs);
  });
}

for (const route of ["file", "async"] as const) it(`exposes distributed alignment through ${route}`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "docx-distribute")!;
  assert.deepEqual(lines(await convert(sample.rtf, route, "pdf")), lines(await convert(sample.rtf, route === "async" ? "sync" : "command", "pdf")));
  for (const format of ["docx", "odt"]) assert.deepEqual(paragraphs(await convert(sample.rtf, route, format), format), sample.paragraphs);
});

for (const route of ["command", "sync"] as const) it(`restores distributed group state and preserves plain/reset semantics (${route})`, async () => {
  const source = String.raw`{\rtf1\qd A\par${"{".repeat(260)}\ql B\par${"}".repeat(260)}\plain C\par{\*\unknown\ql hidden}D\par\qd0 E\par\qd\pard F}`;
  assert.deepEqual(paragraphs(await convert(source, route, "docx"), "docx"), [
    {text: "A", alignment: "distribute"}, {text: "B", alignment: "left"},
    {text: "C", alignment: "distribute"}, {text: "D", alignment: "distribute"},
    {text: "E", alignment: "distribute"}, {text: "F", alignment: "left"}
  ]);
});

it("retains distributed alignment after group state leaves the bounded cache", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const input = encode(String.raw`{\rtf1\qd ${"{".repeat(260)}\ql Nested\par${"}".repeat(260)}Restored\par\rtlpar Directed\par\pard Reset}`);
    const text = new RetainedRtfText(storage, signal), position = await storage.append(input);
    const snapshot = await text.retain(position, input.length, true);
    assert.equal(snapshot.count, 4);
    assert.deepEqual(await Promise.all([0, 1, 2, 3].map(index => text.alignment(snapshot, index))), [undefined, "distribute", "distribute", undefined]);
    assert.deepEqual(new Uint8Array(await storage.read(position, input.length)), input);
  } finally {await storage.close(); await fs.destroy();}
});

for (const route of ["command", "sync"] as const) it(`keeps single-word glyph advances and wrapped nonterminal justification (${route})`, async () => {
  for (const cohort of ["docx", "odt"]) {
    const sample = recorded.cases.find(sample => sample.name === `${cohort}-single-distribute`)!;
    const glyphs = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs;
    const single = glyphs(await convert(sample.rtf, route, "pdf"));
    const left = glyphs(await convert(sample.rtf.replace("\\qd", "\\ql"), route, "pdf"));
    assert.equal(single.length, left.length);
    for (const [index, glyph] of single.entries()) {
      const expected = left[index]!;
      assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.baselineY],
        [expected.unicode, expected.fontName, expected.fontSize, expected.baselineY]);
      assert.ok(Math.abs(glyph.advanceWidth - expected.advanceWidth) < 1e-9);
      assert.ok(Math.abs(glyph.matrix[4] - expected.matrix[4]) < 0.11);
    }
    const wrapped = recorded.cases.find(sample => sample.name === `${cohort}-wrapped-distribute`)!;
    const distributed = lines(await convert(wrapped.rtf, route, "pdf"));
    const justified = lines(await convert(wrapped.rtf.replace("\\qd", "\\qj"), route, "pdf"));
    assert.deepEqual(distributed[0], justified[0]);
    assert.deepEqual(distributed[2], justified[2]);
    assert.ok(distributed[1]!.words[1]! - justified[1]!.words[1]! > 150);
  }
});

for (const format of ["docx", "odt"]) it(`preserves distributed paragraph stylesheet definitions in ${format}`, async () => {
  const source = String.raw`{\rtf1{\stylesheet{\s1\qd0 Distributed;}}\s1\qd One two three.}`;
  const bytes = await convert(source, "command", format), parts = readZipArchiveEntries(bytes);
  const root = parseXml(decode(parts.get(format === "docx" ? "word/styles.xml" : "styles.xml")));
  const style = [...elements(root)].find(node => node.localName === "style" && attr(node, format === "docx" ? "styleId" : "name") === "RtfStyle1");
  assert.ok(style);
  if (format === "docx") assert.equal(attr([...elements(style)].find(node => node.localName === "jc"), "val"), "distribute");
  else {
    const properties = style.children.find(node => node.localName === "paragraph-properties");
    assert.equal(attr(properties, "text-align"), "justify");
    assert.equal(attr(properties, "text-align-last"), "justify");
    assert.equal(attr(properties, "justify-single-word"), "false");
  }
});

for (const mode of ["output limit", "cancellation"] as const)
it(`keeps distributed output atomic and releases scratch storage on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  t.after(() => backing.destroy());
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {const result = await backing.read(...args); if (mode === "cancellation") controller.abort(); return result;}
  };
  const input = encode(recorded.cases.find(sample => sample.name === "docx-wrapped-distribute")!.rtf), previous = encode("previous output");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {filesystem: fs, signal: controller.signal,
    limits: mode === "output limit" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write() {}}
  }), error => mode === "cancellation" ? error === controller.signal.reason : error instanceof RangeError);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
});
