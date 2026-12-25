import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-story-zero-position/wasm.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, format: "pdf" | "odt", route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return route === "sync" || route === "async" ? files.get(`/output/input.${format}`)! : await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}

const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspectOdt(output: Uint8Array, story: string) {
  const entries = readZipArchiveEntries(output);
  const nodes = ["styles.xml", "content.xml"].flatMap(name => [...elements(parseXml(new TextDecoder().decode(entries.get(name)), {retainContent: true}))]);
  const root = nodes.find(node => node.localName === story)!;
  assert.ok(root, story);
  return [...elements(root)].filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    return {text: text(span), position: attr(properties, "text-position"), font: attr(properties, "font-family"), size: attr(properties, "font-size")};
  });
}
function inspectPdf(output: Uint8Array, sample: typeof recorded.cases[number]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(glyph => glyph.unicode).join("");
  assert.equal(text.length, sample.spans.map(span => span.text).join("").length);
  for (const span of sample.spans) {
    const offset = text.indexOf(span.text);
    assert.ok(offset >= 0, span.text);
    const run = glyphs.slice(offset, offset + span.text.length);
    assert.ok(Math.abs(run[0]!.matrix[4] - span.x) < 0.06, `${span.text} origin`);
    for (const glyph of run) {
      assert.equal(glyph.fontName.replaceAll("-", ""), span.font);
      assert.ok(Math.abs(glyph.fontSize - span.size) < 0.001, `${span.text} size: ${glyph.fontSize}, expected ${span.size}`);
      assert.ok(Math.abs(792 - glyph.baselineY - span.y) < 0.06, `${span.text} baseline`);
    }
  }
  return glyphs.map(glyph => [glyph.unicode, glyph.fontName, glyph.fontSize, ...glyph.matrix]);
}

// Exercise both story parsers against recorded WASM output, including the already
// correct body controls. The supplied originals differ only by direct position=0.
for (const route of ["command", "sync"] as const)
for (const sample of recorded.cases.filter(sample => route === "command" || sample.story !== "body"))
for (const format of (route === "sync" || sample.story === "body" ? ["pdf"] : ["pdf", "odt"]) as ("pdf" | "odt")[])
it(`ignores zero position over inherited scripts: ${sample.name} (${route}, ${format})`, async () => {
  const outputs = [];
  for (const mode of ["inherited", "zero"] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-zero-position/${sample.name}-${mode}.docx`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256[mode]);
    const output = await convert(input, format, route);
    if (format === "pdf") outputs.push(inspectPdf(output, sample));
    else {
      const spans = inspectOdt(output, sample.story);
      assert.deepEqual(spans, [
        {text: "Mixed Case", position: sample.position, font: "Arial", size: "18pt"},
        {text: " Normal", position: undefined, font: "Arial", size: "18pt"}
      ]);
      outputs.push(spans);
    }
  }
  assert.deepEqual(outputs[1], outputs[0], "zero and omitted position retain the same script and neighboring baseline");
});

for (const route of ["async", "file"] as const)
it(`retains inherited script alignment through the ${route} API`, async () => {
  const sample = recorded.cases.find(sample => sample.name === (route === "async" ? "raise-header" : "lower-footer"))!;
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-zero-position/${sample.name}-zero.docx`, import.meta.url)));
  inspectPdf(await convert(input, "pdf", route), sample);
});
