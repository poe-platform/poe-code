import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./html-docx-script-cases.json" with {type: "json"};

// Recorded body runs from @matbee/libreoffice-converter 2.7.2, pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Missing reference sizes inherit
// 12pt. Explicit-11pt oracle inputs have duplicate sizes and are excluded.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  assert.deepEqual([...parts.keys()].sort(), [...Object.keys(docxMetadata), "word/document.xml"].sort());
  for (const [name, content] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(content), name);
  const nodes = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  assert.ok(!nodes.some(n => n.localName === "vertAlign"), "HTML uses explicit position and size, not 58% vertical alignment");
  return nodes.filter(n => n.localName === "r").flatMap(run => {
    const properties = run.children.find(n => n.localName === "rPr")?.children ?? [];
    const value = (name: string, fallback: number) => {
      const values = properties.filter(n => n.localName === name);
      assert.ok(values.length <= 1, `single ${name} per run`);
      const result = Number(values[0]?.attributes.find(a => a.localName === "val")?.value ?? fallback);
      assert.ok(Number.isInteger(result), `${name} uses integer half-points`);
      return result;
    };
    const size = value("sz", 22), position = value("position", 0);
    return run.children.filter(n => n.localName === "t").flatMap(n => [...n.text].map(text => ({text, size, position})));
  });
}
function check(bytes: Uint8Array, sample: typeof cases[number]) {
  assert.deepEqual(inspect(bytes), sample.runs.flatMap(run => [...run.text].map(text => ({text, size: run.size, position: run.position}))));
}

for (const sample of cases) it(`retains recorded HTML DOCX script metrics: ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(["--headless", "--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.docx")!, sample);
  assert.deepEqual(input, original);
  if (sample.name === "calibri-adjacent") {
    assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 0);
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    const baseline = glyphs[0]!.baselineY;
    // Recorded DOCX reread with Carlito: 9.5pt, +4.85/-1.25pt relative baseline.
    // Direct HTML PDF uses unquantized script metrics and is a separate oracle.
    assert.deepEqual(glyphs.flatMap(glyph => [...glyph.unicode].map(text => ({text, size: glyph.fontSize,
      rise: Math.round((glyph.baselineY - baseline) * 100) / 100}))),
    sample.runs.flatMap(run => [...run.text].map(text => ({text, size: run.size / 2, rise: run.position > 0 ? 4.85 : run.position < 0 ? -1.25 : 0}))));
  }
});

it("preserves non-script properties and paragraph boundaries around styled scripts", () => {
  const body = '<p>Before <b><i><u><span style="font-family:Arial;color:blue;background-color:yellow"><sup>A &amp; é😀</sup><sub>Z</sub></span></u></i></b> After.</p><p>End</p>';
  const control = body.replaceAll("<sup>", "").replaceAll("</sup>", "").replaceAll("<sub>", "").replaceAll("</sub>", "");
  const files = new Map([["/input.html", encode(body)], ["/control.html", encode(control)]]);
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html", "/control.html"], files).exitCode, 0);
  const properties = (bytes: Uint8Array) => {
    const nodes = [...elements(parseXml(decode(readZipArchiveEntries(bytes).get("word/document.xml"))))];
    assert.equal(nodes.filter(n => n.localName === "p").length, 2);
    return nodes.filter(n => n.localName === "r").flatMap(run => {
      const properties = run.children.find(n => n.localName === "rPr")?.children.filter(n => n.localName !== "position" && n.localName !== "sz") ?? [];
      return run.children.filter(n => n.localName === "t").flatMap(n => [...n.text].map(text => ({text, properties})));
    });
  };
  assert.deepEqual(properties(files.get("/input.docx")!), properties(files.get("/control.docx")!));
});

for (const route of ["async", "file", "command"] as const) it(`retains adjacent scripts through ${route}`, async () => {
  const sample = cases.find(c => c.name === "calibri-adjacent")!, input = encode(sample.html), original = input.slice();
  const files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "docx", "/input.html"];
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    check(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), sample);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
  } finally {await fs.destroy();}
});

it("quantizes from the original font size, restores nested scripts and keeps ordinary small text on the baseline", () => {
  // Deliberately valid single-size output, not the duplicate-size 11pt oracle defect.
  const html = '<p style="font-size:11pt">A<sup>B<sub>C</sub>D</sup>E<span style="font-size:9pt">F</span>G</p>';
  const files = new Map([["/input.html", encode(html)]]);
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.docx")!), [
    {text: "A", size: 22, position: 0}, {text: "B", size: 18, position: 7},
    {text: "C", size: 18, position: -2}, {text: "D", size: 18, position: 7},
    {text: "E", size: 22, position: 0}, {text: "F", size: 18, position: 0}, {text: "G", size: 22, position: 0}
  ]);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps script conversion atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel script conversion"), handles = new Set<unknown>();
  const input = encode(cases.find(c => c.name === "default-adjacent")!.html), previous = encode("previous DOCX");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.html", input); await writeFuseFile(backing, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.html"], {
      filesystem: fs, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stderr: sinks.stderr, stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "cancel" ? reason : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.html"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.html"]);
  } finally {await backing.destroy();}
});
