import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

// LibreOffice 24.8 WASM records identical 24pt glyphs/origins for 32px and 24pt.
// Writer svxcss1.cxx at d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1
// truncates CSS pixel lengths before converting integer pixels to twips.
for (const route of ["command", "async", "sync"] as const) {
  for (const [pixels, points] of [[32, 24], [20, 15], [15.9, 11.25]] as const) {
    test(`HTML ${pixels}px matches ${points}pt PDF glyphs and positions (${route})`, async () => {
      const fs = createMemoryFuseFileSystem(), files = new Map<string, Uint8Array>();
      const outputs = [];
      for (const size of [`${pixels}px`, `${points}pt`]) {
        const source = new TextEncoder().encode('<!DOCTYPE html><html><head><meta charset="utf-8"></head>' +
          `<body><p style="font-size:${size}">Size marker</p>` +
          `<div style="font-family:Courier New;color:#f00;font-size:${size}"><p>A<span>B</span>` +
          '<span style="font-size:18.5pt">C</span>D</p></div></body></html>');
        files.set("/input.html", source);
        await writeFuseFile(fs, "/input.html", source);
        const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
        let stderr = "";
        const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
          await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
            signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
        assert.equal(pdf.pageCount, 1);
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        assert.equal(glyphs.map(g => g.unicode).join(""), "Size markerABCD");
        assert.ok(glyphs.slice(0, 11).every(g => g.fontSize === points && g.fontName === "Times-Roman"));
        assert.deepEqual(glyphs.slice(-4).map(g => [g.fontSize, g.fontName, g.color.r, g.color.g, g.color.b]),
          [points, points, 18.5, points].map(size => [size, "LiberationMono", 1, 0, 0]));
        outputs.push(glyphs.map(g => [g.unicode, g.fontSize, g.fontName, g.matrix, g.bbox, g.color]));
        assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
        assert.deepEqual(files.get("/input.html"), source);
      }
      assert.deepEqual(outputs[0], outputs[1]);
    });
  }
}

test("HTML pixel sizes honor Writer truncation, valid CSS and declaration precedence", () => {
  for (const [style, expected] of [
    ["FONT-SIZE:/* comment */32PX", 24],
    ["font-size:15.9px", 11.25],
    ["font-size:32px!important;font-size:12pt", 24],
    ["font-size:32px;font-size:18.5pt", 18.5],
    ["font-size:32px;font-size:-1px", 24],
    ["font-size:32px;font-size:1e999px", 24],
    ["font-size:32px;font-size:1073741823.5px", 24],
    ["font-size:32px;font-size:0px", 24],
    ["font-size:32px;font-size:0.9px", 24],
    ["font-size:32px;font-size:12px extra", 24],
    ["font-size:32px;font-size:2em", 24],
  ] as const) {
    assert.equal(parseHtmlBlocks(`<p style="${style}">Size</p>`)[0]!.styles?.[0]?.size, expected, style);
  }
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) {
  test(`pixel-sized HTML preserves source and existing output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = new TextEncoder().encode('<p style="font-size:32px">Size marker</p>'), previous = new TextEncoder().encode("previous PDF");
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel pixel-sized HTML");
    const command = createSofficeCommand({ limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {} });
    await assert.rejects(async () => command.execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() { if (failure === "cancellation") controller.abort(reason); } }, stderr: { async write() {} } }),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  });
}
