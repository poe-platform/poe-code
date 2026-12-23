import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-direction-cases.json" with {type: "json"};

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
function paragraphs(bytes: Uint8Array, format: "docx" | "odt") {
  const root = parseXml(decode(readZipArchiveEntries(bytes).get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  if (format === "docx") return [...elements(root)].filter(n => n.name === "w:p").map(p => {
    const properties = p.children.find(n => n.name === "w:pPr");
    return {text: [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join(""), rtl: attr(properties?.children.find(n => n.name === "w:bidi"), "w:val") === "1", alignment: attr(properties?.children.find(n => n.name === "w:jc"), "w:val") ?? null};
  });
  const styles = new Map([...elements(root)].filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const text = (n: XmlElement): string => n.name === "text:s" ? " ".repeat(Number(attr(n, "text:c") ?? 1)) : n.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
  return [...elements(root)].filter(n => n.name === "text:p").map(p => {
    const properties = styles.get(attr(p, "text:style-name"))?.children.find(n => n.name === "style:paragraph-properties");
    const alignment = attr(properties, "fo:text-align") ?? "left";
    return {text: text(p), rtl: attr(properties, "style:writing-mode") === "rl-tb", alignment: alignment === "start" ? "left" : alignment === "end" ? "right" : alignment};
  });
}
function check(bytes: Uint8Array, format: Format, sample: typeof recorded.cases[number]) {
  if (format === "pdf") {
    const pdf = PdfDocument.load(bytes), lines = new Map<number, {text: string; x: number}[]>();
    assert.equal(pdf.pageCount, 1);
    for (const g of pdf.getPage(0).evaluateDisplayList().glyphs) {
      const y = Math.round(g.baselineY * 10), line = lines.get(y) ?? [];
      line.push({text: g.unicode, x: g.matrix[4]}); lines.set(y, line);
    }
    // Existing bidi font advances differ by less than one point from the reference.
    // Assert physical alignment independently of exact shaping metrics.
    if (!sample.name.includes("mixed")) [...lines.values()].forEach((line, i) => {
      const left = Math.min(...line.map(g => g.x));
      assert.ok(Math.abs(left - sample.pdfLeft[i]!) < 1, `physical alignment: ${left} vs ${sample.pdfLeft[i]}`);
    });
    assert.deepEqual([...lines.values()].map(line => line.sort((a, b) => a.x - b.x).map(g => g.text).join("").trimEnd()), sample.pdfLines);
  } else {
    const actual = paragraphs(bytes, format);
    assert.deepEqual(actual.map(p => p.text), sample.paragraphs);
    assert.deepEqual(actual.map(p => p.rtl), sample.docx.map(p => p.rtl));
    if (format === "docx") assert.deepEqual(actual.map(p => p.rtl ? p.alignment : p.alignment ?? "left"), sample.docx.map(p => p.rtl ? p.alignment : p.alignment ?? "left"));
    else assert.deepEqual(actual.map(p => p.alignment), sample.odt.map(p => "text-align" in p ? p["text-align"] === "end" ? "right" : p["text-align"] === "center" ? "center" : "left" : "left"));
  }
}
// One matrix per implementation. ODT is asynchronous; file/async wrappers share these paths.
for (const route of ["command", "sync"] as const) for (const sample of recorded.cases)
for (const format of (route === "command" ? ["docx", "odt", "pdf"] : ["docx", "pdf"]) as Format[])
it(`retains RTF paragraph direction: ${sample.name} to ${format} (${route})`, async () => {
  check(await convert(sample.sources[format], format, route), format, sample);
});
for (const route of ["file", "async"] as const) it(`exposes RTF paragraph direction through ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === "rtl-left")!;
  check(await convert(sample.sources.docx, "docx", route), "docx", sample);
});

for (const route of ["command", "sync"] as const) it(`scopes direction across paged Unicode, empty paragraphs and deep groups (${route})`, async () => {
  const depth = 260, text = "é界😀".repeat(600);
  const source = String.raw`{\rtf1\ansi\uc1\ql\rtlpar\par A` + "{".repeat(depth) + String.raw`\ltrpar `
    + String.raw`\u233?\u30028?\u-10179?\u-8704?`.repeat(600) + String.raw`\par` + "}".repeat(depth)
    + String.raw`{\*\unknown\ltrpar HIDDEN}B\plain C\par\qr\ltrpar D\par\rtlpar\pard E}`;
  assert.deepEqual(paragraphs(await convert(source, "docx", route), "docx"), [
    {text: "", rtl: true, alignment: "right"},
    {text: `A${text}`, rtl: false, alignment: null},
    {text: "BC", rtl: true, alignment: "right"},
    {text: "D", rtl: false, alignment: "right"},
    {text: "E", rtl: false, alignment: null}
  ]);
});
for (const format of ["docx", "odt", "pdf"] as const) for (const mode of ["output-limit", "cancel"] as const)
it(`cleans up direction conversion on ${format} ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous output"), scratch = new Set<unknown>();
  t.after(() => backing.destroy());
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {const result = await backing.read(...args); if (mode === "cancel") controller.abort(); return result;}
  };
  const input = encode(recorded.cases.find(c => c.name === "rtl-group-clean")!.sources[format]);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, `/input.${format}`, previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, ...sinks}), error => mode === "cancel" ? error === controller.signal.reason : error instanceof RangeError);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(backing, `/input.${format}`), previous);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
});
