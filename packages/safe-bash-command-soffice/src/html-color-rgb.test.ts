import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

// Writer CSS1Expression::GetColor, LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// integer channels clamp; percentages truncate before scaling; decimals scale by 255
// and truncate into an unsigned byte. The red case also has a recorded WASM PDF.
const colors = [
  ["rgb(255,0,0)", [255, 0, 0]],
  ["rgb(12,34,56)", [12, 34, 56]],
  ["RGB( 12 , 34 , 56 )", [12, 34, 56]],
  ["rgb(-10,300,128)", [0, 255, 128]],
  ["rgb(100%,50%,25%)", [255, 127, 63]],
  ["rgb(50.9%,25.9%,0.9%)", [127, 63, 0]],
  ["rgb(-10%,150%,50%)", [0, 255, 127]],
  ["rgb(0.5,0.25,1.0)", [127, 63, 255]],
  ["rgb(.5,1.5,256.5)", [127, 126, 255]],
  ["#ff0000", [255, 0, 0]],
  ["#f00", [255, 0, 0]],
] as const;

for (const route of ["command", "file", "async", "sync"] as const) {
  test(`HTML RGB colors reach PDF glyphs without changing source bytes (${route})`, async () => {
    const source = new TextEncoder().encode('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
      colors.map(([color]) => `<p style="color:${color}">Color marker</p>`).join("") + '<p>Default</p></body></html>');
    const files = new Map([["/input.html", source]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.html", source);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
      const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } };
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
        route === "file" ? await runSofficeFileCli(args, { filesystem: fs, stdout, stderr }) :
        await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
      assert.deepEqual(files.get("/input.html"), source);
      const pdf = PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
      const glyphs = Array.from({ length: pdf.pageCount }, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat();
      assert.deepEqual(glyphs.map(g => [g.unicode, [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255))]),
        [...colors.flatMap(([, color]) => Array.from("Color marker", c => [c, color])), ...Array.from("Default", c => [c, [0, 0, 0]])]);
    } finally { await fs.destroy(); }
  });
}

test("HTML RGB inherits through blocks, honors inline precedence and restores surrounding colors", () => {
  const blocks = parseHtmlBlocks('<div style="color:rgb(12,34,56)"><p>A<span>B</span>' +
    '<span style="color:rgb(255,0,0)">C<span style="color:#0f0">D</span>E</span>F</p></div><p>G</p>');
  assert.deepEqual(blocks.map(block => block.styles?.map(style => [block.text!.slice(style.start, style.end), style.color])),
    [[["AB", "0c2238"], ["C", "ff0000"], ["D", "00ff00"], ["E", "ff0000"], ["F", "0c2238"]], [["G", undefined]]]);
  for (const style of ["color:#000;color:rgb(255,0,0)", "color:rgb(255,0,0)!important;color:#000",
    "color:#000!important;color:rgb(255,0,0)!important", "COLOR: /* comment */ RGB(255, 0, 0)"]) {
    assert.equal(parseHtmlBlocks(`<p style="${style}">A</p>`)[0]!.styles![0]!.color, "ff0000", style);
  }
});

test("invalid or unsupported HTML colors retain inherited and earlier valid colors", () => {
  for (const color of ["rgb()", "rgb(1,2)", "rgb(1,2,3,4)", "rgb(1,,3)", "rgb(1px,2,3)",
    "rgb(no,2,3)", "rgb(1/2/3)", "rgb(1,2,3) extra", "rgba(1,2,3,.5)", "not-a-color"]) {
    for (const style of [`color:${color}`, `color:rgb(12,34,56);color:${color}!important`]) {
      const [block] = parseHtmlBlocks(`<p style="color:#0c2238"><span style="${style}">A</span>B</p>`);
      assert.deepEqual(block!.styles?.map(s => [block!.text!.slice(s.start, s.end), s.color]), [["AB", "0c2238"]], style);
    }
    assert.equal(parseHtmlBlocks(`<p style="color:${color}!important;color:rgb(255,0,0)">A</p>`)[0]!.styles![0]!.color, "ff0000", color);
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const) {
  test(`RGB HTML preserves source and existing PDF on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    try {
      const source = new TextEncoder().encode('<p style="color:rgb(255,0,0)">Color marker</p>');
      const previous = new TextEncoder().encode("previous PDF"), reason = new Error("cancel RGB PDF");
      await writeFuseFile(fs, "/input.html", source);
      await writeFuseFile(fs, "/input.pdf", previous);
      const command = createSofficeCommand({ limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {} });
      await assert.rejects(async () => command.execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal, stdin: toByteSource(""),
        stdout: { async write() { if (failure === "cancel") controller.abort(reason); } }, stderr: { async write() {} } }),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } finally { await fs.destroy(); }
  });
}
