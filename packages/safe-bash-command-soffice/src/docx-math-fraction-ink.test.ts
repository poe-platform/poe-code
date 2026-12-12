import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const fraction = (num: string, den: string) => `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
const document = (equation: string, prose = false) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  (prose ? '<w:r><w:t>Before</w:t></w:r>' : '') + `<m:oMath>${equation}</m:oMath>` +
  (prose ? '<w:r><w:t>After</w:t></w:r>' : '') + '</w:p><w:sectPr><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>')});

// Horizontal coordinates recorded from Matbee 2.7.2 / LibreOffice WASM 24.8.8.
// Every ordinary and nested rule is 0.60pt high in the WASM PDFs.
// Vertical placement and numeral shaping have independent regressions.
const samples = [
  {name: "digits", text: "12", origins: [91.25, 91.30], bars: [[90.6, 97.9]]},
  {name: "variables", text: "xy", origins: [92.45, 92.85], bars: [[90.6, 99.45]]},
  {name: "nested", text: "123", origins: [92.45, 92.50, 92.35], bars: [[91.8, 99.1], [90.6, 100.3]]},
  {name: "function", text: "cosxy", origins: [90.15, 95.478, 101.478, 110.05, 110.45], bars: [[108.2, 117.05]]},
  {name: "reverse", text: "21", origins: [91.30, 91.25], bars: [[90.6, 97.9]], operands: ["2", "1"]},
  {name: "descenders", text: "gp", origins: [92.20, 92.55], bars: [[90.6, 99.45]], operands: ["g", "p"]},
  {name: "unequal", text: "188", origins: [94.40, 91.35, 97.35], bars: [[90.6, 104.15]], operands: ["1", "88"]}
];

for (const sample of samples)
it(`matches WASM fraction bars and operand origins (${sample.name})`, async () => {
  const input = sample.operands ? document(fraction(run(sample.operands[0]!), run(sample.operands[1]!))) :
    new Uint8Array(readFileSync(new URL(`./fixtures/math-stacked-fraction/math-${sample.name === "function" ? "function-fraction" : `stacked-fraction-${sample.name}`}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), sample.text);
    assert.ok(glyphs.every(g => g.fontSize === 12));
    assert.equal(paths.length, sample.bars.length);
    for (const path of paths) assert.ok(Math.abs(path.strokeWidth - 0.6) < 0.001, "12pt fractions use a 5% rule");
    const actualBars = paths.map(path => {
      const x = path.segments.flatMap(point => point.kind === "move" || point.kind === "line" ? [point.x] : []);
      return [Math.min(...x), Math.max(...x)];
    });
    // Function spacing is independent: compare its fraction relative to the bar.
    const offset = sample.name === "function" ? actualBars[0]![0]! - sample.bars[0]![0]! : 0;
    for (const [index, bar] of actualBars.entries()) for (const edge of [0, 1]) {
      assert.ok(Math.abs(bar[edge]! - offset - sample.bars[index]![edge]!) < 0.06,
        `bar ${index} edge ${edge}: ${bar[edge]! - offset}, expected ${sample.bars[index]![edge]}`);
    }
    for (let index = sample.name === "function" ? 3 : 0; index < glyphs.length; index++) {
      const actual = glyphs[index]!.matrix[4] - offset;
      assert.ok(Math.abs(actual - sample.origins[index]!) < 0.06,
        `${glyphs[index]!.unicode} origin: ${actual}, expected ${sample.origins[index]}`);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

// Different side bearings and a wide upper operand prevent character-specific fixes.
for (const [num, den, origins, width] of [
  ["f", "j", [1.7, 3.225], 7.05],
  ["W", "f", [1.2, 4.55], 12.75]
] as const)
it(`centers ${num}/${den} and clears adjacent prose`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", document(fraction(run(num), run(den)), true));
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const {glyphs, paths} = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), `Before${num}${den}After`);
    const points = paths[0]!.segments.flatMap(point => point.kind === "move" || point.kind === "line" ? [point.x] : []);
    const left = Math.min(...points), right = Math.max(...points);
    assert.ok(Math.abs(right - left - width) < 0.002);
    for (const [i, origin] of origins.entries())
      assert.ok(Math.abs(glyphs[i + 6]!.matrix[4] - (left - 0.6) - origin) < 0.002);
    assert.ok(glyphs[5]!.bbox[2] < left && glyphs[8]!.bbox[0] > right, "prose clears the rule");
    assert.ok(glyphs[5]!.bbox[2] < Math.min(...glyphs.slice(6, 8).map(g => g.bbox[0])));
    assert.ok(glyphs[8]!.bbox[0] >= Math.max(...glyphs.slice(6, 8).map(g => g.bbox[2])));
  } finally { await fs.destroy(); }
});

// Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM: the left scripts are
// 7.2pt and the fraction is a filled 0.35pt rectangle (rounded to twips).
for (const mode of ["command", "async", "sync"] as const)
it(`scales the fraction rule inside a left script (${mode})`, async () => {
  const input = document(`<m:sPre><m:sub>${run("3")}</m:sub><m:sup>${fraction(run("1"), run("2"))}</m:sup><m:e>${run("x")}</m:e></m:sPre>`);
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
    const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), "x312");
    assert.equal(glyphs[0]!.fontSize, 12);
    assert.ok(glyphs.slice(1).every(g => Math.abs(g.fontSize - 7.2) < 0.001));
    assert.equal(paths.length, 1);
    assert.ok(Math.abs(paths[0]!.strokeWidth - 0.36) < 0.001, "rule follows the script's 7.2pt size at 5%");
    assert.ok(Math.abs(paths[0]!.strokeWidth - 0.35) < 0.02, "matches the WASM rule within its twip rounding");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
  } finally { await fs.destroy(); }
});
