import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

// Supplied LibreOffice 24.8 WASM reference: Arial 12pt -> 7pt, raised 4.75pt.
const fixture = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\margl1440\margr1440\margt1440\margb1440\f0\fs24 Area: m{\super 2}\nosupersub\par}`;
const scoped = String.raw`{\rtf1{\fonttbl{\f0 Arial;}{\f1 Courier New;}}{\colortbl;\red255;}\f1\cf1\b\i A{\super B{\nosupersub C}D\nosupersub E\super F{\plain G}H}I\super J\nosupersub K}`;

for (const route of ["command", "async", "sync"] as const) {
  // Six sizes measured from the supplied LibreOffice 24.8 WASM PDFs.
  for (const [size, reduced, rise] of [[8, 4.6, 3.1], [10, 5.8, 3.95], [12, 7, 4.75], [14, 8.1, 5.6], [18, 10.4, 7.15], [24, 13.9, 9.45]] as const) {
    test(`RTF superscript matches WASM quantization at ${size}pt (${route})`, async () => {
      const input = new TextEncoder().encode(String.raw`{\rtf1\ansi{\fonttbl{\f0 Arial;}}\f0\fs${size * 2} A{\super 2}B}`);
      const fs = createMemoryFuseFileSystem(), files = new Map([["/sup.rtf", input]]);
      await writeFuseFile(fs, "/sup.rtf", input);
      const args = ["--convert-to", "pdf", "/sup.rtf"];
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
        await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0);
      const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/sup.pdf") : files.get("/sup.pdf")!);
      const [before, raised, after] = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
      assert.equal(raised!.fontSize, reduced);
      assert.ok(Math.abs(raised!.baselineY - before!.baselineY - rise) < 0.001);
      assert.equal(after!.fontSize, size);
      assert.equal(after!.baselineY, before!.baselineY);
    });
  }
  for (const [name, source, expected, raised] of [
    ["reference", fixture, "Area:m2", "2"],
    ["nested groups and resets", scoped, "ABCDEFGHIJK", "BDFHJ"],
    ["escaped text and hidden destinations", String.raw`{\rtf1 A{\super \'e9\{\}\\}{\*\unknown\super Hidden}Z}`, "Aé{}\\Z", "é{}\\"],
    ["switching script directions", String.raw`{\rtf1 A\super B\sub C\super D\nosupersub E}`, "ABCDE", "BD"],
    ["wrapped runs", String.raw`{\rtf1 ${"m{\\super 2}n ".repeat(32)}}`, "m2n".repeat(32), "2"]
  ] as const) test(`RTF superscript retains size, baseline and scoped formatting: ${name} (${route})`, async () => {
    const input = new TextEncoder().encode(source), fs = createMemoryFuseFileSystem(), files = new Map([["/sup.rtf", input]]);
    await writeFuseFile(fs, "/sup.rtf", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/sup.rtf"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
      await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/output/sup.pdf") : files.get("/output/sup.pdf")!);
    const glyphs = Array.from({ length: pdf.pageCount }, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs).flat().filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), expected);
    // Native default Times New Roman rises 4.7pt; the explicit Arial fixture rises 4.75pt.
    const rise = name === "reference" ? 4.75 : 4.7;
    let baseline = glyphs[0]!.baselineY;
    for (const glyph of glyphs) {
      const supertext = raised.includes(glyph.unicode), subtext = name === "switching script directions" && glyph.unicode === "C";
      if (name !== "reference" && name !== "nested groups and resets") assert.equal(glyph.fontName, "LiberationSerif");
      if (name === "wrapped runs" && glyph.unicode === "m") baseline = glyph.baselineY;
      assert.ok(Math.abs(glyph.fontSize - (supertext || subtext ? 7 : 12)) < (subtext ? 0.06 : 0.001), `${glyph.unicode} size: ${glyph.fontSize}`);
      assert.ok(name === "nested groups and resets" && supertext ? glyph.baselineY > baseline : Math.abs(glyph.baselineY - baseline - (supertext ? rise : subtext ? -1.1 : 0)) < 0.001, `${glyph.unicode} baseline shift: ${glyph.baselineY - baseline}`);
      if (name === "nested groups and resets") {
        assert.equal(glyph.fontName, glyph.unicode === "G" ? "LiberationSans" : "LiberationMono-BoldItalic");
        assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], glyph.unicode === "G" ? [0, 0, 0] : [1, 0, 0]);
      }
    }
    if (name === "wrapped runs") assert.ok(new Set(glyphs.filter(g => g.unicode === "m").map(g => g.baselineY)).size > 1);
    assert.deepEqual(await readFuseFile(fs, "/sup.rtf"), input);
    assert.deepEqual(files.get("/sup.rtf"), input);
  });
}

for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`RTF superscript preserves source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new TextEncoder().encode(fixture), previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  const reason = new Error("cancel RTF superscript");
  const command = createSofficeCommand({ limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {} });
  await assert.rejects(async () => command.execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write() { if (failure === "cancellation") controller.abort(reason); } }, stderr: { async write() {} } }),
  error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
