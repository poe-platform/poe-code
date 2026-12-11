import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const mode of ["command", "sync", "async"] as const) {
  async function convert(source: string) {
    const bytes = new TextEncoder().encode(source), files = new Map([["/input.txt", bytes]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.txt", bytes);
    const args = ["--headless", "--convert-to", "pdf", "/input.txt"];
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/input.txt") : files.get("/input.txt"), bytes);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "command" ? ["input.pdf", "input.txt"] : ["input.txt"]);
    return PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
  }
  for (const newline of ["\n", "\r\n"]) it(`preserves blank TXT line advances (${mode}, ${JSON.stringify(newline)})`, async () => {
    const control = (await convert(`Alpha${newline}Beta${newline}`)).getPage(0).evaluateDisplayList().glyphs;
    const advance = control[0]!.baselineY - control[5]!.baselineY;
    assert.ok(advance > 0);
    for (const blanks of [1, 2, 4]) {
      const pdf = await convert(newline.repeat(blanks) + "Alpha" + newline.repeat(blanks + 1) + "Beta" + newline);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), "AlphaBeta");
      assert.ok(Math.abs(control[0]!.baselineY - glyphs[0]!.baselineY - blanks * advance) < 0.01);
      assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[5]!.baselineY - (blanks + 1) * advance) < 0.01);
    }
  });
  it(`preserves terminal newlines at a TXT page boundary (${mode})`, async () => {
    const control = (await convert("Alpha\nBeta")).getPage(0).evaluateDisplayList().glyphs;
    const lines = Math.floor((control[0]!.baselineY - 72) / (control[0]!.baselineY - control[5]!.baselineY)) + 1;
    for (const newline of ["\n", "\r\n"]) {
      const source = Array<string>(lines).fill("Alpha").join(newline);
      assert.equal((await convert(source)).pageCount, 1);
      assert.equal((await convert(source + newline)).pageCount, 1);
      assert.equal((await convert(source + newline + newline)).pageCount, 2);
    }
    assert.equal((await convert("")).pageCount, 1);
  });
  it(`retains whitespace-only lines and CRLF across input chunks (${mode})`, async () => {
    const control = (await convert("Alpha\r\nBeta")).getPage(0).evaluateDisplayList().glyphs;
    const advance = control[0]!.baselineY - control[5]!.baselineY;
    // CR lands at byte 4095, LF begins the next retained input chunk.
    const pdf = await convert(" ".repeat(4095) + "\r\n\r\nBeta");
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Beta");
    assert.ok(Math.abs(control[0]!.baselineY - glyphs[0]!.baselineY - 2 * advance) < 0.01);
  });
}
