import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-next-sections.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function paragraphText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(node.attributes.find(a => a.name === "text:c")?.value ?? 1));
  if (node.name === "text:tab") return "\t";
  if (node.name === "w:br" && node.attributes.some(a => a.name === "w:type" && a.value === "page")) return "";
  if (node.name === "text:line-break" || node.name === "w:br") return "\n";
  return node.content.map(c => c.kind === "text" ? c.text : c.kind === "element" ? paragraphText(c) : "").join("");
}

// Sync and command exercise the distinct buffered and retained renderers.
for (const route of ["sync", "command", "async", "file"] as const)
for (const sample of recorded.cases)
for (const format of ["docx", "odt", "pdf"] as const)
if ((format !== "odt" || route !== "sync") && (route === "sync" || route === "command" || route === "async" && format === "odt" || sample.name === "docx-next-after-par"))
it(`preserves recorded next-page sections: ${sample.name} → ${format} (${route})`, async t => {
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
  if (format === "pdf") {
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
    assert.deepEqual([...elements(body)].filter(n => n.name === (format === "docx" ? "w:p" : "text:p")).map(paragraphText), ["First section.", "Second section."]);
    if (format === "docx") {
      assert.equal(nodes.filter(n => n.name === "w:sectPr").length, sample.section ? 2 : sample.name.startsWith("odt") ? 1 : 0);
      if (sample.section) assert.equal(nodes.filter(n => n.name === "w:br").length, 0);
    } else if (sample.section) {
      const paragraphs = [...elements(body)].filter(n => n.name === "text:p");
      const styleName = paragraphs[1]!.attributes.find(a => a.name === "text:style-name")!.value;
      const style = nodes.find(n => n.name === "style:style" && n.attributes.some(a => a.name === "style:name" && a.value === styleName))!;
      assert.ok(style.attributes.some(a => a.name === "style:master-page-name"), "incoming paragraph must bind its own page master");
    }
    const reread = new Map([[`/editable.${format}`, output]]);
    const result = await runSofficeCli(["--convert-to", "pdf", `/editable.${format}`], reread);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(reread.get("/editable.pdf")!);
    assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()),
      sample.pages.map(page => page.lines.map(line => line.text).join("\n")));
  }
});

for (const route of ["sync", "command"] as const)
for (const skip of [false, true])
it(`keeps section starts independent of skip-empty options (${route}, ${skip})`, async t => {
  const sample = recorded.cases.find(c => c.name === "docx-next-after-par")!;
  const files = new Map([["/input.rtf", encode(sample.rtf)]]), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.rtf", files.get("/input.rtf")!);
  const args = ["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({IsSkipEmptyPages: {type: "boolean", value: String(skip)}})}`, "/input.rtf"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).extractText().trim()), ["First section.", "Second section."]);
});

for (const route of ["async", "file"] as const)
for (const format of ["pdf", "docx", "odt"] as const)
it(`retains section geometry and paragraph ownership across repeated transitions (${route}, ${format})`, async t => {
  const input = encode(String.raw`{\rtf1\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440 First\par\sect\sectd\sbkpage Second\par Still second\par\sect\sectd\sbknone Continuous\par\sect\sectd\paperw14400 Third\par}`);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), args = ["--convert-to", format, "/input.rtf"];
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const output = route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
  const reread = new Map([[`/editable.${format}`, output]]);
  if (format !== "pdf") assert.equal((await runSofficeCli(["--convert-to", "pdf", `/editable.${format}`], reread)).exitCode, 0);
  const pdf = PdfDocument.load(format === "pdf" ? output : reread.get("/editable.pdf")!);
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).extractText().trim()),
    ["First", "Second\nStill second\nContinuous", "Third"]);
  if (format === "odt") {
    const styles = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("styles.xml")), {retainContent: true});
    assert.deepEqual([...elements(styles)].filter(n => n.name === "style:page-layout-properties")
      .map(n => n.attributes.find(a => a.name === "fo:page-width")?.value), ["612pt", "612pt", "720pt"]);
  } else assert.deepEqual(Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).width), [612, 612, 720]);
});

for (const failure of ["output limit", "cancel", "publish"] as const)
it(`keeps next-page section output atomic and releases scratch storage on ${failure}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  t.after(() => backing.destroy());
  const input = encode(recorded.cases.find(c => c.name === "docx-next-after-par")!.rtf), saved = encode("previous DOCX"), scratch = new Set<unknown>();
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

for (const route of ["sync", "file"] as const)
for (const format of ["pdf", "docx"] as const)
it(`starts an incoming table on its section page (${route}, ${format})`, async t => {
  const input = encode(String.raw`{\rtf1 First\par\sect\sectd\trowd\cellx2000\intbl Second\cell\row}`);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), args = ["--convert-to", format, "/input.rtf"];
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.rtf", input);
  assert.equal((route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
  const output = route === "sync" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
  const reread = new Map([["/editable.docx", output]]);
  if (format === "docx") assert.equal((await runSofficeCli(["--convert-to", "pdf", "/editable.docx"], reread)).exitCode, 0);
  const pdf = PdfDocument.load(format === "pdf" ? output : reread.get("/editable.pdf")!);
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).extractText().trim()), ["First", "Second"]);
});
