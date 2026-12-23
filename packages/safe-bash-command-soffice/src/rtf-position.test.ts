import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedRtfText} from "./retained-rtf.js";
import reference from "./fixtures/rtf-position.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
async function convert(source: string, target: string, route: "command" | "async" | "sync" | "file") {
  const input = encode(source), fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", target, "/input.rtf"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(files.get("/input.rtf"), input);
    return route === "sync" || route === "async" ? files.get(`/input.${target}`)! : await readFuseFile(fs, `/input.${target}`);
  } finally {await fs.destroy();}
}
function docxRuns(bytes: Uint8Array) {
  const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml")));
  return [...elements(root)].filter(node => node.localName === "r").flatMap(run => {
    const nodes = [...elements(run)], text = nodes.filter(node => node.localName === "t").map(node => node.text).join("");
    const value = (name: string) => nodes.find(node => node.localName === name)?.attributes.find(a => a.localName === "val")?.value;
    assert.equal(value("vertAlign"), undefined);
    // Explicit font size is necessary for Writer to interpret position on reread.
    assert.ok(!Number(value("position")) || value("sz") !== undefined);
    return [...text].map(char => [char, Number(value("position") ?? 0), Number(value("sz") ?? 22) / 2]);
  });
}

// Recorded WASM exports, reduced to authored run properties and relative glyph
// baselines. General page-origin differences are outside this regression.
for (const route of ["command", "sync"] as const) for (const sample of reference.cases) {
  it(`preserves signed RTF position and size in DOCX: ${sample.name} (${route})`, async () => {
    const actual = docxRuns(await convert(sample.rtf, "docx", route));
    assert.deepEqual(actual, sample.runs.flatMap(({text, position, size}) => [...text].map(char => [char, position, size])));
  });
  for (const cohort of ["docx", "pdf"] as const) it(`matches recorded RTF baseline and line height: ${cohort} ${sample.name} (${route})`, async () => {
    const source = cohort === "docx" ? sample.rtf : sample.rtf.replaceAll("Calibri", "Times New Roman").replaceAll("\\fs22", "\\fs24").replaceAll("\\kerning1", "\\kerning0");
    const pdf = PdfDocument.load(await convert(source, "pdf", route));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.flatMap(g => [...g.unicode].filter(char => char.trim()).map(unicode => ({...g, unicode})));
    const expected = sample.pdf[cohort].flatMap(({text, rise, size}) => [...text].map(char => ({char, rise, size})));
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.char).join(""));
    glyphs.forEach((g, i) => {
      assert.equal(g.fontSize, expected[i]!.size);
      assert.ok(Math.abs(g.baselineY - glyphs[0]!.baselineY - expected[i]!.rise) < 0.06,
        `${i} ${g.unicode}: rise ${g.baselineY - glyphs[0]!.baselineY}, expected ${expected[i]!.rise}`);
    });
  });
}
for (const sample of reference.cases) it(`retains signed full-size ODT positions: ${sample.name}`, async () => {
  const source = sample.rtf.replaceAll("Calibri", "Times New Roman").replaceAll("\\fs22", "\\fs24");
  const bytes = await convert(source, "odt", "command");
  const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml")));
  const nodes = [...elements(root)];
  const used = new Set(nodes.filter(node => node.localName === "span").flatMap(node => node.attributes.filter(a => a.localName === "style-name").map(a => a.value)));
  const positions = nodes.filter(node => node.localName === "style" && node.attributes.some(a => a.localName === "name" && used.has(a.value)))
    .flatMap(node => [...elements(node)].flatMap(node => node.attributes.filter(a => a.localName === "text-position").map(a => a.value)));
  const expected = sample.runs.flatMap(({position}) => position ? [`${position * 50 / 12}% 100%`] : []);
  assert.deepEqual([...new Set(positions)].sort(), [...new Set(expected)].sort());
});
for (const route of ["async", "file"] as const) it(`preserves signed positions through the ${route} SDK`, async () => {
  const sample = reference.cases.find(sample => sample.name === "down-negative")!;
  assert.deepEqual(docxRuns(await convert(sample.rtf, "docx", route)), sample.runs.flatMap(({text, position, size}) => [...text].map(char => [char, position, size])));
});
it("restores signed position after nested group state spills from the bounded cache", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const source = encode(String.raw`{\rtf1\up6 A${"{".repeat(260)}\dn6 B{\up0 C}D${"}".repeat(260)}E\plain F}`);
    const text = new RetainedRtfText(storage, signal), snapshot = await text.retain(await storage.append(source), source.length, true);
    const positions = [];
    for await (const run of text.styles(snapshot, 0)) positions.push(run.position ?? 0);
    assert.deepEqual(positions, [6, -6, 0, -6, 6, 0]);
  } finally {await storage.close(); await fs.destroy();}
});
for (const failure of ["output limit", "storage failure", "invalid position"] as const) it(`keeps positioned input and existing output intact on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), input = encode(failure === "invalid position" ? String.raw`{\rtf1 A\up99999999999999999999 B}` : reference.cases[1]!.rtf);
  const previous = encode("existing output");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
  if (failure === "storage failure") t.mock.method(PagedStorage.prototype, "write", async () => {throw new Error("position storage failure");});
  let diagnostic = "";
  try {
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    const execute = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "docx", "/input.rtf"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (failure === "invalid position") {
      assert.equal((await execute()).exitCode, 1);
      assert.ok(diagnostic.includes("Invalid RTF text position"));
    } else await assert.rejects(execute, {message: failure === "output limit" ? "Output byte limit exceeded" : "position storage failure"});
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
  } finally {await fs.destroy();}
});
