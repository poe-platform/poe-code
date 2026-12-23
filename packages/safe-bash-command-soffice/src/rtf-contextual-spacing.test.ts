import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-contextual-spacing.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
async function convert(source: string, route: "command" | "file" | "async" | "sync", format = "pdf") {
  const input = encode(source), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", format, "/input.rtf"];
  if (route === "async" || route === "sync") {
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get(`/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
function lines(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes), result: {text: string; y: number}[] = [];
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  for (const glyph of page.evaluateDisplayList().glyphs) {
    const y = Math.round((page.height - glyph.baselineY) * 100) / 100;
    if (result.at(-1)?.y !== y) result.push({text: "", y});
    result.at(-1)!.text += glyph.unicode;
  }
  return result;
}

// Direct RTF measurements from the recorded WASM build, not editable rereads.
for (const route of ["command", "async"] as const)
for (const sample of recorded.cases)
it(`matches recorded RTF contextual spacing ${sample.name} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.inputSHA256);
  assert.deepEqual(lines(await convert(sample.rtf, route)), sample.lines);
});

for (const route of ["file", "sync"] as const)
it(`exposes contextual spacing through the ${route} wrapper`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "docx-contextual")!;
  assert.deepEqual(lines(await convert(sample.rtf, route)), sample.lines);
});

function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(value => value.localName === name)?.value;
for (const route of ["command", "async"] as const)
for (const sample of recorded.cases)
it(`preserves editable RTF contextual spacing ${sample.name} (${route})`, async () => {
  const parts = readZipArchiveEntries(await convert(sample.rtf, route, sample.format));
  const root = parseXml(decode(parts.get(sample.format === "docx" ? "word/document.xml" : "content.xml")!));
  const paragraphs = [...elements(root)].filter(node => node.localName === "p");
  if (sample.format === "docx") {
    assert.deepEqual(paragraphs.map(node => [...elements(node)].some(node => node.localName === "contextualSpacing" && attribute(node, "val") !== "0")), sample.contextual);
    assert.deepEqual(paragraphs.map(node => {
      const spacing = [...elements(node)].find(node => node.localName === "spacing");
      return [attribute(spacing, "before"), attribute(spacing, "after")];
    }), sample.lines.map(() => ["240", "240"]));
    if (sample.name.includes("style")) {
      const ids = paragraphs.map(node => attribute(node.children.find(node => node.localName === "pPr")?.children.find(node => node.localName === "pStyle"), "val"));
      assert.ok(ids.every(Boolean));
      assert.equal(ids[0], ids[2]);
      assert.equal(ids[0] === ids[1], sample.styles[0] === sample.styles[1]);
    }
  } else {
    const styles = [...elements(root)].filter(node => node.localName === "style");
    const applied = paragraphs.map(node => styles.find(style => attribute(style, "name") === attribute(node, "style-name"))!);
    assert.deepEqual(applied.map(style => attribute(style?.children.find(node => node.localName === "paragraph-properties"), "contextual-spacing") === "true"), sample.contextual);
    for (const style of applied) {
      const properties = style.children.find(node => node.localName === "paragraph-properties");
      assert.equal(attribute(properties, "margin-top"), "12pt");
      assert.equal(attribute(properties, "margin-bottom"), "12pt");
    }
    if (sample.contextual.some(Boolean)) {
      const ids = applied.map(style => attribute(style, "parent-style-name"));
      assert.ok(ids.every(Boolean));
      const named = [...elements(parseXml(decode(parts.get("styles.xml")!)))];
      for (const id of ids) assert.ok(named.some(node => node.localName === "style" && attribute(node, "family") === "paragraph" && attribute(node, "name") === id));
      assert.equal(ids[0], ids[2]);
      assert.equal(ids[0] === ids[1], sample.styles[0] === sample.styles[1]);
    }
  }
});

for (const route of ["command", "async"] as const)
it(`scopes the contextual flag across groups, resets and run formatting (${route})`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "docx-contextual")!;
  const prefix = sample.rtf.slice(0, sample.rtf.indexOf("\\pard"));
  const start = String.raw`\pard\plain\f0\fs22\kerning1\sb240\sa240`;
  for (const [body, expected] of [
    [String.raw`{\contextualspace First paragraph.\par}Second paragraph.\par Third paragraph.\par`, "docx-context-first"],
    [String.raw`\contextualspace First paragraph.\par{\pard\plain\f0\fs22\kerning1\sb240\sa240 Second paragraph.\par}Third paragraph.\par`, "docx-context-first"],
    [String.raw`\contextualspace\plain\f0\fs22\kerning1 First paragraph.\par Second paragraph.\par Third paragraph.\par`, "docx-contextual"],
    [String.raw`First paragraph.{\*\unknown\contextualspace}\par Second paragraph.\par Third paragraph.\par`, "docx-both"]
  ]) {
    const result = recorded.cases.find(sample => sample.name === expected)!;
    assert.deepEqual(lines(await convert(prefix + start + body + "}", route)), result.lines);
  }
  const formatted = sample.rtf.replace("Second paragraph.", String.raw`{\b Second} paragraph.`);
  const pdf = await convert(formatted, route);
  assert.deepEqual(lines(pdf), sample.lines);
  assert.ok(PdfDocument.load(pdf).getPage(0).evaluateDisplayList().glyphs.some(glyph => glyph.fontName.includes("Bold")));
});

for (const route of ["command", "async"] as const)
it(`resolves automatic margins before contextual suppression (${route})`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "docx-contextual")!;
  for (const html of [false, true]) {
    const source = sample.rtf.replaceAll(String.raw`\sb240\sa240`, String.raw`\sb240\sa240\sbauto1\saauto1`).replace("\\sectd", html ? String.raw`\sectd\htmautsp` : String.raw`\sectd`);
    const expected = sample.lines.map(line => ({...line, y: Math.round((line.y - (html ? 12 : 7)) * 100) / 100}));
    assert.deepEqual(lines(await convert(source, route)), expected);
    const parts = readZipArchiveEntries(await convert(source, route, "docx"));
    const root = parseXml(decode(parts.get("word/document.xml")!));
    assert.equal([...elements(root)].filter(node => node.localName === "contextualSpacing").length, 3);
    for (const spacing of [...elements(root)].filter(node => node.localName === "spacing")) {
      assert.equal(attribute(spacing, "beforeAutospacing"), "1");
      assert.equal(attribute(spacing, "afterAutospacing"), "1");
      assert.equal(attribute(spacing, "before"), undefined);
      assert.equal(attribute(spacing, "after"), undefined);
    }
  }
});

for (const [route, format] of [["file", "docx"], ["sync", "docx"], ["file", "odt"]] as const)
it(`retains contextual metadata through the ${route} ${format} wrapper`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "docx-contextual")!;
  const output = await convert(sample.rtf, route, format);
  const parts = readZipArchiveEntries(output);
  const root = parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")!));
  if (format === "odt") {
    assert.ok([...elements(root)].some(node => attribute(node, "contextual-spacing") === "true"));
    return;
  }
  assert.equal([...elements(root)].filter(node => node.localName === "contextualSpacing").length, 3);
  const files = new Map([[`/input.${format}`, output]]);
  const result = await runSofficeCli(["--convert-to", "pdf", `/input.${format}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(lines(files.get("/input.pdf")!), sample.lines);
});

for (const mode of ["output limit", "cancellation"] as const)
it(`preserves contextual-spacing source and existing output on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = encode(recorded.cases.find(sample => sample.name === "docx-contextual")!.rtf), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (mode === "cancellation") controller.abort();
    await assert.rejects(() => runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {filesystem: fs, signal: controller.signal,
      limits: mode === "output limit" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }), mode === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

