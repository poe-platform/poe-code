import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-character-scale-cases.json" with {type: "json"};

type Format = "docx" | "odt" | "pdf" | "txt";
type Route = "command" | "file" | "async" | "sync";
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}

async function convert(source: string, format: Format, route: Route) {
  const input = encode(source), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", format, "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.rtf"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    if (route === "sync" || route === "async") {
      assert.deepEqual([...files.keys()].sort(), [`/input.${format}`, "/input.rtf"].sort());
      return files.get(`/input.${format}`)!;
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

function inspect(bytes: Uint8Array, format: "docx" | "odt") {
  const root = parseXml(decode(readZipArchiveEntries(bytes).get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  if (format === "docx") return [...elements(root)].filter(n => n.name === "w:p").map(p => [...elements(p)].filter(n => n.name === "w:r").flatMap(run => {
    const properties = run.children.find(n => n.name === "w:rPr")?.children ?? [];
    const scale = attr(properties.find(n => n.name === "w:w"), "w:val");
    const spacing = attr(properties.find(n => n.name === "w:spacing"), "w:val");
    return [...elements(run)].filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, scale: scale === undefined ? null : Number(scale), spacing: Number(spacing ?? 0)})));
  }));
  const styles = new Map([...elements(root)].filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const read = (node: XmlElement, inherited: number | null = null, tracking = 0): {text: string; scale: number | null; spacing: number}[] => {
    const style = styles.get(attr(node, "text:style-name"))?.children.find(n => n.name === "style:text-properties");
    const percent = attr(style, "style:text-scale"), letterSpacing = attr(style, "fo:letter-spacing");
    const scale = percent === undefined ? inherited : Number(percent.slice(0, -1));
    const spacing = letterSpacing === undefined ? tracking : letterSpacing === "normal" ? 0 : Number.parseFloat(letterSpacing) * (letterSpacing.endsWith("in") ? 1440 : 20);
    if (node.name === "text:s") return [..." ".repeat(Number(attr(node, "text:c") ?? 1))].map(text => ({text, scale, spacing}));
    return node.content.flatMap(c => c.kind === "element" ? read(c, scale, spacing) : c.kind === "text" ? [...c.text].map(text => ({text, scale, spacing})) : []);
  };
  return [...elements(root)].filter(n => n.name === "text:p").map(n => read(n));
}

function check(bytes: Uint8Array, format: Format, sample: typeof recorded.cases[number]) {
  const expected = sample.runs.flatMap(run => [...run.text].map(text => ({text, scale: run.scale, spacing: run.spacing ?? 0})));
  if (format === "docx" || format === "odt") {
    const actual = inspect(bytes, format);
    assert.deepEqual(actual.map(p => p.map(c => c.text).join("")), sample.paragraphs);
    assert.deepEqual(actual.flat().map(({text, scale}) => ({text, scale})), expected.map(({text, scale}) => ({text, scale})));
    actual.flat().forEach((c, i) => assert.ok(Math.abs(c.spacing - expected[i]!.spacing) < 0.2, `independent spacing at ${i}`));
  } else if (format === "txt") assert.equal(decode(bytes).trimEnd(), sample.paragraphs.join("\n"));
  else {
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const lines: {y: number; text: string}[] = [];
    for (const glyph of glyphs) {
      if (lines.at(-1)?.y !== glyph.baselineY) lines.push({y: glyph.baselineY, text: ""});
      lines.at(-1)!.text += glyph.unicode;
      assert.ok(Math.abs(glyph.fontSize / glyph.matrix[0] * glyph.matrix[3] - 12) < 0.001, "horizontal scaling keeps the original point size");
    }
    assert.deepEqual(lines.map(l => l.text.trimEnd()), sample.pdfLines.map(l => l.trimEnd()));
    if (sample.pdfX.length) glyphs.forEach((g, i) => {
      assert.ok(Math.abs(g.matrix[0] / g.matrix[3] - (expected[i]!.scale ?? 100) / 100) < 0.001, `horizontal glyph scale at ${i}`);
      // Blank paint origins vary between consumers; visible glyph origins and all source spaces must agree.
      if (g.unicode !== " ") assert.ok(Math.abs(g.matrix[4] - glyphs[0]!.matrix[4] - sample.pdfX[i]!) < 0.15, `reference x for glyph ${i}`);
    });
  }
}

// Recorded reference matrix once for each retained/synchronous implementation.
for (const route of ["command", "sync"] as const) for (const sample of recorded.cases)
for (const format of (route === "command" ? ["docx", "odt", "pdf", "txt"] : ["docx", "pdf", "txt"]) as Format[]) {
  const source = sample.sources[format];
  if (source === undefined) continue;
  it(`retains RTF horizontal scaling: ${sample.name} to ${format} (${route})`, async () => {
    check(await convert(source, format, route), format, sample);
  });
}
for (const route of ["file", "async"] as const) it(`exposes nested horizontal scaling through ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === "scale-nested-off")!;
  check(await convert(sample.sources.docx, "docx", route), "docx", sample);
});

for (const route of ["command", "sync"] as const)
it(`keeps horizontal scaling scoped across deep groups and paged Unicode text (${route})`, async () => {
  const text = "é界😀".repeat(600), depth = 260;
  const source = String.raw`{\rtf1\ansi\uc1 A{\charscalex150 ` + "{".repeat(depth) + String.raw`\u233?\u30028?\u-10179?\u-8704?`.repeat(600)
    + "}".repeat(depth) + String.raw`{\charscalex100 B}C{\plain D}E{\*\unknown\charscalex75 HIDDEN}}F\par G}`;
  const actual = inspect(await convert(source, "docx", route), "docx");
  assert.deepEqual(actual.map(p => p.map(c => c.text).join("")), [`A${text}BCDEF`, "G"]);
  assert.deepEqual(actual.flat().map(c => c.scale), [null, ...[...text].map(() => 150), 100, 150, null, 150, null, null]);
});

for (const format of ["docx", "odt", "pdf"] as const) for (const mode of ["output-limit", "cancel"] as const)
it(`keeps horizontal scaling conversion atomic on ${format} ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous output"), scratch = new Set<unknown>();
  t.after(() => backing.destroy());
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {
      const result = await backing.read(...args);
      if (mode === "cancel") controller.abort();
      return result;
    }
  };
  const source = encode(recorded.cases.find(c => c.name === "scale-nested-off")!.sources[format]);
  await writeFuseFile(fs, "/input.rtf", source); await writeFuseFile(fs, `/input.${format}`, previous);
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, ...sinks}), error => mode === "cancel" ? error === controller.signal.reason : error instanceof RangeError);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), source);
  assert.deepEqual(await readFuseFile(backing, `/input.${format}`), previous);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
});
