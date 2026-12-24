import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts:
// 40.5px matches the explicit 30pt canonical PDF and its ODT reread exactly.
// Top-down baselines: 38.75, 68.75, 98.75, 128.75, 142.75pt.
const samples = [["40.5px", 30], ["30pt", 30], ["32px", 24], ["24pt", 24], ["32pt", 32], ["14pt", 14]] as const;
const text = "Alpha " + Array.from({length: 40}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ");
const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;";

for (const route of ["command", "sync", "async", "file"] as const)
for (const [height, pitch] of route === "command" ? samples : samples.slice(0, 1))
test(`HTML PDF truncates pixel line height and preserves point controls: ${height} (${route})`, async () => {
  const input = new TextEncoder().encode('<!DOCTYPE html><html><head><meta charset="utf-8"><style></style></head><body>' +
    `<p style="${style}text-align:left;">Before</p><p id="target"  style="${style}line-height:32pt;line-height:${height};">${text}</p>` +
    `<p style="${style}text-align:left;">After</p></body></html>`);
  if (height === "40.5px") assert.equal(createHash("sha256").update(input).digest("hex"), "9ac5f14ceb4f82e934db91f61de554c2cf7caed2c91ac4cdc78c7d2dfd31545a");
  const original = input.slice(), files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(files.get("/input.html"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    const output = route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    const baselines = [...new Set(page.glyphs.map(g => g.baselineY))];
    assert.deepEqual(baselines.map(y => Math.round((page.height - y) * 100) / 100),
      [38.75, 38.75 + pitch, 38.75 + 2 * pitch, 38.75 + 3 * pitch, 52.75 + 3 * pitch]);
    const lines = baselines.map(y => page.glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join(""));
    assert.deepEqual([lines[0], lines.at(-1)], ["Before", "After"]);
    assert.equal(lines.slice(1, -1).map(line => line.trimEnd()).join(" "), text);
  } finally {await fs.destroy();}
});

test("HTML pixel line heights truncate without changing fractional points, margins or font sizes", () => {
  for (const height of ["40.5px", "+40.5PX", String.raw`40.5p\78`]) {
    const block = parseHtmlBlocks(`<p style="line-height:${height};margin-left:40.5px;font-size:12.5pt">Alpha</p>`)[0]!;
    assert.deepEqual(block.lineSpacing, {line: 600, rule: "atLeast"}, height);
    assert.equal(block.indent?.left, 30.4);
    assert.equal(block.styles?.[0]?.size, 12.5);
  }
  assert.deepEqual(parseHtmlBlocks('<p style="line-height:30.5pt">Alpha</p>')[0]!.lineSpacing, {line: 610, rule: "atLeast"});
  for (const height of ["0.5px", "-0.5px", "0px"]) {
    assert.deepEqual(parseHtmlBlocks(`<p style="line-height:32pt;line-height:${height}">Alpha</p>`)[0]!.lineSpacing,
      {line: 640, rule: "atLeast"});
  }
});
