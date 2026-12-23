import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import recorded from "./fixtures/rtf-section-paragraphs.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function paragraphText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(node.attributes.find(a => a.name === "text:c")?.value ?? 1));
  if (node.name === "text:tab") return "\t";
  if (node.name === "text:line-break" || node.name === "w:br") return "\n";
  return node.content.map(c => c.kind === "text" ? c.text : c.kind === "element" ? paragraphText(c) : "").join("");
}

// Sync and command exercise the distinct buffered and retained renderers.
for (const route of ["sync", "command", "async", "file"] as const)
for (const sample of recorded.cases)
for (const format of ["txt", "docx", "odt", "pdf"] as const)
if ((format !== "odt" || route !== "sync") && (route === "sync" || route === "command" || route === "async" && format === "odt" || sample.name === "docx-continuous"))
it(`preserves recorded section paragraph boundaries: ${sample.name} → ${format} (${route})`, async t => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--headless", "--convert-to", format, "/input.rtf"];
  const buffered = route === "sync" || route === "async";
  const result = buffered ? await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
  assert.equal(result.exitCode, 0);
  const output = buffered ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
  assert.deepEqual(buffered ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  if (format === "txt") assert.equal(new TextDecoder().decode(output), sample.text);
  else if (format === "pdf") {
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, sample.pages.length);
    for (const [i, expected] of sample.pages.entries()) {
      const page = pdf.getPage(i), lines: {text: string; baseline: number}[] = [];
      assert.deepEqual([page.width, page.height], expected.size);
      for (const glyph of page.evaluateDisplayList().glyphs) {
        const baseline = page.height - glyph.baselineY;
        if (lines.at(-1)?.baseline !== baseline) lines.push({text: "", baseline});
        lines.at(-1)!.text += glyph.unicode;
      }
      assert.deepEqual(lines.map(l => l.text), expected.lines.map(l => l.text));
      for (const [j, line] of lines.entries()) assert.ok(Math.abs(line.baseline - expected.lines[j]!.baseline) < 0.06);
    }
  } else {
    const xml = readZipArchiveEntries(output).get(format === "docx" ? "word/document.xml" : "content.xml")!;
    const nodes = [...elements(parseXml(new TextDecoder().decode(xml), {retainContent: true}))];
    const body = nodes.find(n => n.name === (format === "docx" ? "w:body" : "office:text"))!;
    assert.deepEqual([...elements(body)].filter(n => n.name === (format === "docx" ? "w:p" : "text:p")).map(paragraphText), sample.paragraphs);
  }
});

for (const skip of [false, true])
it(`keeps continuous sections on one page with IsSkipEmptyPages=${skip}`, () => {
  const input = encode(recorded.cases.find(c => c.name === "docx-continuous")!.rtf), files = new Map([["/input.rtf", input]]);
  const result = runSofficeCliSync(["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({IsSkipEmptyPages: {type: "boolean", value: String(skip)}})}`, "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  assert.equal(new Set(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.baselineY)).size, 2);
});

for (const route of ["async", "file"] as const)
for (const format of ["txt", "docx", "odt", "pdf"] as const)
it(`keeps paragraph formatting on its original side of a section (${route}, ${format})`, async t => {
  const fs = createMemoryFuseFileSystem(), outputs: Uint8Array[] = [];
  t.after(() => fs.destroy());
  for (const boundary of [String.raw`\par`, String.raw`\sect`]) {
    const input = encode(String.raw`{\rtf1\qc\li240\sb120\sa180\b First${boundary}\sectd\sbknone\pard\plain Second\par}`);
    const files = new Map([["/input.rtf", input]]), args = ["--convert-to", format, "/input.rtf"];
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    outputs.push(route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`));
  }
  if (format === "pdf") {
    assert.deepEqual(PdfDocument.load(outputs[0]!).getPage(0).evaluateDisplayList().glyphs,
      PdfDocument.load(outputs[1]!).getPage(0).evaluateDisplayList().glyphs);
  } else if (format === "txt") assert.deepEqual(outputs[0], outputs[1]);
  else {
    const part = format === "docx" ? "word/document.xml" : "content.xml";
    assert.deepEqual(readZipArchiveEntries(outputs[0]!).get(part), readZipArchiveEntries(outputs[1]!).get(part));
  }
});

for (const [name, source, expected] of [
  ["grouped formatting", String.raw`{\b First}\sect\sectd\sbknone{\i Second}\par`, "First\nSecond\n"],
  ["preceding paragraph", String.raw`First\par\sect\sectd\sbknone Second\par`, "First\nSecond\n"],
  ["authored blank", String.raw`First\par\par\sect Second\par`, "First\n\nSecond\n"],
  ["soft line", String.raw`First\line\sect Second\par`, "First\n\nSecond\n"],
  ["leading and repeated sections", String.raw`\sect First\sect\sect Second\sect`, "First\nSecond\n"],
  ["hidden destination", String.raw`First{\*\unknown\sect Hidden}Second\par`, "FirstSecond\n"],
  ["escaped control", String.raw`First\\sect Second\par`, "First\\sect Second\n"],
  ["definition only", String.raw`First\sectd\sbknone Second\par`, "FirstSecond\n"]
] as const)
it(`keeps shared section parsing scoped to paragraph boundaries: ${name}`, () => {
  const input = encode(String.raw`{\rtf1 ${source}}`), parser = rtfTextSteps(input.length);
  const groups = new Map<number, number>(), runs: Extract<RtfTextStep, {kind: "text"}>[] = [];
  let step = parser.next();
  while (!step.done) {
    const part = step.value;
    if (part.kind === "group-write") groups.set(part.index, part.value);
    if (part.kind === "text") runs.push(part);
    step = parser.next(part.kind === "read" ? input[part.position] : part.kind === "group-read" ? groups.get(part.index) : undefined);
  }
  assert.equal(runs.map(r => r.value).join(""), expected);
  if (name === "soft line") assert.deepEqual(runs.filter(r => r.value === "\n").map(r => r.paragraphEnd), [false, true, true]);
  if (name === "grouped formatting") {
    assert.ok(runs.filter(r => r.value !== "\n").slice(0, 5).every(r => r.bold && !r.italic));
    assert.ok(runs.filter(r => r.value !== "\n").slice(5).every(r => !r.bold && r.italic));
  }
});

for (const failure of ["output limit", "cancel", "publish"] as const)
it(`keeps section conversion output atomic and releases scratch storage on ${failure}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  t.after(() => backing.destroy());
  const input = encode(recorded.cases.find(c => c.name === "docx-continuous")!.rtf), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (failure === "publish") throw reason; return backing.publish!(...args);}
  };
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "docx", "/input.rtf"]),
    signal: controller.signal, stdin: toByteSource(""), stderr: sinks.stderr,
    stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  assert.equal(scratch.size, 0);
});
