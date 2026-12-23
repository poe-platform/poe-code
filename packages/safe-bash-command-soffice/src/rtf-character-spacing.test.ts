import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-character-spacing-cases.json" with {type: "json"};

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
    const value = attr(run.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:spacing"), "w:val");
    return [...elements(run)].filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, spacing: value === undefined ? null : Number(value) / 20})));
  }));
  const styles = new Map([...elements(root)].filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const read = (node: XmlElement, inherited: number | null = null): {text: string; spacing: number | null}[] => {
    const style = styles.get(attr(node, "text:style-name"));
    const value = attr(style?.children.find(n => n.name === "style:text-properties"), "fo:letter-spacing");
    const spacing = value === undefined ? inherited : value === "normal" ? 0 : parseFloat(value) * (value.endsWith("in") ? 72 : 1);
    if (node.name === "text:s") return [..." ".repeat(Number(attr(node, "text:c") ?? 1))].map(text => ({text, spacing}));
    return node.content.flatMap(c => c.kind === "element" ? read(c, spacing) : c.kind === "text" ? [...c.text].map(text => ({text, spacing})) : []);
  };
  return [...elements(root)].filter(n => n.name === "text:p").map(n => read(n));
}

function check(bytes: Uint8Array, format: Format, sample: typeof recorded.cases[number]) {
  const expected = sample.runs.flatMap(run => [...run.text].map(text => ({text, spacing: run.spacing})));
  if (format === "docx" || format === "odt") {
    const actual = inspect(bytes, format);
    assert.deepEqual(actual.map(p => p.map(c => c.text).join("")), sample.paragraphs);
    for (const [i, char] of actual.flat().entries()) {
      assert.equal(char.text, expected[i]!.text);
      if (expected[i]!.spacing === null) assert.equal(char.spacing, null);
      else {assert.notEqual(char.spacing, null); assert.ok(Math.abs(char.spacing! - expected[i]!.spacing!) < 0.02, `spacing of character ${i}: ${char.spacing}`);}
    }
  } else if (format === "txt") assert.equal(decode(bytes).trimEnd(), sample.paragraphs.join("\n"));
  else {
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
    assert.equal(lines.length, sample.pdfLines.length);
    for (const [lineIndex, line] of lines.entries()) {
      const reference = sample.pdfLines[lineIndex]!;
      assert.equal(line.map(g => g.unicode).join("").trimEnd(), reference.text.trimEnd(), "visible line content; wrapped trailing blanks need not be painted");
      for (const [i, glyph] of line.entries()) {
        // Blank paint origins can differ; visible glyph origins and wrapping must agree.
        if (glyph.unicode !== " ") assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - reference.x[i]!) < 0.2, `line ${lineIndex} glyph ${i}: ${glyph.matrix[4] - glyphs[0]!.matrix[4]} versus ${reference.x[i]}`);
        assert.ok(Math.abs(glyphs[0]!.baselineY - glyph.baselineY - reference.y) < 0.02);
      }
    }
  }
}

for (const route of ["command", "sync"] as const) for (const format of (route === "command" ? ["docx", "odt", "pdf", "txt"] : ["docx", "pdf", "txt"]) as Format[]) for (const sample of recorded.cases)
it(`retains signed RTF character spacing: ${sample.name} to ${format} (${route})`, async () => {
  check(await convert(sample.sources[format === "txt" ? "pdf" : format], format, route), format, sample);
});

for (const route of ["file", "async"] as const) for (const format of ["docx", "odt", "pdf"] as const)
it(`restores RTF character spacing through the ${route} ${format} wrapper`, async () => {
  const sample = recorded.cases.find(c => c.name === "spacing-nested-off")!;
  check(await convert(sample.sources[format], format, route), format, sample);
});

for (const format of ["docx", "odt", "pdf"] as const) for (const mode of ["output-limit", "cancel"] as const)
it(`keeps character spacing conversion atomic on ${format} ${mode}`, async t => {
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
  const source = encode(recorded.cases.find(c => c.name === "spacing-nested-off")!.sources[format]);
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

for (const route of ["command", "sync"] as const)
it(`retains signed spacing through deep groups and paged Unicode text (${route})`, async () => {
  const text = "é界😀".repeat(600), depth = 40;
  const source = String.raw`{\rtf1\ansi\uc1 A{\expnd-4 ` + "{".repeat(depth) + String.raw`\u233?\u30028?\u-10179?\u-8704?`.repeat(600)
    + "}".repeat(depth) + String.raw`{\expndtw0 B}C{\plain D}E{\*\unknown\expndtw40 HIDDEN}}F\par G}`;
  const actual = inspect(await convert(source, "docx", route), "docx");
  assert.deepEqual(actual.map(p => p.map(c => c.text).join("")), [`A${text}BCDEF`, "G"]);
  assert.deepEqual(actual.flat().map(c => c.spacing), [null, ...[...text].map(() => -1), 0, -1, null, -1, null, null]);
});

for (const control of ["expndtw2147483648", "expndtw-2147483649", "expnd429496730", "expndtw9007199254740992"])
it(`rejects unrepresentable RTF spacing atomically: ${control}`, async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const source = encode(`{\\rtf1 Before{\\${control} Sample} after.}`), previous = encode("previous output");
  await writeFuseFile(fs, "/input.rtf", source); await writeFuseFile(fs, "/input.docx", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, ...sinks}), /Invalid RTF character spacing/);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), source);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
});
