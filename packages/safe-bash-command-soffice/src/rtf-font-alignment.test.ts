import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-font-alignment.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
type Route = "sync" | "async" | "file" | "command";
async function convert(rtf: string, route: Route, format = "pdf") {
  const input = encode(rtf), args = ["--headless", "--convert-to", format, "/input.rtf"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), encode(rtf));
    return files.get(`/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(value: Uint8Array) {stderr += new TextDecoder().decode(value);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
function display(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  assert.deepEqual([page.width, page.height], [612, 792]);
  return page.evaluateDisplayList();
}
function check(bytes: Uint8Array, entry: typeof recorded.cases[number]) {
  const result = display(bytes);
  assert.equal(result.glyphs.map(glyph => glyph.unicode).join(""), entry.spans.map(span => span.text).join(""));
  let offset = 0;
  for (const span of entry.spans) {
    for (const glyph of result.glyphs.slice(offset, offset + span.text.length)) {
      assert.equal(glyph.fontSize, span.size);
      assert.ok(glyph.fontName.includes(span.font) || glyph.fontName === "Times-Roman", glyph.fontName);
      assert.ok(Math.abs(792 - glyph.baselineY - span.origin[1]!) < 0.001,
        `${entry.cohort}/${entry.variant} ${span.text}: ${792 - glyph.baselineY}, expected ${span.origin[1]}`);
    }
    offset += span.text.length;
  }
  return result;
}
for (const route of ["sync", "file"] as const)
it(`matches recorded RTF paragraph font alignment (${route})`, async () => {
  for (const cohort of ["docx", "odt"]) {
    const cases = recorded.cases.filter(entry => entry.cohort === cohort);
    const baseline = display(await convert(cases.find(entry => entry.variant === "plain")!.rtf, route));
    const uniform = display(await convert(cases.find(entry => entry.variant === "uniform-plain")!.rtf, route));
    for (const entry of cases) {
      assert.equal(createHash("sha256").update(entry.rtf).digest("hex"), entry.sha256);
      const result = check(await convert(entry.rtf, route), entry);
      if (["plain", "auto", "fixed", "baseline", "auto-reset", "pard-reset"].includes(entry.variant)) assert.deepEqual(result, baseline);
      if (entry.variant === "uniform-top") assert.deepEqual(result, uniform);
      if (!entry.variant.startsWith("uniform")) {
        assert.deepEqual(result.glyphs.slice(17), baseline.glyphs.slice(17));
        for (const [index, glyph] of result.glyphs.entries()) {
          assert.equal(glyph.matrix[4], baseline.glyphs[index]!.matrix[4]);
          assert.equal(glyph.advanceWidth, baseline.glyphs[index]!.advanceWidth);
        }
        assert.deepEqual(result.glyphs.slice(6, 11), baseline.glyphs.slice(6, 11));
      }
    }
  }
});
for (const route of ["async", "command"] as const)
it(`honors RTF font alignment through ${route}`, async () => {
  const entry = recorded.cases.find(entry => entry.cohort === "odt" && entry.variant === "top")!;
  check(await convert(entry.rtf, route), entry);
});
function elements(node: XmlElement): XmlElement[] {return [node, ...node.children.flatMap(elements)];}
function metadata(bytes: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(bytes);
  const nodes = elements(parseXml(new TextDecoder().decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml"))));
  const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
  if (format === "docx") return nodes.filter(node => node.name === "w:p").map(node => attribute(elements(node).find(node => node.name === "w:textAlignment"), "w:val"));
  return nodes.filter(node => node.name === "text:p").map(node => {
    const style = nodes.find(style => style.name === "style:style" && attribute(style, "style:name") === attribute(node, "text:style-name"));
    return attribute(style?.children.find(child => child.name === "style:paragraph-properties"), "style:vertical-align");
  });
}
const scoped = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24\fahang Top\par {\facenter0 Center\par {\favar Bottom\par}Center again\par}Top again\par\faauto Auto\par\fahang\pard Reset\par\fafixed Fixed\par\faroman Baseline\par\facenter\plain Plain\par}`;
for (const route of ["sync", "file"] as const)
it(`preserves paragraph font alignment in DOCX, including scope and resets (${route})`, async () => {
  assert.deepEqual(metadata(await convert(scoped, route, "docx"), "docx"), ["top", "center", "bottom", "center", "top", "auto", undefined, "auto", "baseline", "center"]);
});
// ODT export is asynchronous; both wrappers use the same editable conversion.
it("preserves paragraph font alignment in editable ODT", async () => {
  assert.deepEqual(metadata(await convert(scoped, "async", "odt"), "odt"), ["top", "middle", "bottom", "middle", "top", "auto", undefined, "auto", "baseline", "middle"]);
});
for (const route of ["sync", "file"] as const)
it(`restores inherited paragraph alignment across deeply nested RTF groups (${route})`, async () => {
  const base = recorded.cases.find(entry => entry.cohort === "odt" && entry.variant === "top")!;
  const inherited = base.rtf.replace("\\fahang Small", `\\fahang ${"{".repeat(260)}\\favar${"}".repeat(260)}Small`);
  check(await convert(inherited, route), base);
  check(await convert(base.rtf.replace("\\fahang Small", "\\facenter\\faauto Small"), route), recorded.cases.find(entry => entry.cohort === "odt" && entry.variant === "plain")!);
});

for (const failure of ["output limit", "cancel publication"])
it(`keeps aligned RTF input, existing output and scratch ownership on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<Parameters<typeof backing.release>[1]>();
  const input = encode(recorded.cases.find(entry => entry.variant === "top")!.rtf), saved = encode("existing PDF"), reason = new Error("cancel aligned paragraph");
  let publishing = false;
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {publishing = true; if (failure === "cancel publication") controller.abort(reason); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input);
    await writeFuseFile(backing, "/input.pdf", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 100} : {}, stdout: {async write() {}}, stderr: {async write() {}}}),
      error => failure === "output limit" ? error instanceof RangeError : error === reason);
    assert.equal(publishing, failure === "cancel publication");
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.equal(scratch.size, 0);
  } finally {await backing.destroy();}
});
