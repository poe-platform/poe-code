import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const mode of ["sync", "async", "command"] as const) {
  for (const [name, source, expected] of [
    ["reported PDF", String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\margl1440\margr1440\margt1440\margb1440\f0\fs24 Unicode: caf\u233? \u937?\par}`, "Unicode: café Ω"],
    ["mixed font PDF", String.raw`{\rtf1{\fonttbl{\f0\fmodern Courier New;}}\f0 A\u937?B}`, "AΩB"],
    ["scoped fallback counts", String.raw`{\rtf1\uc2 \u233??{\uc0\u937{\uc1\u233?}\u937}\u233??}`, "éΩéΩé"],
    ["escaped fallback bytes", String.raw`{\rtf1\uc2\u233\'3f\'3f\uc1\u937\{\u233\}\u937\\\u233\~\u937\tab X}`, "éΩéΩéΩX"],
    ["signed UTF-16 and surrogate pairs", String.raw`{\rtf1\u-10179?\u-8704? \u55357?\u56832? \u-255?}`, "😀 😀 ！"],
    ["group terminates fallback", String.raw`{\rtf1\uc2\u233?{X}\u937?}Y`, "éXΩY"],
    ["hidden Unicode", String.raw`{\rtf1{\*\unknown\uc0\u937}caf\u233?}`, "café"],
    ["source page boundary", `{\\rtf1${"\n".repeat(4086)}\\u233?\\u937?}`, "éΩ"]
  ] as const) it(`decodes RTF Unicode ${name} (${mode})`, async () => {
    const input = new TextEncoder().encode(source), original = input.slice();
    // Inspect PDF glyph mappings for the supplied reproduction; text keeps the
    // supplementary-plane test independent of the PDF font's glyph coverage.
    const format = name.endsWith("PDF") ? "pdf" : "txt";
    let output: Uint8Array;
    if (mode === "command") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.rtf", input);
      const command = createSofficeCommand();
      const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.rtf"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, `/output/input.${format}`);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    } else {
      const files = new Map([["/input.rtf", input]]);
      const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", format, "/input.rtf"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get(`/input.${format}`)!;
      assert.deepEqual(files.get("/input.rtf"), original);
    }
    const text = format === "pdf"
      ? PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("")
      : new TextDecoder().decode(output).trimEnd();
    assert.equal(text, expected);
    if (name === "mixed font PDF") {
      const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs[0]!.fontName, "LiberationMono");
      assert.equal(glyphs[2]!.fontName, "LiberationMono");
    }
  });
}
