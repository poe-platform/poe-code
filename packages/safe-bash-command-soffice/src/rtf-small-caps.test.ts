import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-small-caps.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

type Route = "file" | "sync" | "async" | "command";
async function convert(rtf: string, format: string, route: Route) {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", format, "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    if (route === "file" || route === "command") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return route === "sync" || route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

function editable(bytes: Uint8Array, format: "docx" | "odt") {
  const parts = readZipArchiveEntries(bytes), root = parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")!), {retainContent: true});
  const nodes = [...elements(root)];
  const paragraphs = nodes.filter(n => n.name === (format === "docx" ? "w:p" : "text:p"));
  if (format === "docx") return paragraphs.map(p => [...elements(p)].filter(n => n.name === "w:r").flatMap(run => {
    const property = run.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:smallCaps");
    const smallCaps = property === undefined ? null : !["0", "false", "off"].includes(attr(property, "w:val") ?? "");
    return run.children.filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, smallCaps})));
  }));
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), attr(n.children.find(c => c.name === "style:text-properties"), "fo:font-variant")]));
  function visit(node: XmlElement, inherited: boolean | null): {text: string; smallCaps: boolean | null}[] {
    const variant = styles.get(attr(node, "text:style-name")), smallCaps = variant === undefined ? inherited : variant === "small-caps";
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => ({text: " ", smallCaps}));
    return (node.content ?? []).flatMap(part => part.kind === "text" ? [...part.text].map(text => ({text, smallCaps})) : part.kind === "element" ? visit(part, smallCaps) : []);
  }
  return paragraphs.map(p => visit(p, null));
}

// Recorded reference runs preserve authored case; SCAPS uses 80% capitals only for lowercase letters.
for (const route of ["file", "sync"] as const) for (const sample of reference.cases)
for (const format of (route === "file" ? ["docx", "odt", "pdf", "txt"] : ["docx", "pdf", "txt"]) as readonly ("docx" | "odt" | "pdf" | "txt")[])
it(`retains scoped RTF small caps: ${sample.name} to ${format} (${route})`, async () => {
  const bytes = await convert(sample.rtf[format], format, route);
  const characters = sample.runs.flatMap(run => [...run.text].map(text => ({text, smallCaps: run.smallCaps})));
  if (format === "docx" || format === "odt") {
    const actual = editable(bytes, format);
    assert.deepEqual(actual.map(p => p.map(c => c.text).join("")), sample.paragraphs);
    assert.deepEqual(actual.flat(), characters);
  } else if (format === "pdf") {
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => g.unicode), characters.map(c => c.smallCaps ? c.text.toUpperCase() : c.text));
    assert.deepEqual(glyphs.map(g => Math.round(g.fontSize * 100) / 100), characters.map(c => c.smallCaps && c.text !== c.text.toUpperCase() ? 9.6 : 12));
  } else assert.deepEqual(decode(bytes).trimEnd().split("\n"), sample.paragraphs);
});

for (const route of ["async", "command"] as const)
it(`exposes scoped RTF small caps through ${route}`, async () => {
  const sample = reference.cases.find(c => c.name === "small-nested-off")!;
  assert.deepEqual(editable(await convert(sample.rtf.docx, "docx", route), "docx").flat(), sample.runs.flatMap(run => [...run.text].map(text => ({text, smallCaps: run.smallCaps}))));
});

for (const mode of ["input limit", "output limit", "publish", "cancel"] as const)
it(`keeps RTF small-caps conversion atomic on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  t.after(() => fs.destroy());
  const input = encode(reference.cases.find(c => c.name === "small")!.rtf.docx), saved = encode("previous document");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "publish") throw failure;
      if (mode === "cancel") controller.abort(failure);
      return fs.publish!(...args);
    }
  };
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: backing, ...sinks, signal: controller.signal,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}}));
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  assert.equal(scratch.size, 0);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});

for (const route of ["file", "sync"] as const)
it(`keeps small-caps state across retained pages and nested Unicode runs (${route})`, async () => {
  const prefix = "a".repeat(4095), middle = "b".repeat(4097);
  const rtf = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\fs22 ` + prefix + String.raw`{\scaps aB\u233?\u223?{\scaps0 MiXeD}{\scaps1 ` + middle + String.raw`}\plain End} tail\par}`;
  const actual = editable(await convert(rtf, "docx", route), "docx").flat();
  const expected = [[prefix, null], ["aBéß", true], ["MiXeD", false], [middle, true], ["End tail", null]] as const;
  assert.deepEqual(actual, expected.flatMap(([text, smallCaps]) => [...text].map(text => ({text, smallCaps}))));
});

it("retains both explicit case-off properties when SCAPS0 clears display formatting", async () => {
  const sample = reference.cases.find(c => c.name === "small-nested-off")!;
  const parts = readZipArchiveEntries(await convert(sample.rtf.docx, "docx", "file"));
  const root = parseXml(decode(parts.get("word/document.xml")!));
  const run = [...elements(root)].find(n => n.name === "w:r" && n.children.some(c => c.name === "w:t" && c.text === "KeepCase"))!;
  const properties = run.children.find(n => n.name === "w:rPr")!;
  for (const name of ["w:caps", "w:smallCaps"]) assert.ok(["0", "false", "off"].includes(attr(properties.children.find(n => n.name === name), "w:val") ?? ""));
});
