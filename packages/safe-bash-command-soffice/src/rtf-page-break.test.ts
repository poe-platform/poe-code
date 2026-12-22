import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const fixture = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\margl1440\margr1440\margt1440\margb1440\f0\fs24 First page\page Second page\par}`;

for (const mode of ["sync", "async", "command", "file"] as const) {
  // Both renderers cover every break; adapters retain styled pages and margins.
  for (const [name, source, pages] of [
    ["reference", fixture, ["First page", "Second page"]],
    ["repeated breaks", String.raw`{\rtf1 First\page\page Second\page Third\par}`, ["First", "", "Second", "Third"]],
    ["adjacent paragraphs", String.raw`{\rtf1 First\par\page\par Second\par\par}`, ["First", "Second"]],
    ["leading break", String.raw`{\rtf1\page First\par}`, ["", "First"]],
    ["hidden and escaped controls", String.raw`{\rtf1 First{\*\unknown\page Hidden}\\page\page Second}`, ["First\\page", "Second"]],
    ["scoped styles and margins", String.raw`{\rtf1{\fonttbl{\f0 Courier New;}}{\colortbl;\red255;}\margl2880\margt2880\f0\b\i\fs30\cf1 First\page Second{\plain Normal}\par}`, ["First", "SecondNormal"]]
  ] as const) if (mode === "sync" || mode === "command" || name === "scoped styles and margins") it(`preserves RTF page breaks: ${name} (${mode})`, async () => {
    const input = new TextEncoder().encode(source), original = input.slice();
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
    let output: Uint8Array;
    if (mode === "command" || mode === "file") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.rtf", input);
      const command = createSofficeCommand();
      const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}}) : await command.execute({command: command.name, cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/output/input.pdf");
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    } else {
      const files = new Map([["/input.rtf", input]]);
      const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/output/input.pdf")!;
      assert.deepEqual(files.get("/input.rtf"), original);
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, pages.length);
    for (const [page, expected] of pages.entries()) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), expected);
      if (!expected) continue;
      assert.equal(glyphs[0]!.matrix[4], name === "scoped styles and margins" ? 144.1 : 72.1);
      assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 1);
      if (name === "reference" || name === "scoped styles and margins") {
        assert.equal(glyphs[0]!.baselineY, pdf.getPage(0).evaluateDisplayList().glyphs[0]!.baselineY);
      }
      if (name === "scoped styles and margins") {
        const styled = page ? glyphs.slice(0, 6) : glyphs;
        assert.ok(styled.every(g => g.fontName === "LiberationMono-BoldItalic" && g.fontSize === 15));
        assert.ok(styled.every(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0));
        if (page) assert.ok(glyphs.slice(6).every(g => g.fontName === "LiberationMono" && g.fontSize === 12 && g.color.r === 0));
      }
    }
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`keeps RTF source and existing PDF on page-break ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(fixture), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController(), reason = new Error("cancel RTF page-break conversion");
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

it("keeps retained RTF page breaks and margins separate across repeated inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/one.rtf", new TextEncoder().encode(fixture));
  await writeFuseFile(fs, "/two.rtf", new TextEncoder().encode(String.raw`{\rtf1\margl2880 Other\par}`));
  const result = await runSofficeFileCli(["--convert-to", "pdf", "/one.rtf", "/two.rtf", "/one.rtf"], {
    filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
  });
  assert.equal(result.exitCode, 0);
  const one = PdfDocument.load(await readFuseFile(fs, "/one.pdf"));
  const two = PdfDocument.load(await readFuseFile(fs, "/two.pdf"));
  assert.equal(one.pageCount, 2);
  assert.equal(two.pageCount, 1);
  for (const [page, expected] of ["First page", "Second page"].entries()) {
    const glyphs = one.getPage(page).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), expected);
    assert.equal(glyphs[0]!.matrix[4], 72.1);
  }
  const glyphs = two.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Other");
  assert.equal(glyphs[0]!.matrix[4], 144.1);
});
