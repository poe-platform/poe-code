import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-after-auto.json" with {type: "json"};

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

// Compact direct LibreOffice WASM measurements; no reference runtime in tests.
for (const route of ["command", "async"] as const)
for (const sample of recorded.cases)
it(`matches recorded RTF automatic after spacing ${sample.name} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.inputSHA256);
  assert.deepEqual(lines(await convert(sample.rtf, route)), sample.lines);
});

for (const route of ["file", "sync"] as const)
it(`exposes automatic after spacing through the ${route} wrapper`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "docx-after-auto-htmautsp")!;
  assert.deepEqual(lines(await convert(sample.rtf, route)), sample.lines);
});

function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attribute(node, "c") ?? 1)) : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(value => value.localName === name)?.value;
for (const route of ["command", "async"] as const)
for (const sample of recorded.cases)
it(`preserves recorded editable automatic after spacing ${sample.name} (${route})`, async () => {
  const parts = readZipArchiveEntries(await convert(sample.rtf, route, sample.format));
  const root = parseXml(decode(parts.get(sample.format === "docx" ? "word/document.xml" : "content.xml")!), {retainContent: true});
  const paragraphs = [...elements(root)].filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(node => sample.format === "docx" ? [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join("") : text(node)), sample.lines.map(line => line.text));
  if (sample.spacing) {
    for (const paragraph of paragraphs) {
      const spacing = [...elements(paragraph)].find(node => node.localName === "spacing");
      if (attribute(spacing, "afterAutospacing") === "1") assert.equal(attribute(spacing, "after"), undefined);
    }
    assert.deepEqual(paragraphs.map(node => {
      const spacing = [...elements(node)].find(node => node.localName === "spacing");
      return {afterAutospacing: attribute(spacing, "afterAutospacing"), after: Number(attribute(spacing, "after") ?? 0)};
    }), sample.spacing.map(spacing => ({afterAutospacing: "afterAutospacing" in spacing ? spacing.afterAutospacing : undefined, after: Number("after" in spacing ? spacing.after : 0)})));
  } else {
    const styles = [...elements(root)].filter(node => node.localName === "style");
    const margins = paragraphs.map(node => {
      const style = styles.find(style => attribute(style, "name") === attribute(node, "style-name"));
      const margin = attribute(style?.children.find(node => node.localName === "paragraph-properties"), "margin-bottom") ?? "0pt";
      return parseFloat(margin) * (margin.endsWith("in") ? 72 : margin.endsWith("cm") ? 72 / 2.54 : 1);
    });
    for (const [index, margin] of sample.margins!.entries()) assert.ok(Math.abs(margins[index]! - parseFloat(margin) * 72) < 0.02, JSON.stringify(margins));
  }
});

for (const route of ["command", "async"] as const)
it(`scopes automatic after spacing independently of manual margins and run formatting (${route})`, async () => {
  const base = recorded.cases.find(sample => sample.name === "docx-after-auto")!;
  const source = base.rtf.slice(0, base.rtf.indexOf("\\pard"));
  for (const [body, manual] of [
    [String.raw`\sa240\saauto1 First paragraph.\par{\saauto0 Second paragraph.\par}Third paragraph.\par`, String.raw`\sa100 First paragraph.\par\sa240 Second paragraph.\par\sa100 Third paragraph.\par`],
    [String.raw`\sa240{\saauto1 First paragraph.\par}Second paragraph.\par\pard Third paragraph.\par`, String.raw`\sa100 First paragraph.\par\sa240 Second paragraph.\par\pard Third paragraph.\par`],
    [String.raw`\saauto1\plain\f0\fs22\kerning1 First paragraph.\par Second paragraph.\par Third paragraph.\par`, String.raw`\sa100 First paragraph.\par Second paragraph.\par Third paragraph.\par`],
    [String.raw`First paragraph.{\*\unknown\saauto1}\par Second paragraph.\par Third paragraph.\par`, String.raw`First paragraph.\par Second paragraph.\par Third paragraph.\par`],
    [String.raw`\saauto1\sa0 First paragraph.\par\saauto0 Second paragraph.\par\saauto Third paragraph.\par`, String.raw`\sa100 First paragraph.\par\sa0 Second paragraph.\par\sa100 Third paragraph.\par`]
  ]) {
    const prefix = source + String.raw`\pard\plain\f0\fs22\kerning1`;
    assert.deepEqual(lines(await convert(prefix + body + "}", route)), lines(await convert(prefix + manual + "}", route)));
  }
  const formatted = base.rtf.replace("Second paragraph.", String.raw`{\b Second} paragraph.`);
  const pdf = await convert(formatted, route);
  assert.deepEqual(lines(pdf), base.lines);
  assert.ok(PdfDocument.load(pdf).getPage(0).evaluateDisplayList().glyphs.some(glyph => glyph.fontName.includes("Bold")));
  const html = recorded.cases.find(sample => sample.name === "docx-after-auto-htmautsp")!;
  assert.deepEqual(lines(await convert(base.rtf.replace("\\sectd", String.raw`\sectd{\htmautsp}\pard\plain`), route)), html.lines);
});

for (const route of ["command", "async"] as const)
it(`keeps before and after automatic flags independent (${route})`, async () => {
  const base = recorded.cases[0]!.rtf;
  const prefix = base.slice(0, base.indexOf("\\pard"));
  const body = String.raw`\pard\plain\f0\fs22\kerning1\sb240\sa360\sbauto1\saauto1 First paragraph.\par{\sbauto0 Second paragraph.\par}\saauto0 Third paragraph.\par`;
  for (const html of [false, true]) {
    const manual = html
      ? String.raw`\pard\plain\f0\fs22\kerning1\sb0\sa280 First paragraph.\par\sb240 Second paragraph.\par\sb280\sa360 Third paragraph.\par`
      : String.raw`\pard\plain\f0\fs22\kerning1\sb100\sa100 First paragraph.\par\sb240 Second paragraph.\par\sb100\sa360 Third paragraph.\par`;
    const header = prefix + (html ? String.raw`\htmautsp` : "");
    assert.deepEqual(lines(await convert(header + body + "}", route)), lines(await convert(header + manual + "}", route)));
  }
  const parts = readZipArchiveEntries(await convert(prefix + body + "}", route, "docx"));
  const root = parseXml(decode(parts.get("word/document.xml")!));
  assert.deepEqual([...elements(root)].filter(node => node.localName === "spacing").map(node => ({
    beforeAuto: attribute(node, "beforeAutospacing"), afterAuto: attribute(node, "afterAutospacing"),
    before: attribute(node, "before"), after: attribute(node, "after")
  })), [
    {beforeAuto: "1", afterAuto: "1", before: undefined, after: undefined},
    {beforeAuto: "0", afterAuto: "1", before: "240", after: undefined},
    {beforeAuto: "1", afterAuto: "0", before: undefined, after: "360"}
  ]);
});

for (const route of ["file", "sync"] as const)
it(`retains automatic metadata in DOCX through the ${route} wrapper`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "docx-after-auto")!;
  const parts = readZipArchiveEntries(await convert(sample.rtf, route, "docx"));
  const root = parseXml(decode(parts.get("word/document.xml")!));
  assert.deepEqual([...elements(root)].filter(node => node.localName === "spacing").map(node => attribute(node, "afterAutospacing")), ["1", "1", "1"]);
});

for (const mode of ["output limit", "cancellation"] as const)
it(`preserves automatic-spacing source and existing output on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = encode(recorded.cases[0]!.rtf), previous = encode("previous PDF");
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
