import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-list-strike.json" with {type: "json"};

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

function assertStrikePdf(output: Uint8Array, sample: typeof cases[number]) {
  const pdf = PdfDocument.load(output), page = pdf.getPage(0), {glyphs, paths} = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  const origins = glyphs.filter(g => ["1", "2", "F", "S", "A"].includes(g.unicode));
  assert.equal(origins.length, sample.origins.length);
  for (const [index, glyph] of origins.entries()) {
    const expected = sample.origins[index]!;
    assert.equal(glyph.unicode, expected.c);
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.16);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.02);
  }
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("")), ["1.First item.", "2.Second item.", "AFTER."]);
  for (const [index, line] of lines.entries()) {
    const expected = sample.strokes.slice(index * 2, index * 2 + 2);
    const strokes = paths.filter(path => path.segments[0]?.kind === "move" && Math.abs(path.segments[0].y - line[0]!.baselineY) < 5);
    if (index === 2) {assert.equal(strokes.length, 0, "pard reset remains unstruck"); continue;}
    assert.ok(strokes.length > 0, "missing label strike");
    let right = expected[0]!.points[0]!.x;
    for (const stroke of strokes) {
      const [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(start.x - right) < 0.16, "strike covers label and separator without a gap");
      assert.ok(Math.abs(start.y - expected[0]!.points[0]!.y) < 0.02);
      assert.equal(start.y, end.y);
      assert.equal(stroke.strokeWidth, expected[0]!.width);
      assert.deepEqual(stroke.strokeColor, {r: 0, g: 0, b: 0});
      right = end.x;
    }
    assert.ok(Math.abs(right - expected.at(-1)!.points[1]!.x) < 0.16, `strike ends at ${right}`);
    assert.ok(Math.abs(right - line[2]!.matrix[4]) < 0.2, "separator strike reaches the body tab stop");
  }
}

// Recorded with LibreOffice WASM @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0: numbering rPr/strike and
// the active ODT label style retain single strike; body runs equal the default control.
for (const sample of cases) for (const route of [sample.target === "odt" ? "async" : "sync", "file"] as const)
it(`retains RTF list-label strike without changing body formatting (${sample.target}/${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.sha256);
  const output = await convert(sample.rtf, sample.target, route);
  const control = await convert(sample.rtf.replace(String.raw`\f0\strike\fi`, String.raw`\f0\fi`), sample.target, route);
  if (sample.target === "pdf") {
    assertStrikePdf(output, sample);
    assert.deepEqual(PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs,
      PdfDocument.load(control).getPage(0).evaluateDisplayList().glyphs, "decoration leaves body and reset paragraph unchanged");
  } else {
    const parts = readZipArchiveEntries(output), baseline = readZipArchiveEntries(control);
    if (sample.target === "docx") {
      assert.deepEqual(parts.get("word/document.xml"), baseline.get("word/document.xml"));
      const numbering = parseXml(decode(parts.get("word/numbering.xml")));
      const level = [...elements(numbering)].find(n => n.name === "w:lvl")!;
      assert.ok(level.children.find(n => n.name === "w:rPr")?.children.some(n => n.name === "w:strike"));
    } else {
      const root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
      const plain = parseXml(decode(baseline.get("content.xml")), {retainContent: true});
      const all = [...elements(root)], body = all.find(n => n.name === "office:text")!;
      assert.deepEqual(body, [...elements(plain)].find(n => n.name === "office:text"));
      const list = body.children.find(n => n.name === "text:list")!;
      const style = all.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(list, "text:style-name"))!;
      const level = style.children.find(n => n.name === "text:list-level-style-number")!;
      const named = [...all, ...elements(parseXml(decode(parts.get("styles.xml"))))].find(n => n.name === "style:style" && attr(n, "style:name") === attr(level, "text:style-name"));
      const properties = (named ?? level).children.find(n => n.name === "style:text-properties")!;
      assert.ok(properties, "the active list label has text properties");
      assert.equal(attr(properties, "style:text-line-through-style"), "solid");
      assert.equal(attr(properties, "style:text-line-through-type"), "single");
    }
    const files = new Map([[`/input.${sample.target}`, output]]);
    const target = sample.target === "odt" ? "docx" : "pdf";
    const reread = await runSofficeCli(["--convert-to", target, `/input.${sample.target}`], files);
    assert.equal(reread.exitCode, 0, reread.stderr);
    if (sample.target === "odt") {
      assert.ok(decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/numbering.xml")).includes("<w:strike"));
      const rereadPdf = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
      assert.equal(rereadPdf.exitCode, 0, rereadPdf.stderr);
      const {glyphs, paths} = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
      const baselines = [...new Set(glyphs.map(g => g.baselineY))];
      for (const [index, y] of baselines.entries()) {
        const strokes = paths.filter(path => path.segments[0]?.kind === "move" && Math.abs(path.segments[0].y - y) < 5);
        if (index === 2) {assert.equal(strokes.length, 0); continue;}
        assert.ok(strokes.length > 0, "ODT reread retains label strike");
        const line = glyphs.filter(g => g.baselineY === y);
        const points = strokes.flatMap(stroke => stroke.segments.flatMap(segment => "x" in segment ? [segment.x] : []));
        assert.ok(Math.abs(Math.min(...points) - line[0]!.matrix[4]) < 0.16);
        assert.ok(Math.abs(Math.max(...points) - line[2]!.matrix[4]) < 0.2, "ODT separator retains the strike");
      }
    } else {
      assertStrikePdf(files.get("/input.pdf")!, sample);
    }
  }
});

for (const route of ["async", "command"] as const) it(`routes strike list labels through ${route}`, async () => {
  const sample = cases.find(c => c.target === "pdf")!;
  assertStrikePdf(await convert(sample.rtf, "pdf", route), sample);
});

for (const route of ["sync", "file"] as const) it(`keeps strike0 scoped to its list and level (${route})`, async () => {
  const source = String.raw`{\rtf1\dntblnsbdb{\*\listtable{\list{\listlevel\levelnfc0\strike}{\listlevel\levelnfc0\strike\strike0}{\listlevel\levelnfc0}\listid1}{\list{\listlevel\levelnfc0}\listid2}}{\*\listoverridetable{\listoverride\listid1\ls1}{\listoverride\listid2\ls2}}\pard\ls1 Parent\par\pard\ls1\ilvl1 Child\par\pard\ls1\ilvl2 Third\par\pard\ls2 Separate\par\pard AFTER\par}`;
  const {glyphs, paths} = PdfDocument.load(await convert(source, "pdf", route)).getPage(0).evaluateDisplayList();
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 5);
  assert.ok(paths.length > 0);
  for (const path of paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(start.y > lines[0]![0]!.baselineY && start.y < lines[0]![0]!.baselineY + 5);
    assert.ok(end.x <= lines[0]!.find(g => g.unicode === "P")!.matrix[4]);
  }
  const levels = [...elements(parseXml(decode(readZipArchiveEntries(await convert(source, "docx", route)).get("word/numbering.xml"))))].filter(n => n.name === "w:lvl");
  const strike = levels.map(level => [...elements(level)].find(n => n.name === "w:strike"));
  assert.ok(strike[0]);
  assert.equal(attr(strike[1]!, "w:val"), "0");
  assert.deepEqual(strike.slice(2), [undefined, undefined]);
  const reset = source.replace(String.raw`\pard\ls1 Parent`, String.raw`\pard\ls1\strike Body`).replaceAll(String.raw`\pard\ls1\ilvl1 Child`, String.raw`\pard\ls1\ilvl1\strike Child`);
  const painted = PdfDocument.load(await convert(reset, "pdf", route)).getPage(0).evaluateDisplayList();
  const child = painted.glyphs.find(g => g.unicode === "C")!;
  const childStrokes = painted.paths.filter(path => path.segments[0]?.kind === "move" && Math.abs(path.segments[0].y - child.baselineY) < 5);
  assert.ok(childStrokes.length > 0, "strike0 on the label does not reset the body strike");
  assert.ok(childStrokes.every(path => path.segments[0]?.kind === "move" && path.segments[0].x >= child.matrix[4] - 0.16), "body strike does not leak into a strike0 label");
});

for (const failure of ["cancel", "output-limit"] as const) it(`releases bounded strike-list storage and preserves existing output on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = encode(cases.find(c => c.target === "docx")!.rtf), previous = encode("existing document"), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  const write = PagedStorage.prototype.write;
  let serialized = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:abstractNum ") && decode(bytes).includes("<w:strike")) {serialized = true; if (failure === "cancel") controller.abort(reason);}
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
