import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedPdf} from "./retained-pdf-storage.js";

const encode = (value: string) => new TextEncoder().encode(value);
const modes = {none: [false, false, false], outer: [true, false, true], middle: [false, true, false], all: [true, true, true], "paragraph-only": [false, false, false]};
function document(size: number, mode: keyof typeof modes, {split = false, longer = false, hidden = false, off = "0"} = {}) {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const texts = longer ? ["AV AT AR ".repeat(4), "AT AR AV ".repeat(4), "AR AV AT ".repeat(4)] : ["AV", "AT", "AR"];
  const run = (text: string, properties: string) => `<w:r><w:rPr><w:u w:val="none"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const runs = texts.flatMap((text, index) => (split ? [...text] : [text]).map(text => run(text, modes[mode][index] ? `<w:vanish w:val="${off}"/>` : ""))).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${ns}"><w:body><w:p><w:pPr>${hidden ? '<w:pStyle w:val="Hidden"/>' : ""}<w:rPr>${mode === "paragraph-only" ? '<w:vanish w:val="0"/>' : ""}</w:rPr></w:pPr>${hidden ? run("SECRET", "") : ""}${runs}${hidden ? run("SECRET", '<w:vanish/>') : ""}</w:p><w:sectPr><w:pgSz w:w="${longer ? 5760 : 12240}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${ns}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Hidden"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let bytes: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    bytes = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const read = fs.read.bind(fs), write = fs.write!.bind(fs);
      fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
      fs.write = async (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(value: Uint8Array) {stderr += new TextDecoder().decode(value);}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, stderr);
      fs.read = read; fs.write = write;
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
      bytes = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded actual @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0.
// Three Arial runs AV / AT / AR, no rStyle, differing only in vanish=0 presence.
const measured = [
  {size: 12, y: 708.75, continuous: [72.1, 80.092, 88.084, 96.076, 103.396, 111.388], separated: [72.1, 80.092, 88.1, 96.092, 103.45, 111.442]},
  {size: 24, y: 697.45, continuous: [72.1, 88.084, 104.068, 120.052, 134.692, 150.676], separated: [72.1, 88.084, 104.1, 120.084, 134.75, 150.734]}
];
for (const route of ["command", "sync"] as const) for (const sample of measured) for (const mode of Object.keys(modes) as (keyof typeof modes)[])
it(`preserves explicit visible PDF portions at ${sample.size}pt (${mode}, ${route})`, async () => {
  const page = await convert(document(sample.size, mode), route);
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "AVATAR");
  assert.equal(page.paths.length, 0);
  const x = mode === "outer" || mode === "middle" ? sample.separated : sample.continuous;
  for (const [index, glyph] of page.glyphs.entries()) {
    assert.ok(glyph.fontName.endsWith("LiberationSans"));
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
    assert.ok(Math.abs(glyph.matrix[4] - x[index]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]}, expected ${x[index]}`);
    assert.ok(Math.abs(glyph.baselineY - sample.y) < 0.0001);
  }
  assert.deepEqual(await convert(document(sample.size, mode, {split: true}), route), page);
});

for (const route of ["file", "async"] as const)
it(`preserves visible reset portions through the ${route} API`, async () => {
  assert.deepEqual(await convert(document(12, "outer"), route), await convert(document(12, "outer"), "command"));
});

for (const route of ["command", "sync"] as const) for (const off of ["0", "false", "off"])
it(`keeps direct visible resets over inherited hidden text (${off}, ${route})`, async () => {
  assert.deepEqual(await convert(document(12, "all", {hidden: true, off}), route), await convert(document(12, "all"), route));
});

for (const route of ["command", "sync"] as const)
it(`keeps equivalent runs continuous across wrapping (${route})`, async () => {
  const page = await convert(document(12, "all", {longer: true}), route);
  assert.ok(new Set(page.glyphs.map(glyph => glyph.baselineY)).size > 3);
  assert.deepEqual(await convert(document(12, "all", {longer: true, split: true}), route), page);
  assert.deepEqual(await convert(document(12, "none", {longer: true}), route), page);
  const separated = await convert(document(12, "outer", {longer: true}), route);
  assert.deepEqual(await convert(document(12, "outer", {longer: true, split: true}), route), separated);
  assert.equal(separated.glyphs.map(glyph => glyph.unicode).join(""), page.glyphs.map(glyph => glyph.unicode).join(""));
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`keeps visible reset PDF output atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel visible reset");
  const input = document(12, "outer"), previous = encode("saved PDF");
  let reached = false;
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancel") {
      const append = RetainedPdf.prototype.append;
      t.mock.method(RetainedPdf.prototype, "append", async function(this: RetainedPdf, value: string | Uint8Array) {
        await append.call(this, value);
        if (typeof value === "string" && value.includes(" 12 Tf\n")) {reached = true; controller.abort(reason);}
      });
    }
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal, limits,
      stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof RangeError);
    if (failure === "cancel") assert.ok(reached);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
