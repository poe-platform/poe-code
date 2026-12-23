import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-complex-font-cases.json" with {type: "json"};

type Format = "docx" | "odt" | "pdf";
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
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    if (route === "sync" || route === "async") return files.get(`/input.${format}`)!;
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
function families(bytes: Uint8Array, format: "docx" | "odt") {
  const parts = readZipArchiveEntries(bytes);
  const root = parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  if (format === "docx") return [...elements(root)].filter(n => n.name === "w:r").flatMap(run => {
    const font = run.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:rFonts");
    return [...elements(run)].filter(n => n.name === "w:t").flatMap(n => [...n.text].map(c => ({c, family: attr(font, "w:cs"), western: attr(font, "w:ascii") ?? "Calibri"})));
  });
  const styles = new Map([...elements(root)].filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n.children.find(n => n.name === "style:text-properties")]));
  const faces = new Map([...elements(root)].filter(n => n.name === "style:font-face").map(n => [attr(n, "style:name"), attr(n, "svg:font-family")]));
  const result: {c: string; family: string | undefined; western: string | undefined}[] = [];
  function visit(n: XmlElement, family?: string, western?: string) {
    const properties = styles.get(attr(n, "text:style-name"));
    family = attr(properties, "style:font-family-complex") ?? faces.get(attr(properties, "style:font-name-complex")) ?? family;
    western = attr(properties, "fo:font-family") ?? western;
    for (const child of n.content) {
      if (child.kind === "text") result.push(...[...child.text].map(c => ({c, family, western})));
      else if (child.kind === "element") {
        if (child.name === "text:s") result.push(...Array.from({length: Number(attr(child, "text:c") ?? 1)}, () => ({c: " ", family, western})));
        else visit(child, family, western);
      }
    }
  }
  for (const p of [...elements(root)].filter(n => n.name === "text:p")) visit(p);
  return result;
}
function check(bytes: Uint8Array, format: Format, sample: typeof recorded.cases[number]) {
  if (format === "pdf") {
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    const glyphs = [...pdf.getPage(0).evaluateDisplayList().glyphs].sort((a,b) => Math.round(b.baselineY * 10) - Math.round(a.baselineY * 10) || a.matrix[4] - b.matrix[4]);
    assert.deepEqual(glyphs.map(g => g.unicode), sample.pdf.map(g => g.c));
    assert.deepEqual(glyphs.map(g => g.fontName.split("+").at(-1)?.replaceAll("-", "")), sample.pdf.map(g => g.font.replaceAll("-", "")));
    // Exact font faces cover family selection; existing layout rounding is under one point.
    // Combined also changes CTL size, which is outside this font-family regression.
    if (sample.name !== "combined") for (let i = 0; i < glyphs.length; i++)
      assert.ok(Math.abs(glyphs[i]!.matrix[4] - sample.pdf[i]!.x) < 1, `${sample.name} glyph ${i}: ${glyphs[i]!.matrix[4]} vs ${sample.pdf[i]!.x}`);
    return;
  }
  const actual = families(bytes, format);
  const expected = sample.runs.flatMap(run => [...run.text].map(c => ({c, family: format === "odt" && run.family === "Calibri" ? "Times New Roman" : run.family})));
  assert.deepEqual(actual.map(g => g.c), expected.map(g => g.c));
  assert.deepEqual(actual.map(g => g.family), expected.map(g => g.family));
  assert.ok(actual.every(g => g.western === (format === "docx" ? "Calibri" : "Times New Roman")), "Western font stays independent");
}
for (const route of ["command", "sync"] as const) for (const sample of recorded.cases)
for (const format of (route === "command" ? ["docx", "odt", "pdf"] : ["docx", "pdf"]) as Format[])
it(`retains independent RTF complex fonts: ${sample.name} to ${format} (${route})`, async () => {
  check(await convert(sample.sources[format], format, route), format, sample);
});
for (const route of ["file", "async"] as const) it(`exposes complex fonts through ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === "font-nested")!;
  check(await convert(sample.sources.docx, "docx", route), "docx", sample);
});
for (const format of ["docx", "odt", "pdf"] as const) for (const mode of ["output-limit", "cancel"] as const)
it(`cleans up complex-font conversion on ${format} ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous output"), scratch = new Set<unknown>();
  t.after(() => backing.destroy());
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {const result = await backing.read(...args); if (mode === "cancel") controller.abort(); return result;}
  };
  const input = encode(recorded.cases.find(c => c.name === "font-nested")!.sources[format]);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, `/input.${format}`, previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, ...sinks}), error => mode === "cancel" ? error === controller.signal.reason : error instanceof RangeError);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(backing, `/input.${format}`), previous);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
});

for (const route of ["command", "sync"] as const) it(`restores complex font and selector across paged groups (${route})`, async () => {
  const depth = 260, repeated = "א😀".repeat(600);
  const source = String.raw`{\rtf1\ansi\uc1\deff0{\fonttbl{\f0 Times New Roman;}{\f1 Arial;}{\f2 DejaVu Sans;}}\f0\rtlch\af1\ltrch A`
    + "{".repeat(depth) + String.raw`\rtlch\f2\ltrch ` + String.raw`\u1488?\u-10179?\u-8704?`.repeat(600) + "}".repeat(depth)
    + String.raw`{\*\unknown\rtlch\f2 HIDDEN}B{\plain C}D\par\pard E}`;
  const actual = families(await convert(source, "docx", route), "docx");
  assert.equal(actual.map(g => g.c).join(""), `A${repeated}BCDE`);
  assert.deepEqual(actual.map(g => g.family), ["Arial", ...[...repeated].map(() => "DejaVu Sans"), "Arial", "Noto Sans", "Arial", "Arial"]);
  assert.ok(actual.every(g => g.western === "Times New Roman"));
  const selector = String.raw`{\rtf1\deff0{\fonttbl{\f0 Times New Roman;}{\f1 Arial;}{\f2 DejaVu Sans;}}\rtlch{\ltrch\f2 A}\f1 B\ltrch C}`;
  assert.deepEqual(families(await convert(selector, "docx", route), "docx"), [
    {c: "A", family: "Noto Sans", western: "DejaVu Sans"},
    {c: "B", family: "Arial", western: "Times New Roman"},
    {c: "C", family: "Arial", western: "Times New Roman"}
  ]);
});
