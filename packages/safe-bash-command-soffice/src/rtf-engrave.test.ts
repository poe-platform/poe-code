import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-engrave-cases.json" with {type: "json"};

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
    const toggle = (name: string) => {const p = properties.find(n => n.name === name); return p ? !["0", "false", "off"].includes(attr(p, "w:val") ?? "") : null;};
    const imprint = toggle("w:imprint"), emboss = toggle("w:emboss");
    assert.notEqual(emboss, true, "EMBO must stay ignored");
    if (imprint === false) assert.equal(emboss, false, "explicit relief none resets both modes");
    return [...elements(run)].filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, imprint})));
  }));
  const styles = new Map([...elements(root)].filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const read = (node: XmlElement, inherited: boolean | null = null): {text: string; imprint: boolean | null}[] => {
    const style = styles.get(attr(node, "text:style-name"));
    const relief = attr(style?.children.find(n => n.name === "style:text-properties"), "style:font-relief");
    assert.notEqual(relief, "embossed");
    const imprint = relief === undefined ? inherited : relief === "engraved";
    if (node.name === "text:s") return [..." ".repeat(Number(attr(node, "text:c") ?? 1))].map(text => ({text, imprint}));
    return node.content.flatMap(c => c.kind === "element" ? read(c, imprint) : c.kind === "text" ? [...c.text].map(text => ({text, imprint})) : []);
  };
  return [...elements(root)].filter(n => n.name === "text:p").map(n => read(n));
}

function check(bytes: Uint8Array, format: Format, sample: typeof recorded.cases[number]) {
  const expected = sample.runs.flatMap(run => [...run.text].map(text => ({text, imprint: run.imprint})));
  if (format === "docx" || format === "odt") {
    const actual = inspect(bytes, format);
    assert.deepEqual(actual.map(p => p.map(c => c.text).join("")), sample.paragraphs);
    assert.deepEqual(actual.flat(), expected);
  } else if (format === "txt") assert.equal(decode(bytes).trimEnd(), sample.paragraphs.join("\n"));
  else {
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList(), foreground = display.glyphs.filter(g => g.actualText !== ""), relief = display.glyphs.filter(g => g.actualText === "");
    assert.equal(foreground.map(g => g.unicode).join(""), sample.paragraphs.join(""));
    assert.equal(display.paths.length, 0);
    const engraved = foreground.filter((g, i) => expected[i]!.imprint && g.unicode !== " ");
    assert.equal(relief.length, engraved.length);
    for (const [i, glyph] of foreground.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - foreground[0]!.matrix[4] - sample.pdfX[i]!) < 0.15, `reference x for glyph ${i}`);
      const paragraph = i < sample.paragraphs[0]!.length ? 0 : 1;
      assert.ok(Math.abs(glyph.baselineY - foreground[0]!.baselineY - sample.pdfY[paragraph]!) < 0.001, `reference baseline for glyph ${i}`);
      if (glyph.unicode === " ") continue;
      const color = expected[i]!.imprint ? 1 : 0;
      assert.deepEqual(glyph.color, {r: color, g: color, b: color});
    }
    // Recorded Writer engraving paints black 0.3pt up/left of white glyphs.
    // The duplicate paint is an artifact, never another copy of stored text.
    for (const [i, glyph] of relief.entries()) {
      const source = engraved[i]!;
      assert.equal(glyph.unicode, source.unicode);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      assert.equal(glyph.fontName, source.fontName);
      assert.equal(glyph.fontSize, source.fontSize);
      assert.ok(Math.abs(glyph.matrix[4] - source.matrix[4] + 0.3) < 0.001);
      assert.ok(Math.abs(glyph.baselineY - source.baselineY - 0.3) < 0.001);
      assert.ok(display.operations!.findIndex(op => op.value === glyph) < display.operations!.findIndex(op => op.value === source));
    }
  }
}

// Each distinct retained/synchronous consumer gets the recorded property matrix.
// Sources and character states come from converter 2.7.2 WASM exports, not a live oracle.
for (const route of ["command", "sync"] as const) for (const format of (route === "command" ? ["docx", "odt", "pdf", "txt"] : ["docx", "pdf", "txt"]) as Format[]) for (const sample of recorded.cases)
it(`retains scoped RTF engraving: ${sample.name} to ${format} (${route})`, async () => {
  check(await convert(sample.sources[format], format, route), format, sample);
});

for (const route of ["file", "async"] as const) for (const format of ["docx", "odt", "pdf"] as const)
it(`restores RTF engraving through the ${route} ${format} wrapper`, async () => {
  const sample = recorded.cases.find(c => c.name === "engrave-nested-off")!;
  check(await convert(sample.sources[format], format, route), format, sample);
});

for (const route of ["command", "sync"] as const)
it(`keeps engraving scoped across deep groups and paged Unicode text (${route})`, async () => {
  const text = "é界😀".repeat(600), depth = 40;
  const source = String.raw`{\rtf1\ansi\uc1 A{\impr1 ` + "{".repeat(depth) + String.raw`\u233?\u30028?\u-10179?\u-8704?`.repeat(600)
    + "}".repeat(depth) + String.raw`{\impr0 B}C{\plain D}E{\*\unknown\impr0 HIDDEN}}F\par G}`;
  const actual = inspect(await convert(source, "docx", route), "docx");
  assert.deepEqual(actual.map(p => p.map(c => c.text).join("")), [`A${text}BCDEF`, "G"]);
  assert.deepEqual(actual.flat().map(c => c.imprint), [null, ...[...text].map(() => true), false, true, null, true, null, null]);
});

for (const format of ["docx", "odt", "pdf"] as const) for (const mode of ["output-limit", "cancel"] as const)
it(`keeps engraving conversion atomic on ${format} ${mode}`, async t => {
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
  const source = encode(recorded.cases.find(c => c.name === "engrave-nested-off")!.sources[format]);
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
