import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import controls from "./fixtures/docx-kern-background/controls.json" with {type: "json"};

// Original glyphs and fill bounds, captured before coalescing. Recorded LibreOffice
// WASM 24.8.8.0.0 (converter 2.7.2) paints one band for every painted fixture.
// Horizontal bounds match the recorded retained/WASM output; vertical bounds
// and glyphs remain those of each original renderer.
for (const route of ["sync", "command", "async", "file"])
for (const sample of controls.filter(sample => route === "sync" || route === "command" || sample.id === "kern-background-04"))
it(`coalesces kerning backgrounds: ${sample.family} ${sample.size} ${sample.kern} ${sample.paint} (${route})`, async () => {
  const page = (await convert(sample.id, route))!;
  const original = route === "sync" ? sample.sync : sample.retained;
  assert.deepEqual(page.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.color, g.matrix, g.advanceWidth, g.baselineY]), original.glyphs);
  assert.equal(page.paths.length, sample.paint === "none" ? 0 : 1, "one uninterrupted background, including spaces");
  if (sample.paint === "none") return;
  const path = page.paths[0]!, rect = path.segments[0]!;
  assert.equal(path.segments.length, 1);
  assert.ok(rect.kind === "rect");
  const first = original.rects[0]!, expected = sample.retained.rects[0]!;
  assert.equal(rect.x, expected.x);
  assert.equal(rect.y, first.y);
  assert.equal(rect.height, first.height);
  assert.deepEqual(path.fillColor, first.color);
  assert.ok(Math.abs(rect.width - expected.width) < 1e-6, `whole-portion horizontal bounds: ${rect.width}, expected ${expected.width}`);
});

for (const failure of ["cancellation", "output limit"] as const)
it(`keeps kerning-background output atomic on ${failure}`, async () => {
  await convert("kern-background-04", "command", failure);
});

const run = (text: string, properties = "", painted = true) => `<w:r><w:rPr>${properties.includes("<w:rFonts") ? "" : '<w:rFonts w:ascii="Arial"/>'}${properties.includes("<w:sz") ? "" : '<w:sz w:val="24"/>'}<w:kern w:val="20"/>${painted && !properties.includes("<w:highlight") ? '<w:highlight w:val="yellow"/>' : ""}${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(body: string, width = 12240) {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p><w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
}

for (const [name, properties] of [
  ["font", '<w:rFonts w:ascii="Times New Roman"/>'], ["size", '<w:sz w:val="48"/>'],
  ["bold", '<w:b/>'], ["italic", '<w:i/>'], ["baseline", '<w:position w:val="6"/>'],
  ["text color", '<w:color w:val="CC0000"/>'], ["fill color", '<w:highlight w:val="green"/>']])
it(`preserves kerning background boundaries at ${name} changes`, async () => {
  const actual = (await convert(document(run("HH HH") + run("HH HH", properties)), "sync"))!;
  assert.equal(actual.paths.length, 2);
});

it("aligns an odd-twip left edge without shifting its glyphs", async () => {
  const indent = '<w:pPr><w:ind w:left="1"/></w:pPr>';
  const painted = (await convert(document(indent + run("HH HH")), "sync"))!;
  const plain = (await convert(document(indent + run("HH HH", "", false)), "sync"))!;
  assert.deepEqual(painted.glyphs, plain.glyphs);
  assert.equal(painted.paths.length, 1);
  const rect = painted.paths[0]!.segments[0]!;
  assert.ok(rect.kind === "rect");
  assert.equal(rect.x, 72.1);
  assert.ok(Math.abs(rect.x + rect.width - 110.05) < 1e-6);
});

it("joins equivalent XML runs but preserves unpainted spaces and line boundaries", async () => {
  const split = ["H", "H", " ", "H", "H"].map(text => run(text)).join("");
  const whole = (await convert(document(run("HH HH")), "sync"))!;
  const equivalent = (await convert(document(split), "sync"))!;
  assert.deepEqual(equivalent, whole);
  const gap = (await convert(document(run("HH") + run(" ", "", false) + run("HH")), "sync"))!;
  assert.equal(gap.paths.length, 2);
  const paragraphs = (await convert(document(split + "</w:p><w:p>" + split), "sync"))!;
  assert.equal(paragraphs.paths.length, 2);
  const wrapped = (await convert(document(run("HH HH HH HH HH HH HH HH"), 4200), "sync"))!;
  const plain = (await convert(document(run("HH HH HH HH HH HH HH HH", "", false), 4200), "sync"))!;
  assert.deepEqual(wrapped.glyphs, plain.glyphs);
  const lines = new Set(wrapped.glyphs.map(g => g.baselineY));
  assert.ok(lines.size > 1);
  assert.equal(wrapped.paths.length, lines.size);
});

async function convert(name: string | Uint8Array, route: string, failure?: "cancellation" | "output limit") {
  const input = typeof name === "string" ? new Uint8Array(await readFile(new URL(`./fixtures/docx-kern-background/${name}.docx`, import.meta.url))) : name;
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const controller = new AbortController(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {if (failure === "cancellation") controller.abort();}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const execute = async () => route === "sync" ? runSofficeCliSync(args, files)
      : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else {
      const result = await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    }
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    if (failure) {assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous); return;}
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
