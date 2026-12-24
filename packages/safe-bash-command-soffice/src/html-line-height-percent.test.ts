import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommands, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import {docxLineAdvance, docxLineSpacing} from "./docx-line-spacing.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts.
// Original PDFs, integral-percentage canonicals and ODT rereads agree.
// The malformed initial 125% canonical is excluded; two fresh controls agree.
const samples = [
  ["121%", [38.75, 52.35, 68.8, 85.25, 102.1]],
  ["1.21", [38.75, 52.35, 68.8, 85.25, 102.1]],
  ["121.9%", [38.75, 52.35, 68.8, 85.25, 102.1]],
  ["123%", [38.75, 52.35, 69.05, 85.75, 102.85]],
  ["1.23", [38.75, 52.35, 69.05, 85.75, 102.85]],
  ["123.9%", [38.75, 52.35, 69.05, 85.75, 102.85]],
  ["1.239", [38.75, 52.35, 69.05, 85.75, 102.85]],
  ["122%", [38.75, 52.35, 68.9, 85.45, 102.4]],
  ["124%", [38.75, 52.35, 69.2, 86.05, 103.3]],
  ["125%", [38.75, 52.35, 69.35, 86.35, 103.75]],
  ["1.25", [38.75, 52.35, 69.35, 86.35, 103.75]],
  ["200%", [38.75, 52.35, 79.55, 106.75, 134.35]]
] as const;
const text = "Alpha " + Array.from({length: 40}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ");
const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;";

for (const route of ["soffice", "libreoffice", "sync", "async", "file"] as const)
for (const [height, expected] of route === "soffice" ? samples : samples.slice(0, 1))
test(`HTML PDF preserves imported integer percentages: ${height} (${route})`, async () => {
  const input = new TextEncoder().encode('<!DOCTYPE html><html><head><meta charset="utf-8"><style></style></head><body>' +
    `<p style="${style}text-align:left;">Before</p><p id="target"  style="${style}line-height:32pt;line-height:${height};">${text}</p>` +
    `<p style="${style}text-align:left;">After</p></body></html>`);
  if (height === "121%") assert.equal(createHash("sha256").update(input).digest("hex"), "e2e19230f8cb295c26e68798aa5c4c51a2a78f4367086469fb66fd63b4d5fd0a");
  const original = input.slice(), files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommands().find(command => command.name === route)!.execute({command: route, cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(files.get("/input.html"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    const output = route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    const baselines = [...new Set(page.glyphs.map(g => g.baselineY))];
    assert.deepEqual(baselines.map(y => Math.round((page.height - y) * 100) / 100), expected);
    const lines = baselines.map(y => page.glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join(""));
    assert.deepEqual([lines[0], lines.at(-1)], ["Before", "After"]);
    assert.equal(lines.slice(1, -1).map(line => line.trimEnd()).join(" "), text);
    assert.ok(page.glyphs.every(g => g.fontSize === 12));
  } finally {await fs.destroy();}
});

test("HTML quantizes percentages before layout while native DOCX still truncates 240ths", () => {
  for (const [height, pitch] of [["121%", 16.45], ["121.9%", 16.45], ["1.21", 16.45], ["123%", 16.7], ["1.239", 16.7]] as const) {
    const block = parseHtmlBlocks(`<div style="line-height:${height}"><p style="margin-left:12pt;font-size:18pt">Alpha</p></div>`)[0]!;
    assert.equal(docxLineAdvance(13.6, block.lineSpacing), pitch);
    assert.equal(block.indent?.left, 12);
    assert.equal(block.styles?.[0]?.size, 18);
  }
  assert.equal(docxLineAdvance(13.6, docxLineSpacing("290", "auto")), 16.3);
  assert.equal(docxLineAdvance(13.6, docxLineSpacing("295", "auto")), 16.55);
});

test("HTML ignores proportional heights that truncate to zero or exceed its bound", () => {
  for (const height of ["0.9%", "0.009", "-121%", "1e999%", "1e999", "1e9%", "1e9"]) {
    assert.deepEqual(parseHtmlBlocks(`<p style="line-height:32pt;line-height:${height}">Alpha</p>`)[0]!.lineSpacing,
      {line: 640, rule: "atLeast"}, height);
  }
});
