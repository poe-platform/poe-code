import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument, cosName, cosRef, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftohtmlCommand, createPdftotextCommand, runPdftohtmlCli, runPdftohtmlCliSync, runPdftotextCli } from "safe-bash-command-pdftotext";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

const input = readFileSync(new URL("../../pdf-ast/src/fixtures/unigb-vertical.pdf", import.meta.url));

it.each(["UniGB", "UniJIS"].flatMap(family => [false, true].map(horizontal => [family, horizontal] as const)))("preserves %s text and pixels across command and SDK routes, horizontal=%s", async (family, horizontal) => {
  const doc = PdfDocument.load(input), font = doc.cos.resolve(cosRef(4));
  if (font?.kind !== "dict") throw new Error("Expected font");
  dictSet(font, "Encoding", cosName(`${family}-UTF16-${horizontal ? "H" : "V"}`));
  const original = doc.save();
  dictSet(font, "ToUnicode", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    "1 begincodespacerange <0000> <ffff> endcodespacerange 1 beginbfrange <0020> <007e> <0020> endbfrange"
  ))));
  const labeled = doc.save();
  dictSet(font, "Encoding", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    `/WMode ${horizontal ? 0 : 1} def 1 begincodespacerange <0000> <ffff> endcodespacerange 1 begincidrange <0020> <007e> 1 endcidrange`
  ))));
  const control = doc.save(), renderArgs = ["-png", "-scale-to", "200", "-singlefile", "/input.pdf", "/page"];
  const expected = new Map([["/input.pdf", control]]);
  expect(runPdftoppmCliSync(renderArgs, expected).exitCode).toBe(0);
  for (const bytes of [original, labeled, control]) {
    for (const run of [runPdftoppmCli, runPdftoppmCliSync]) {
      const files = new Map([["/input.pdf", bytes]]);
      expect((await run(renderArgs, files)).exitCode).toBe(0);
      expect(files.get("/page.png")).toEqual(expected.get("/page.png"));
    }
    for (const [command, args] of [
      [createPdftoppmCommand(), renderArgs],
      ...[[], ["-layout"], ["-raw"], ["-bbox-layout"]].map(flags => [createPdftotextCommand(), [...flags, "/input.pdf", "-"]] as const),
      [createPdftohtmlCommand(), ["-xml", "-hidden", "-stdout", "/input.pdf"]],
    ] as const) {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", bytes);
      const argumentValues = createCommandArguments(args), stdout: Uint8Array[] = [];
      const result = await command.execute({
        command: command.name, args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout.push(chunk.slice()); } }, stderr: { async write() {} },
      });
      expect(result.exitCode).toBe(0);
      if (command.name === "pdftoppm") {
        expect(await readFuseFile(fs, "/page.png")).toEqual(expected.get("/page.png"));
        continue;
      }
      const outputs = [Buffer.concat(stdout).toString()];
      for (const run of command.name === "pdftotext" ? [runPdftotextCli] : [runPdftohtmlCli, runPdftohtmlCliSync]) {
        const result = await run(args, new Map([["/input.pdf", bytes]]));
        expect(result.exitCode).toBe(0);
        outputs.push("output" in result ? result.output : result.stdout);
      }
      for (const output of outputs) {
        if (horizontal && command.name === "pdftohtml") expect(output).toContain('left="15" width="98"');
        // Word grouping can differ between layouts; every visible letter must survive.
        const text = output.replace(/<[^>]*>/g, "").split(/\s+/).join("");
        expect(text).toContain("HelloWorld!");
      }
    }
  }
});
