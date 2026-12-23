import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-section-parity.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const filter = (skip?: boolean) => skip === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify({IsSkipEmptyPages: {type: "boolean", value: skip}})}`;
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(c => c.kind === "text" ? c.text : c.kind === "element" ? text(c) : "").join("");
}

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync", format: string, extension = "rtf") {
  const fs = createMemoryFuseFileSystem(), path = `/input.${extension}`, original = input.slice(), files = new Map([[path, input]]);
  const args = ["--headless", "--convert-to", format, path];
  try {
    await writeFuseFile(fs, path, input);
    const buffered = route === "sync" || route === "async";
    const result = buffered ? await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(buffered ? files.get(path) : await readFuseFile(fs, path), original);
    const output = `/input.${format.split(":")[0]}`;
    return buffered ? files.get(output)! : await readFuseFile(fs, output);
  } finally {await fs.destroy();}
}

// The command and sync routes exercise the distinct retained and buffered PDF renderers.
for (const route of ["command", "sync"] as const)
for (const sample of recorded.cases)
for (const [option, expected] of Object.entries(sample.pdf))
it(`matches recorded RTF section pagination: ${sample.name}, ${option} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const pdf = PdfDocument.load(await convert(input, route, filter(option === "default" ? undefined : option === "-skip-empty")));
  assert.equal(pdf.pageCount, expected.length);
  for (const [i, page] of expected.entries()) {
    const actual = pdf.getPage(i);
    assert.deepEqual([actual.width, actual.height], page.size);
    assert.equal(actual.extractText().trim(), page.text);
    if (!page.text) assert.equal(actual.getContentAst().length, 0);
    const lines: {text: string; baseline: number}[] = [];
    for (const glyph of actual.evaluateDisplayList().glyphs) {
      const baseline = actual.height - glyph.baselineY;
      if (lines.at(-1)?.baseline !== baseline) lines.push({text: "", baseline});
      lines.at(-1)!.text += glyph.unicode;
    }
    assert.deepEqual(lines.map(line => line.text), page.lines.map(line => line.text));
    for (const [j, line] of lines.entries()) assert.ok(Math.abs(line.baseline - page.lines[j]!.baseline) < 0.06);
  }
});

for (const route of ["file", "async"] as const) it(`honors even starts through the ${route} PDF wrapper`, async () => {
  const sample = recorded.cases.find(c => c.name === "docx-even-after-two")!;
  const pdf = PdfDocument.load(await convert(encode(sample.rtf), route, filter(false)));
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).extractText().trim()), sample.pdf["-keep-empty"]!.map(page => page.text));
});

for (const route of ["command", "async"] as const)
for (const name of ["odt-odd", "odt-odd-after-two", "odt-even", "odt-even-after-two"])
it(`preserves parity-specific ODT masters and editable PDF rereads: ${name} (${route})`, async () => {
  const sample = recorded.cases.find(c => c.name === name)!;
  const output = await convert(encode(sample.rtf), route, "odt");
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml")), {retainContent: true}))];
  const paragraphs = content.filter(n => n.name === "text:p");
  assert.deepEqual(paragraphs.map(text), name.endsWith("after-two") ? ["First section.", "First continuation.", "Second section."] : ["First section.", "Second section."]);
  const paragraphStyle = content.find(n => n.name === "style:style" && attr(n, "style:name") === attr(paragraphs.at(-1)!, "text:style-name"))!;
  const master = styles.find(n => n.name === "style:master-page" && attr(n, "style:name") === attr(paragraphStyle, "style:master-page-name"))!;
  assert.ok(master, "incoming paragraph must select its own master");
  const layout = styles.find(n => n.name === "style:page-layout" && attr(n, "style:name") === attr(master, "style:page-layout-name"))!;
  assert.equal(attr(layout, "style:page-usage"), name.includes("even") ? "left" : "right");
  const follow = styles.find(n => n.name === "style:master-page" && attr(n, "style:name") === attr(master, "style:next-style-name"))!;
  assert.ok(follow, "parity-specific first page must return to an ordinary master");
  const followLayout = styles.find(n => n.name === "style:page-layout" && attr(n, "style:name") === attr(follow, "style:page-layout-name"))!;
  assert.equal(attr(followLayout, "style:page-usage"), undefined);
  for (const skip of [false, true]) {
    const pdf = PdfDocument.load(await convert(output, "command", filter(skip), "odt"));
    assert.deepEqual(Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).extractText().trim()), sample.pdf[skip ? "-skip-empty" : "-keep-empty"]!.map(page => page.text));
  }
});

for (const route of ["command", "sync"] as const)
for (const [control, expected] of [["\\sbkodd", ["First", "", "Second", "", "Third"]], ["", ["First", "", "Second", "Third"]], ["\\sbknone", ["First", "", "Second\nThird"]]] as const)
it(`keeps repeated odd starts and SECTD resets independent (${route}, ${control})`, async () => {
  const input = encode(String.raw`{\rtf1 First\par\sect\sectd\sbkodd Second\par\sect\sectd${control} Third\par}`);
  const pdf = PdfDocument.load(await convert(input, route, filter(false)));
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).extractText().trim()), expected);
});

for (const route of ["command", "sync"] as const)
for (const [control, expected] of [["\\sbkeven", ["First", "Second", "", "Third"]], ["\\sbkodd", ["First", "Second", "Third"]], ["", ["First", "Second", "Third"]], ["\\sbknone", ["First", "Second\nThird"]]] as const)
it(`keeps repeated even starts and SECTD resets independent (${route}, ${control})`, async () => {
  const input = encode(String.raw`{\rtf1 First\par\sect\sectd\sbkeven Second\par\sect\sectd${control} Third\par}`);
  const pdf = PdfDocument.load(await convert(input, route, filter(false)));
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).extractText().trim()), expected);
});

for (const parity of ["odd", "even"] as const)
for (const failure of ["output limit", "cancel", "publish"] as const)
it(`keeps ${parity}-section PDF output atomic and releases scratch storage on ${failure}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  t.after(() => backing.destroy());
  const input = encode(recorded.cases.find(c => c.name === `docx-${parity}-after-two`)!.rtf), saved = encode("previous PDF"), scratch = new Set<unknown>();
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.pdf", saved);
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (failure === "publish") throw reason; return backing.publish!(...args);}
  };
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", filter(false), "/input.rtf"]), signal: controller.signal, stdin: toByteSource(""), stderr: sinks.stderr,
    stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
  assert.equal(scratch.size, 0);
});
