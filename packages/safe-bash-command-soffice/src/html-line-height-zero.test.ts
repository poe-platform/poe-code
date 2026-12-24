import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts.
// Each original and its ODT reread matches the explicit 32pt canonical PDF:
// top-down baselines 38.75, 70.75, 102.75, 134.75, 148.75pt.
const samples = [
  ["line-height:0;", "90a1b7849518f21febf0f0a641b57d4ac4783c8dd2b83691a668d634fcb02810"],
  ["line-height:0%;", "bf666008c6fcaf0f504ce518442499759fa45f6ff8c41678ba3f72dc89a3849b"],
  ["line-height:0pt;", "306eddf18c726ba0d0a262676806d8450befdcc08fb739005013343eefdadecb"],
  ["line-height:0px;", "f15e638e6653c86ff56989ee32ef7cf7a032deff1d3b74660187b555f8fcc1c4"],
  ["line-height:normal;", "3c397e5107f54d49ad169fc0b96c3ea5b1b108879ab08e74771f606716730bcd"],
  ["line-height:32pt!important;line-height:0pt;", "8ad71bcb49a561b6144e14f8cf93053c8801d51854f815eac759286a71d5b486"],
  ["", "7682abf2df7e1e89e8700a645dc23f248cfdc29f550375958f8a68764bdea420"],
] as const;
const text = "Alpha " + Array.from({length: 40}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ");
const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;";

for (const route of ["command", "sync", "async", "file"] as const)
for (const [override, hash] of route === "command" ? samples : samples.slice(0, 1))
test(`HTML PDF retains prior line height after ${override || "no override"} (${route})`, async () => {
  const input = new TextEncoder().encode('<!DOCTYPE html><html><head><meta charset="utf-8"><style></style></head><body>' +
    `<p style="${style}text-align:left;">Before</p><p id="target"  style="${style}line-height:32pt;${override}">${text}</p>` +
    `<p style="${style}text-align:left;">After</p></body></html>`);
  assert.equal(createHash("sha256").update(input).digest("hex"), hash);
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
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    const output = route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    const baselines = [...new Set(page.glyphs.map(g => g.baselineY))];
    assert.deepEqual(baselines.map(y => Math.round((page.height - y) * 100) / 100), [38.75, 70.75, 102.75, 134.75, 148.75]);
    const lines = baselines.map(y => page.glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join(""));
    assert.deepEqual([lines[0], lines.at(-1)], ["Before", "After"]);
    assert.equal(lines.slice(1, -1).map(line => line.trimEnd()).join(" "), text);
  } finally {await fs.destroy();}
});

test("HTML zero line height preserves inherited spacing and leaves defaults and other CSS intact", () => {
  for (const zero of ["0", "0%", "0pt", "0px"]) {
    const [inherited, defaulted] = parseHtmlBlocks(`<div style="line-height:32pt"><p style="line-height:${zero};margin:2pt 0 6pt;text-align:right">Inherited</p></div>` +
      `<p style="line-height:${zero}">Default</p>`);
    assert.deepEqual(inherited!.lineSpacing, {line: 640, rule: "atLeast"});
    assert.equal(inherited!.spaceBefore, 2);
    assert.equal(inherited!.spaceAfter, 6);
    assert.equal(inherited!.alignment, "right");
    assert.deepEqual(defaulted!.lineSpacing, parseHtmlBlocks("<p>Default</p>")[0]!.lineSpacing);
    assert.deepEqual(parseHtmlBlocks(`<p style="line-height:2;line-height:${zero}">Proportional</p>`)[0]!.lineSpacing, {line: 480, rule: "auto"});
    assert.deepEqual(parseHtmlBlocks(`<p style="line-height:${zero}!important;line-height:32pt">Valid</p>`)[0]!.lineSpacing, {line: 640, rule: "atLeast"});
  }
});
