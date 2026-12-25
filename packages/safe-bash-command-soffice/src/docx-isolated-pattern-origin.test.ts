import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { RetainedPdf } from "./retained-pdf-storage.js";
import recorded from "./fixtures/docx-isolated-pattern-origin/wasm.json" with {type: "json"};

function document(kind: string, scope: string, properties = "", mixed = false, following = "") {
  const font = '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/><w:kern w:val="0"/>';
  const run = (text: string, underline: boolean, decoration = kind) => `<w:r><w:rPr>${underline && properties.includes("<w:kern ") ? font.replace('<w:kern w:val="0"/>', "") : font}${underline ? properties : ""}${underline ? `<w:u w:val="${decoration}"/>` : ""}</w:rPr><w:t>${text}</w:t></w:r>`;
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${scope === "whole" ? run("A123B", true) : run("A", false) + (mixed ? run("1", true) + run("23", true).replace("</w:rPr>", "<w:b/></w:rPr>") : run("123", true)) + run("B", !!following, following)}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
}

async function convert(input: Uint8Array, route: string) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded reads"); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384, "bounded writes"); return write(...args); };
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" ? ["input.docx"] : ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [612, 792]);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded actual @matbee/libreoffice-converter 2.7.2 / LibreOffice WASM
// 24.8.8.0.0 paths, including their local stroke matrices. The source PDF hashes
// identify the references; glyph hashes retain each renderer's complete baseline
// glyph objects (outlines, advances, matrices, colors and text-show boundaries).
for (const record of recorded) for (const route of ["command", "sync"] as const) it(`matches recorded ${record.group} ${record.kind} ${record.scope} pattern origin (${route})`, async () => {
  const page = await convert(document(record.kind, record.scope), route);
  assert.equal(createHash("sha256").update(JSON.stringify(page.glyphs)).digest("hex"), record.glyphSha256[route], "exact glyph invariance");
  // Ignore only floating-point addition noise, far below a PDF device pixel.
  const geometry = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === "number" ? Math.round(item * 1e9) / 1e9 : item));
  assert.deepEqual(geometry(page.paths), geometry(record.paths));
});

for (const route of ["command", "sync"]) for (const [name, properties, mixed] of [
  ["tracking", '<w:spacing w:val="20"/>', false],
  ["kerning", '<w:kern w:val="1"/>', false],
  ["rotation", '<w:eastAsianLayout w:vert="1"/>', false],
  ["outline", '<w:outline/>', false],
  ["shadow", '<w:shadow/>', false],
  ["emboss", '<w:emboss/>', false],
  ["imprint", '<w:imprint/>', false],
  ["mixed style", "", true]
] as const) it(`preserves the ${name} isolated pattern origin boundary (${route})`, async () => {
  const page = await convert(document("dotted", "isolated", properties, mixed), route);
  assert.ok(page.paths.length > 0);
  // Native shadow painting retains the unshadowed foreground's local origin.
  if (name === "shadow") assert.deepEqual(page.paths, (await convert(document("dotted", "isolated"), route)).paths);
  for (const path of page.paths) {
    if (name === "rotation" && route === "command") assert.deepEqual(path.strokeMatrix?.slice(0, 4), [0, 1, -1, 0]);
    else if (name === "kerning" && route === "sync") assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, 80.501367, 708.35]);
    else if (name === "shadow") assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, 80.5, 708.35]);
    else assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, 0, 0]);
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps isolated wave output atomic on ${failure}`, async t => {
  const input = document("wavyDouble", "isolated"), previous = new TextEncoder().encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel pattern painting");
  let painted = false;
  if (failure === "cancel") {
    const patternUnderline = RetainedPdf.prototype.patternUnderline;
    t.mock.method(RetainedPdf.prototype, "patternUnderline", async function (this: RetainedPdf, ...args: Parameters<typeof patternUnderline>) {
      await patternUnderline.apply(this, args);
      painted = true; controller.abort(reason);
    });
  }
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (failure === "cancel") assert.equal(painted, true);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync"]) for (const following of ["single", "double", "dash"]) it(`keeps the pending isolated pattern origin before ${following} (${route})`, async () => {
  const control = await convert(document("dotted", "isolated"), route);
  const page = await convert(document("dotted", "isolated", "", false, following), route);
  assert.deepEqual(page.paths.filter(path => path.dashArray?.length === 1), control.paths);
});
