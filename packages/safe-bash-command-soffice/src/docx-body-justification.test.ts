import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import gridReference from "./fixtures/docx-body-justification/grid-glyphs.json" with {type: "json"};
import reference from "./fixtures/docx-body-justification/glyphs.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
async function convert(input: Uint8Array, mode: "sync" | "async" | "file" | "command") {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.docx", input]]);
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const read = fs.read.bind(fs), publish = fs.publish!.bind(fs), create = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs);
    const scratch = new Set<unknown>();
    fs.createAnonymous = async (...args) => {const entry = await create(...args); scratch.add(entry.fh); return entry;};
    fs.release = async (...args) => {scratch.delete(args[1]); return release(...args);};
    fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded retained input reads"); return read(...args);};
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {assert.ok(bytes.length <= 16384, "bounded publication chunks"); yield bytes;}
    })(), options);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    fs.read = read;
    assert.equal(scratch.size, 0, "retained scratch handles released");
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const retained = mode === "file" || mode === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["input.docx", "input.pdf"] : ["input.docx"]);
    const pdf = PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    return page.evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded @matbee/libreoffice-converter 2.7.2, gitHead
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No reference runtime in tests.
// Check the text-device origin independently of justification drift.
for (const mode of ["sync", "command"] as const) for (const {name, glyphs: expected} of reference)
test(`DOCX body justified space rounding: ${name} (${mode})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-body-justification/${name}.docx`, import.meta.url)));
  const {glyphs} = await convert(input, mode);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.map(glyph => glyph[0]).join(""));
  const origin = glyphs[0]!.matrix[4] - Number(expected[0]![1]);
  assert.ok(Math.abs(origin) < 0.001);
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontSize, 12);
    assert.ok(glyph.fontName?.includes(name.startsWith("Arial") ? "LiberationSans" : "LiberationMono"));
    assert.ok(Math.abs(792 - glyph.baselineY - Number(expected[index]![2])) < 0.001);
    // Unexpanded Arial controls retain their existing PDF space-width rounding.
    // Expanded origins follow the cumulative reference glyph-position grid.
    const tolerance = name.endsWith("left") || glyph.baselineY !== glyphs[0]!.baselineY ? 0.14 : 0.001;
    assert.ok(Math.abs(glyph.matrix[4] - Number(expected[index]![1]) - origin) < tolerance,
      `${name} glyph ${index}: x=${glyph.matrix[4]}, reference=${expected[index]![1]}, origin=${origin}`);
  }
});

for (const mode of ["async", "file"] as const) test(`DOCX body space rounding through ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-body-justification/Courier-n12-w360-both.docx", import.meta.url)));
  assert.deepEqual(await convert(input, mode), await convert(input, "command"));
});

function styledDocument(runs: readonly (readonly [string, string])[], width = 270, size = 12) {
  const font = `<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="${size * 2}"/>`;
  return createStoredZipArchive({"word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>'), "word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="both"/><w:ind w:right="' + (432 - width) * 20 + '"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>'
    + runs.map(([text, properties]) => `<w:r><w:rPr>${font}${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")
    + `<w:r><w:rPr>${font}</w:rPr><w:br/><w:t>Tail</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
}

for (const mode of ["sync", "command"] as const) {
  // Additional recorded WASM controls exercise half-point sizes and different
  // word counts, including a space budget exactly at a PDF-width boundary.
  for (const row of gridReference.filter(row => row.name.startsWith("size")))
  test(`DOCX cumulative body gap grid: ${row.name} (${mode})`, async () => {
    const text = Array(row.count).fill("aa").join(" ");
    const {glyphs} = await convert(styledDocument([[text, ""]], row.width, row.size), mode);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `${text}Tail`);
    const line = glyphs.filter(glyph => glyph.baselineY === glyphs[0]!.baselineY);
    assert.equal(line.length, row.glyphs.length);
    for (const [index, glyph] of line.entries()) {
      assert.equal(glyph.fontSize, row.size);
      assert.ok(Math.abs(glyph.matrix[4] - Number(row.glyphs[index]![1])) < 0.001,
        `${row.name} glyph ${index}: x=${glyph.matrix[4]}, reference=${row.glyphs[index]![1]}`);
    }
    assert.ok(glyphs.at(-1)!.baselineY < glyphs[0]!.baselineY, "the hard break keeps Tail on its own line");
  });
  for (const underline of ["single", "words"] as const) test(`DOCX positions ${underline} underlined body gaps (${mode})`, async () => {
    const {glyphs, paths} = await convert(styledDocument([[Array(12).fill("aa").join(" "), `<w:u w:val="${underline}"/>`]], 360), mode);
    const line = glyphs.filter(glyph => glyph.baselineY === glyphs[0]!.baselineY);
    assert.equal(line.map(glyph => glyph.unicode).join(""), Array(12).fill("aa").join(" "));
    const expected = gridReference.find(row => row.name === `underline-${underline}`)!.glyphs;
    assert.equal(line.length, expected.length);
    for (const [index, glyph] of line.entries())
      assert.ok(Math.abs(glyph.matrix[4] - Number(expected[index]![1])) < 0.001, `${underline} glyph ${index}`);
    assert.ok(paths.length > 0);
    for (let i = 2; i < line.length; i += 3) {
      const center = (line[i - 1]!.matrix[4] + line[i - 1]!.advanceWidth + line[i + 1]!.matrix[4]) / 2;
      const covered = paths.some(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && Math.abs(start.y - line[0]!.baselineY) < 3
          && center > start.x && center < end.x;
      });
      assert.equal(covered, underline === "single", "only continuous underlines cover the expanded gap");
    }
  });
  for (const boundary of ["leading", "trailing", "isolated"] as const) test(`DOCX preserves ${boundary} run-edge space placement (${mode})`, async () => {
    const rest = Array(11).fill("aa").join(" "), color = '<w:color w:val="AA2200"/>';
    const runs = boundary === "leading" ? [["aa", ""], [` ${rest}`, color]] as const
      : boundary === "trailing" ? [["aa ", ""], [rest, color]] as const
      : [["aa", ""], [" ", color], [rest, ""]] as const;
    const {glyphs} = await convert(styledDocument(runs), mode);
    const expected = gridReference.find(row => row.name === `boundary-${boundary}`)!.glyphs;
    const line = glyphs.filter(glyph => glyph.baselineY === glyphs[0]!.baselineY);
    assert.equal(line.length, expected.length);
    for (const [index, glyph] of line.entries())
      assert.ok(Math.abs(glyph.matrix[4] - Number(expected[index]![1])) < 0.001, `${boundary} glyph ${index}`);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `${Array(12).fill("aa").join(" ")}Tail`);
  });
}

for (const mode of ["sync", "command"] as const)
for (const boundary of ["leading", "trailing", "isolated"] as const)
test(`DOCX equivalent ${boundary} space seams retain the complete portion (${mode})`, async () => {
  const words = Array(12).fill("aa"), text = words.join(" ");
  const pieces = boundary === "leading" ? words.map((word, index) => (index ? " " : "") + word)
    : boundary === "trailing" ? words.map((word, index) => word + (index < words.length - 1 ? " " : ""))
    : [...text];
  const single = await convert(styledDocument([[text, ""]]), mode);
  const split = await convert(styledDocument(pieces.map(piece => [piece, ""])), mode);
  assert.equal(split.glyphs.length, single.glyphs.length);
  for (const [index, glyph] of split.glyphs.entries()) {
    const expected = single.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color], [expected.unicode, expected.fontName, expected.fontSize, expected.color]);
    for (const [coordinate, value] of [...glyph.matrix, ...glyph.bbox, glyph.advanceWidth].entries())
      assert.ok(Math.abs(value - [...expected.matrix, ...expected.bbox, expected.advanceWidth][coordinate]!) < 0.001, `glyph ${index} coordinate ${coordinate}`);
  }
});

for (const mode of ["file", "command"] as const) test(`DOCX body gap failure remains atomic (${mode})`, async () => {
  const input = styledDocument([[Array(12).fill("aa").join(" "), ""]]), saved = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    const limits = {maxOutputBytes: 10}, io = {stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => mode === "file" ? runSofficeFileCli(args, {filesystem: fs, limits, ...io})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io}), {message: "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input); assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const mode of ["sync", "command"] as const) test(`DOCX multi-space expansion follows recorded Writer origins (${mode})`, async () => {
  const text = Array(6).fill("aa").join("  ");
  const {glyphs} = await convert(styledDocument([[text, ""]]), mode);
  const line = glyphs.filter(glyph => glyph.baselineY === glyphs[0]!.baselineY);
  assert.equal(line.map(glyph => glyph.unicode).join(""), text);
  // LibreOffice 24.8 expands every authored space and rounds the final edge.
  const origins = [90.1, 97.3, 110.044, 128.38, 141.172, 148.372, 161.116, 179.452, 192.244, 199.444, 212.176, 230.524, 243.316, 250.516, 263.26, 281.596, 294.388, 301.588, 314.332, 332.668, 345.46, 352.66];
  assert.equal(line.length, origins.length);
  for (const [index, glyph] of line.entries())
    assert.ok(Math.abs(glyph.matrix[4] - origins[index]!) < 0.013, `glyph ${index}`);
  const last = line.at(-1)!;
  assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - 359.86) < 0.001);
});
