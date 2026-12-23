import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {describe, it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import dottedCases from "./rtf-character-border-dotted-cases.json" with {type: "json"};

import dashedCases from "./rtf-character-border-dashed-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// The ODT oracle quantizes 1pt to 0.99pt; our writer retains the authored 1pt.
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
        assert.equal(format === "docx" ? attr(props!, "w:sz") : attr(props!, "loext:border"), format === "docx" ? "8" : `${border === "double" ? 3 : 1}pt ${border === "single" ? "solid" : border} #000000`);
        assert.equal(attr(props!, format === "docx" ? "w:space" : "loext:padding"), format === "docx" ? "0" : "0pt");
        if (format === "odt") assert.equal(attr(props!, "loext:border-line-width"), border === "double" ? "1pt 1pt 1pt" : undefined);
      }
    }
    if (node.name === "text:s") return [..." ".repeat(Number(attr(node, "text:c") ?? 1))].map(char => ({char, border}));
    return node.content.flatMap(c => c.kind === "element" ? characters(c, border) : c.kind === "text" && (format === "odt" || node.name === "w:t") ? [...c.text].map(char => ({char, border})) : []);
  }
  return nodes.filter(n => n.name === (format === "docx" ? "w:p" : "text:p")).map(n => characters(n));
}

for (const [style, control, cases] of [["dotted", String.raw`\brdrdot`, dottedCases], ["dashed", String.raw`\brdrdash`, dashedCases]] as const) describe(`${style} character borders`, () => {
  for (const sample of cases) it(`retains recorded ${style} character-border metadata (${sample.format})`, async () => {
    assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
    const expected = sample.paragraphs.map(p => p.segments.flatMap(s => [...s.text].map(char => ({char, border: Object.keys(s.properties).length ? style : undefined}))));
    assert.deepEqual(inspect(await convert(sample.rtf, sample.format, sample.format === "docx" ? "sync" : "async"), sample.format), expected);
  });

  for (const route of ["sync", "file"] as const) for (const sample of cases) it(`paints recorded ${style}-box geometry (${sample.format}, ${route})`, async () => {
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
    assert.equal(display.paths.length, sample.paths.length);
    for (const [i, path] of display.paths.entries()) {
      const expected = sample.paths[i]!;
      assert.equal(path.strokeWidth, expected.width);
      assert.deepEqual(path.strokeColor, expected.color);
      assert.deepEqual(path.dashArray, expected.dash);
      assert.equal(path.dashPhase, expected.phase);
      assert.equal(path.lineCap ?? 0, 0);
      const points = path.segments.flatMap(s => "x" in s ? [[s.x, s.y]] : []);
      assert.equal(points.length, expected.points.length);
      for (const [j, point] of points.entries()) for (const [axis, value] of point.entries())
        assert.ok(Math.abs(value - expected.points[j]![axis]!) < 0.3, `stroke ${i}, point ${j}, axis ${axis}`);
    }
    const solid = PdfDocument.load(await convert(sample.rtf.replace(control, String.raw`\brdrs`), "pdf", route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(display.glyphs, solid.glyphs);
    for (const [i, path] of display.paths.entries()) {
      const {dashArray: ignoredDash, dashPhase: ignoredPhase, lineCap: ignoredCap, ...geometry} = path;
      const {dashArray: ignoredSolidDash, dashPhase: ignoredSolidPhase, lineCap: ignoredSolidCap, ...solidGeometry} = solid.paths[i]!;
      assert.deepEqual(geometry, solidGeometry);
    }
  });

  for (const [format, route] of [["docx", "command"], ["odt", "file"]] as const) it(`changes only the character-border style (${route})`, async () => {
    const sample = cases.find(c => c.format === format)!;
    const output = await convert(sample.rtf, format, route);
    assert.equal(inspect(output, format)[0]!.filter(c => c.border === style).map(c => c.char).join(""), "boxed");
    const patterned = readZipArchiveEntries(output);
    const single = readZipArchiveEntries(await convert(sample.rtf.replace(control, String.raw`\brdrs`), format, route));
    const part = format === "docx" ? "word/document.xml" : "content.xml";
    assert.deepEqual([...patterned.keys()], [...single.keys()]);
    for (const [name, bytes] of patterned) if (name !== part) assert.deepEqual(bytes, single.get(name), name);
    function canonical(node: XmlElement): unknown {
      return {name: node.name, attributes: node.attributes.map(a => ({name: a.name,
        value: node.name === "w:bdr" && a.name === "w:val" ? "single" : a.name === "loext:border" ? "1pt solid #000000" : a.value})),
      content: node.content.map(c => c.kind === "element" ? canonical(c) : c)};
    }
    assert.deepEqual(canonical(parseXml(decode(patterned.get(part)), {retainContent: true})), canonical(parseXml(decode(single.get(part)), {retainContent: true})));
  });

  it(`keeps ${style} boxes after an editable DOCX round trip`, async () => {
    const sample = cases.find(c => c.format === "docx")!;
    const input = await convert(sample.rtf, sample.format, "async"), original = input.slice();
    const files = new Map([[`/input.${sample.format}`, input]]);
    const result = await runSofficeCli(["--convert-to", "pdf", `/input.${sample.format}`], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get(`/input.${sample.format}`), original);
    const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.filter(g => g.unicode.trim()).map(g => g.unicode).join(""), sample.glyphs.map(g => g.text).join(""));
    assert.deepEqual(display.paths.map(p => [p.strokeWidth, p.dashArray, p.dashPhase]), sample.paths.map(p => [p.width, p.dash, p.phase]));
  });

  const document = (body: string) => String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\f0\fs22 ${body}}`;
  for (const route of ["sync", "file"] as const) it(`preserves inherited mutations, fresh groups and resets (${route})`, async () => {
    const source = document(String.raw`U{\chbrdr${control}\brdrw20 A{\brdrs B}C${control} D{\chbrdr\brdrs E}F\pard G\plain H}I`);
    assert.deepEqual(inspect(await convert(source, "docx", route), "docx"), [[..."UABCDEFGHI"].map((char, i) => ({char,
      border: [undefined, style, "single", "single", style, "single", style, style, undefined, undefined][i]}))]);
    for (const body of ["Plain", String.raw`${control} Plain`, String.raw`{\chbrdr${control}\brdrnone Plain}`])
      assert.deepEqual(inspect(await convert(document(body), "docx", route), "docx"), [[..."Plain"].map(char => ({char, border: undefined}))]);
  });

  it(`restores ${style} style after spilled groups and keeps unrelated formatting`, async () => {
    const source = document(String.raw`{\chbrdr${control}\brdrw20 A${"{".repeat(260)}\chbrdr\brdrs B${"}".repeat(260)}{\*\unknown\brdrs HIDDEN}\b\i C}D`);
    const output = await convert(source, "docx", "file");
    assert.deepEqual(inspect(output, "docx"), [[..."ABCD"].map((char, i) => ({char, border: [style, "single", style, undefined][i]}))]);
    const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")), {retainContent: true}))];
    const run = nodes.find(n => n.name === "w:r" && n.children.some(c => c.name === "w:t" && c.content.some(t => t.kind === "text" && t.text === "C")))!;
    assert.ok([...elements(run)].some(n => n.name === "w:b"));
    assert.ok([...elements(run)].some(n => n.name === "w:i"));
  });

  it(`switches between double, ${style} and solid without changing width, padding or color`, async () => {
    const source = document(String.raw`{\colortbl;\red30\green80\blue180;}{\chbrdr\brdrdb\brdrw60\brsp40\brdrcf1 A${control} B${control} C\brdrs D${control}\brdrw20 E\brdrdb F${control} G\brdrnone H${control} I}J`);
    const output = await convert(source, "docx", "sync");
    const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")), {retainContent: true}))];
    assert.deepEqual(nodes.filter(n => n.name === "w:bdr").map(n => [attr(n, "w:val"), attr(n, "w:sz"), attr(n, "w:space"), attr(n, "w:color")]), [
      ["double", "24", "2", "1e50b4"], [style, "24", "2", "1e50b4"], ["single", "24", "2", "1e50b4"],
      [style, "8", "2", "1e50b4"], ["double", "8", "2", "1e50b4"], [style, "8", "2", "1e50b4"],
      ["none", undefined, undefined, undefined], [style, "8", "0", "000000"]
    ]);
  });

  for (const failure of ["output", "cancel"] as const) it(`keeps ${style}-border output atomic on ${failure}`, async () => {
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
});
