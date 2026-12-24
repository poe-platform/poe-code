import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommands, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts.
// Later valid declarations win regardless of !important; zero creates no item.
// Each original PDF matches its single-height canonical and ODT reread.
const samples = [
  ["line-height:32pt!important;line-height:24pt;", [38.75, 62.75, 86.75, 110.75, 124.75]],
  ["line-height:24pt;line-height:32pt!important;", [38.75, 70.75, 102.75, 134.75, 148.75]],
  ["line-height:32pt!important;line-height:0pt;", [38.75, 70.75, 102.75, 134.75, 148.75]],
] as const;
const text = "Alpha " + Array.from({length: 40}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ");
const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;";

for (const route of ["soffice", "libreoffice", "sync", "async", "file"] as const)
for (const [override, expected] of route === "soffice" ? samples : samples.slice(0, 1))
test(`HTML PDF applies sequential valid line heights: ${override} (${route})`, async () => {
  const input = new TextEncoder().encode('<!DOCTYPE html><html><head><meta charset="utf-8"><style></style></head><body>' +
    `<p style="${style}text-align:left;">Before</p><p id="target" style="${style}line-height:32pt;${override}">${text}</p>` +
    `<p style="${style}text-align:left;">After</p></body></html>`);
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

test("HTML line-height priority preserves other CSS importance and ignores invalid overrides", () => {
  const block = parseHtmlBlocks('<div style="line-height:32pt!important;line-height:24pt"><p style="color:red!important;color:blue;font-size:12pt!important;font-size:18pt">Alpha</p></div>')[0]!;
  assert.deepEqual(block.lineSpacing, {line: 480, rule: "atLeast"});
  assert.equal(block.styles?.[0]?.color, "ff0000");
  assert.equal(block.styles?.[0]?.size, 12);
  for (const height of ["0", "0%", "0pt", "0px", "normal", "-24pt", "invalid", "24pt 32pt"]) {
    assert.deepEqual(parseHtmlBlocks(`<p style="line-height:32pt!important;line-height:${height}">Alpha</p>`)[0]!.lineSpacing,
      {line: 640, rule: "atLeast"}, height);
  }
});
