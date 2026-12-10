import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "safe-bash-command-pdftotext";
import { expect, it } from "vitest";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

for (const command of ["pdftoppm", "pdftohtml"] as const) {
  it(`${command} ignores Link CA while preserving Square opacity in commands and both SDK paths`, async () => {
    const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
    const args = command === "pdftoppm"
      ? ["-png", "-r", "72", "-singlefile", "input.pdf", "page"]
      : ["-c", "-s", "-noframes", "-zoom", "1", "input.pdf", "page.html"];
    const output = command === "pdftoppm" ? "page.png" : "page001.png";
    const runSync = command === "pdftoppm" ? runPdftoppmCliSync : runPdftohtmlCliSync;
    const runAsync = command === "pdftoppm" ? runPdftoppmCli : runPdftohtmlCli;
    let opaque: Uint8Array | undefined;
    let blank: Uint8Array | undefined;
    for (const subtype of ["none", "Link", "Square"]) {
      for (const alpha of [undefined, 1, 0.399994, 0]) {
        const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
        if (subtype !== "none") dictSet(page.pageDict, "Annots", cosArray([cosDict({
          Subtype: cosName(subtype), Rect: numbers([20, 30, 80, 70]), C: numbers([1, 0.384308, 0]),
          ...(alpha === undefined ? {} : { CA: cosNumber(alpha) }),
          A: cosDict({ S: cosName("URI"), URI: cosString("https://www.mozilla.org/") })
        })]));
        const bytes = doc.save(), original = bytes.slice();
        const files = new Map([["input.pdf", bytes]]);
        expect(runSync(args, files).exitCode).toBe(0);
        const expected = files.get(output)!;
        expect(expected).toBeDefined();
        if (subtype === "none") blank = expected;
        if (subtype === "Link") {
          opaque ??= expected;
          expect(expected).toEqual(opaque);
          expect(expected).not.toEqual(blank);
        }
        if (subtype === "Square") {
          if (alpha === 0) expect(expected).toEqual(blank);
          else {
            expect(expected).not.toEqual(blank);
            if (alpha === 0.399994) {
              const image = decodePng(expected);
              expect(image.data.some((value, i) => i % 4 === 2 && value > 100 && value < 254)).toBe(true);
            }
          }
        }
        files.delete(output);
        expect((await runAsync(args, files)).exitCode).toBe(0);
        expect(files.get(output)).toEqual(expected);
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/input.pdf", bytes);
        const argumentValues = createCommandArguments(args);
        const instance = command === "pdftoppm" ? createPdftoppmCommand() : createPdftohtmlCommand();
        let stderr = "";
        const result = await instance.execute({ command, args: argumentValues.args, argumentValues,
          cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { write: async () => {} }, stderr: { write: async text => { stderr += text; } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(await readFuseFile(fs, `/${output}`)).toEqual(expected);
        expect(await readFuseFile(fs, "/input.pdf")).toEqual(original);
        expect(bytes).toEqual(original);
      }
    }
  });
}
