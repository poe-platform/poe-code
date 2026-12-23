import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-hidden-runs.json" with {type: "json"};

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
    const property = run.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:vanish");
    const hidden = property === undefined ? false : !["0", "false", "off"].includes(attr(property, "w:val") ?? "");
    return run.children.filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, hidden})));
  }));
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), attr(n.children.find(c => c.name === "style:text-properties"), "text:display")]));
  function visit(node: XmlElement, inherited: boolean): {text: string; hidden: boolean}[] {
    const variant = styles.get(attr(node, "text:style-name")), hidden = variant === undefined ? inherited : variant === "none";
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => ({text: " ", hidden}));
    return (node.content ?? []).flatMap(part => part.kind === "text" ? [...part.text].map(text => ({text, hidden})) : part.kind === "element" ? visit(part, hidden) : []);
  }
  return paragraphs.map(p => visit(p, false));
}

// Each import implementation gets the visibility matrix; wrappers get a single smoke case.
for (const route of ["file", "sync"] as const) for (const sample of reference.cases)
it(`retains scoped RTF hidden runs: ${sample.name} (${route})`, async () => {
  const format = route === "sync" ? "docx" : sample.format as "docx" | "odt";
  const expected = sample.paragraphs.map(p => p.runs.flatMap(run => [...run.text].map(text => ({text, hidden: run.hidden}))));
  assert.deepEqual(editable(await convert(sample.rtf, format, route), format), expected);
  const text = decode(await convert(sample.rtf, "txt", route)).replaceAll("\r", "").split("\n").filter(Boolean);
  assert.deepEqual(text, expected.map(p => p.map(c => c.text).join("")));
  const pdf = PdfDocument.load(await convert(sample.rtf, "pdf", route));
  assert.equal(pdf.pageCount, 1);
  const actual = pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
  const visible = expected.flat().filter(c => !c.hidden).map(c => c.text).join("");
  // Hidden paragraph marks separately determine whether these paragraphs join and retain boundary spaces.
  if (sample.name.endsWith("-across-paragraphs")) assert.equal(actual.replaceAll(" ", ""), visible.replaceAll(" ", ""));
  else assert.equal(actual, visible);
});

for (const route of ["async", "command"] as const)
it(`exposes scoped RTF visibility through ${route}`, async () => {
  const sample = reference.cases.find(c => c.name === "docx-nested-visible")!;
  assert.deepEqual(editable(await convert(sample.rtf, "docx", route), "docx"), sample.paragraphs.map(p => p.runs.flatMap(run => [...run.text].map(text => ({text, hidden: run.hidden})))));
});

for (const mode of ["input limit", "output limit", "publish", "cancel"] as const)
it(`keeps RTF hidden-run conversion atomic on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  t.after(() => fs.destroy());
  const input = encode(reference.cases.find(c => c.name === "docx-group")!.rtf), saved = encode("previous document");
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
it(`restores hidden state across retained buffers, Unicode and unrelated formatting (${route})`, async () => {
  const prefix = "a".repeat(4095), hidden = "b".repeat(4097);
  const rtf = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\fs22 ` + prefix + String.raw`{\v\b draft\u233?\u-10179?\u-8704?{\v0\i visible}` + hidden + String.raw`\plain End} tail{\*\unknown\v discarded} visible\par}`;
  const bytes = await convert(rtf, "docx", route);
  const actual = editable(bytes, "docx").flat();
  const expected = [[prefix, false], ["drafté😀", true], ["visible", false], [hidden, true], ["End tail visible", false]] as const;
  assert.deepEqual(actual, expected.flatMap(([text, hidden]) => [...text].map(text => ({text, hidden}))));
  const root = parseXml(decode(readZipArchiveEntries(bytes).get("word/document.xml")!));
  const runs = [...elements(root)].filter(n => n.name === "w:r");
  const visible = runs.find(n => n.children.some(c => c.name === "w:t" && c.text === "visible"))!;
  const properties = visible.children.find(n => n.name === "w:rPr")!;
  assert.ok(properties.children.some(n => n.name === "w:b"));
  assert.ok(properties.children.some(n => n.name === "w:i"));
});
