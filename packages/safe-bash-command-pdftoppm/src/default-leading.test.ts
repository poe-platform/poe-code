import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";
import { createPdftotextCommand, createPdftohtmlCommand, runPdftotextCli, extractPdfToTextBytes, runPdftohtmlCli, runPdftohtmlCliSync } from "safe-bash-command-pdftotext";

// Normalized corkami text-ws00max.pdf: Arial, 55pt, no TL or TD.
// Source: https://github.com/corkami/pocs/blob/6d277c83efdceb6916ee8c6efe6ff0639cc6193f/pdf/syntax/whitespace/text-ws00max.pdf
const input = readFileSync(new URL("../../pdf-ast/src/fixtures/default-leading.pdf", import.meta.url));
const text = "http://www.corkami.com";

for (const [command, create, asyncRun, syncRun, options, output] of [
  ["pdftoppm", createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync, ["-r", "72", "-png", "-singlefile"], "page.png"],
  ["pdftohtml", createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync, ["-c", "-s", "-noframes", "-i"], "page.html"],
] as const) {
  it(`${command} preserves default leading across retained and buffered APIs`, async () => {
    const doc = PdfDocument.load(input), page = doc.getPage(0);
    page.setRawContentStream(`q BT /F1 55 Tf 10 400 Td (${text}) Tj ET Q`);
    const args = [...options, "input.pdf", command === "pdftoppm" ? "page" : output];
    const expected = new Map<string, Uint8Array>([["input.pdf", doc.save()]]);
    expect(syncRun(args, expected).exitCode).toBe(0);
    const expectedOutput = expected.get(output)!;
    const html = new TextDecoder().decode(expectedOutput);
    if (command === "pdftohtml") expect(html).toContain("top:529px;");
    for (const show of [undefined, `T* (${text}) Tj`, `0 0 (${text}) "`, `0 TL (${text}) '`]) {
      if (show) page.setRawContentStream(`q BT /F1 55 Tf 10 400 Td ${show} ET Q`);
      const bytes = show ? doc.save() : input;
      for (const run of [asyncRun, syncRun]) {
        const files = new Map<string, Uint8Array>([["input.pdf", bytes]]);
        expect((await run(args, files)).exitCode).toBe(0);
        expect(files.get(output)).toEqual(expectedOutput);
      }
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.pdf", bytes);
      const argumentValues = createCommandArguments(args);
      const result = await create().execute({
        command, args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} },
      });
      expect(result.exitCode).toBe(0);
      expect(await readFuseFile(fs, "/" + output)).toEqual(expectedOutput);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
  });
}

it("pdftotext bbox uses zero default leading across retained and buffered APIs", async () => {
  const args = ["-bbox", "input.pdf", "page.html"];
  const check = (html: string) => {
    expect(html).toContain('yMin="352.510000"');
    expect(html).toContain('yMax="403.385000"');
    expect(html).toContain(text);
  };
  const doc = PdfDocument.load(input), page = doc.getPage(0);
  for (const show of [undefined, `T* (${text}) Tj`, `0 0 (${text}) "`, `0 TL (${text}) '`]) {
    if (show) page.setRawContentStream(`q BT /F1 55 Tf 10 400 Td ${show} ET Q`);
    const bytes = show ? doc.save() : input;
    for (const result of [extractPdfToTextBytes(bytes, args), await runPdftotextCli(args, new Map([["input.pdf", bytes]]))]) {
      expect(result.exitCode).toBe(0);
      check(result.output);
    }
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", bytes);
    const argumentValues = createCommandArguments(args);
    const result = await createPdftotextCommand().execute({
      command: "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write() {} },
    });
    expect(result.exitCode).toBe(0);
    check(new TextDecoder().decode(await readFuseFile(fs, "/page.html")));
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
});
