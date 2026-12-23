import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-character-border-double-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// The ODT oracle stores 3pt double with three 0.0138in components; our writer
// expresses the equivalent component widths in points, as for DOCX input.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
async function convert(source: string, format: string, route: "sync" | "async" | "command" | "file") {
  const input = encode(source), original = input.slice(), args = ["--convert-to", format, "/input.rtf"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get(`/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array, format: string) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  function characters(node: XmlElement, border?: string): {char: string; border: string | undefined}[] {
    const props = format === "docx" ? node.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:bdr") : styles.get(attr(node, "text:style-name"))?.children.find(n => n.name === "style:text-properties");
    const value = props && attr(props, format === "docx" ? "w:val" : "loext:border");
    if (value) {
      border = value === "none" ? undefined : format === "docx" ? value : value.split(" ")[1] === "solid" ? "single" : value.split(" ")[1];
      if (border) {
        assert.equal(format === "docx" ? attr(props!, "w:sz") : attr(props!, "loext:border"), format === "docx" ? "8" : `${border === "double" ? 3 : 1}pt ${border === "double" ? "double" : "solid"} #000000`);
        assert.equal(attr(props!, format === "docx" ? "w:space" : "loext:padding"), format === "docx" ? "0" : "0pt");
        if (format === "odt") assert.equal(attr(props!, "loext:border-line-width"), border === "double" ? "1pt 1pt 1pt" : undefined);
      }
    }
    if (node.name === "text:s") return [..." ".repeat(Number(attr(node, "text:c") ?? 1))].map(char => ({char, border}));
    return node.content.flatMap(c => c.kind === "element" ? characters(c, border) : c.kind === "text" && (format === "odt" || node.name === "w:t") ? [...c.text].map(char => ({char, border})) : []);
  }
  return nodes.filter(n => n.name === (format === "docx" ? "w:p" : "text:p")).map(n => characters(n));
}

for (const sample of cases) it(`retains recorded double character-border metadata (${sample.format})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  const expected = sample.paragraphs.map(p => p.segments.flatMap(s => [...s.text].map(char => ({char, border: Object.keys(s.properties).length ? "double" : undefined}))));
  assert.deepEqual(inspect(await convert(sample.rtf, sample.format, sample.format === "docx" ? "sync" : "async"), sample.format), expected);
});

for (const route of ["sync", "file"] as const) for (const sample of cases) it(`paints recorded double-box geometry (${sample.format}, ${route})`, async () => {
  const pdf = PdfDocument.load(await convert(sample.rtf, "pdf", route));
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList(), glyphs = display.glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g.text).join(""));
  for (const [i, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[i]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.3, `glyph ${i} x`);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.06, `glyph ${i} y`);
    assert.equal(glyph.fontSize, expected.size);
  }
  assert.equal(display.paths.length, 8);
  for (const [i, path] of display.paths.entries()) {
    // Writer paints both bands of each edge together; our renderer paints each box.
    const expected = sample.paths[(i % 4) * 2 + Math.floor(i / 4)]!;
    assert.equal(path.strokeWidth, expected.width);
    assert.deepEqual(path.strokeColor, expected.color);
    const points = path.segments.flatMap(s => "x" in s ? [[s.x, s.y]] : []);
    assert.equal(points.length, expected.points.length);
    for (const [j, point] of points.entries()) for (const [axis, value] of point.entries())
      assert.ok(Math.abs(value - expected.points[j]![axis]!) < 0.3, `stroke ${i}, point ${j}, axis ${axis}`);
  }
});

for (const [format, route] of [["docx", "command"], ["odt", "file"]] as const) it(`restores single borders without changing other package content (${route})`, async () => {
  const sample = cases.find(c => c.format === format)!;
  const output = await convert(sample.rtf, format, route);
  assert.equal(inspect(output, format)[0]!.filter(c => c.border === "double").map(c => c.char).join(""), "boxed");
  const double = readZipArchiveEntries(output);
  const single = readZipArchiveEntries(await convert(sample.rtf.replace(String.raw`\brdrdb`, String.raw`\brdrdb\brdrs`), format, route));
  const part = format === "docx" ? "word/document.xml" : "content.xml";
  assert.deepEqual([...double.keys()], [...single.keys()]);
  for (const [name, bytes] of double) if (name !== part) assert.deepEqual(bytes, single.get(name), name);
  function canonical(node: XmlElement): unknown {
    return {name: node.name, attributes: node.attributes.filter(a => a.name !== "loext:border-line-width").map(a => ({name: a.name,
      value: node.name === "w:bdr" && a.name === "w:val" ? "single" : a.name === "loext:border" ? "1pt solid #000000" : a.value})),
    content: node.content.map(c => c.kind === "element" ? canonical(c) : c)};
  }
  assert.deepEqual(canonical(parseXml(decode(double.get(part)), {retainContent: true})), canonical(parseXml(decode(single.get(part)), {retainContent: true})));
  const reset = await convert(sample.rtf.replace(String.raw`\brdrdb`, String.raw`\brdrdb\brdrs`), "pdf", route);
  const baseline = await convert(sample.rtf.replace(String.raw`\brdrdb`, String.raw`\brdrs`), "pdf", route);
  assert.deepEqual(PdfDocument.load(reset).getPage(0).evaluateDisplayList(), PdfDocument.load(baseline).getPage(0).evaluateDisplayList());
});

const document = (body: string) => String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\f0\fs22 ${body}}`;
for (const route of ["sync", "file"] as const) it(`preserves border identity, resets and fresh groups (${route})`, async () => {
  const source = document(String.raw`U{\chbrdr\brdrdb\brdrw20 A{\brdrs B}C\brdrdb D{\chbrdr\brdrs E}F\pard G\plain H}I`);
  const actual = inspect(await convert(source, "docx", route), "docx");
  assert.deepEqual(actual, [[..."UABCDEFGHI"].map((char, i) => ({char, border: [undefined, "double", "single", "single", "double", "single", "double", "double", undefined, undefined][i]}))]);
  const plain = inspect(await convert(document("Plain"), "docx", route), "docx");
  assert.deepEqual(plain, [[..."Plain"].map(char => ({char, border: undefined}))]);
});

it("retains double style after spilled groups and preserves unrelated formatting", async () => {
  const source = document(String.raw`{\chbrdr\brdrdb\brdrw20 A${"{".repeat(260)}\chbrdr\brdrs B${"}".repeat(260)}\b\i C}D`);
  const output = await convert(source, "docx", "file");
  assert.deepEqual(inspect(output, "docx"), [[..."ABCD"].map((char, i) => ({char, border: ["double", "single", "double", undefined][i]}))]);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")), {retainContent: true}))];
  const run = nodes.find(n => n.name === "w:r" && n.children.some(c => c.name === "w:t" && c.content.some(t => t.kind === "text" && t.text === "C")))!;
  assert.ok([...elements(run)].some(n => n.name === "w:b"));
  assert.ok([...elements(run)].some(n => n.name === "w:i"));
});

it("changes style without compounding widths or losing color, padding and explicit resets", async () => {
  const source = document(String.raw`{\colortbl;\red30\green80\blue180;}{\chbrdr\brdrs\brdrw60\brsp40\brdrcf1 A\brdrdb B\brdrdb C\brdrs D\brdrdb\brdrw20 E\brdrnone F\brdrdb G}H`);
  const output = await convert(source, "docx", "sync");
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")), {retainContent: true}))];
  const borders = nodes.filter(n => n.name === "w:bdr");
  assert.deepEqual(borders.map(n => [attr(n, "w:val"), attr(n, "w:sz"), attr(n, "w:space"), attr(n, "w:color")]), [
    ["single", "24", "2", "1e50b4"], ["double", "24", "2", "1e50b4"], ["single", "24", "2", "1e50b4"],
    ["double", "8", "2", "1e50b4"], ["none", undefined, undefined, undefined], ["double", "8", "0", "000000"]
  ]);
});

it("joins both double-border bands across shaped formatting portions", async () => {
  const source = document(String.raw`\kerning1 {\chbrdr\brdrdb office{\b B}C}`);
  const display = PdfDocument.load(await convert(source, "pdf", "sync")).getPage(0).evaluateDisplayList();
  const lines = display.paths.map(p => p.segments.flatMap(s => "x" in s ? [{x: s.x, y: s.y}] : []));
  assert.equal(lines.filter(p => p[0]!.x === p[1]!.x).length, 4, "only the two exterior vertical bands on each side");
  const horizontal = lines.filter(p => p[0]!.y === p[1]!.y);
  const rows = new Map<number, number[][]>();
  for (const line of horizontal) {
    const y = line[0]!.y, spans = rows.get(y) ?? [];
    spans.push(line.map(p => p.x).sort((a, b) => a - b)); rows.set(y, spans);
  }
  assert.equal(rows.size, 4, "both top and bottom strokes remain continuous");
  for (const spans of rows.values()) {
    spans.sort((a, b) => a[0]! - b[0]!);
    for (let i = 1; i < spans.length; i++) assert.ok(Math.abs(spans[i]![0]! - spans[i - 1]![1]!) < 0.06, "no gap at a formatting boundary");
  }
});

it("keeps joined double-border sides open when shaped font sizes differ", async () => {
  const source = document(String.raw`\kerning1 {\chbrdr\brdrdb office{\fs30 B}C}`);
  const display = PdfDocument.load(await convert(source, "pdf", "sync")).getPage(0).evaluateDisplayList();
  const vertical = display.paths.filter(p => {
    const points = p.segments.flatMap(s => "x" in s ? [s.x] : []);
    return points[0] === points[1];
  });
  assert.equal(vertical.length, 4, "font changes do not close either band inside the box");
});

for (const failure of ["output", "cancel"] as const) it(`keeps double-border output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = encode(cases[0]!.rtf), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {
      filesystem: {...fs, async publish(...args) {if (failure === "cancel") controller.abort(); return fs.publish!(...args);}}, signal: controller.signal,
      limits: failure === "output" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancel" ? {name: "AbortError"} : /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await fs.destroy();}
});
