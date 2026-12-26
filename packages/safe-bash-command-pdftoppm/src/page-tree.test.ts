import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftoppmCommand, createPdftocairoCommand, runPdftoppmCli, runPdftoppmCliSync, runPdftocairoCli, runPdftocairoCliSync } from "./index.js";

// openpreserve/format-corpus at 366f068cec399d0cdfd61fa473de3ab6dc858098:
// T02-01_004_document-catalog-incorrect-pages-reference.pdf (SHA256
// 3071d79c2d49c1faf222f25e2aa1cefbe16ec49d0ae5677dfc7c2546ea1abeeb).
// Catalog 5 references missing Pages 9; the real Pages 1 tree is orphaned.
const broken = new Uint8Array(readFileSync(new URL("./fixtures/missing-page-tree.pdf", import.meta.url)));
const empty = PdfDocument.create().save();
const doc = PdfDocument.create();
doc.addPage([8, 8]);
const valid = doc.save();
const diagnostic = "Command Line Error: Wrong page range given: the first page (1) can not be after the last page (0).\n";

for (const cairo of [false, true]) {
  for (const format of cairo ? ["png", "svg", "pdf", "ps", "eps"] : ["png"]) {
    const command = cairo ? createPdftocairoCommand() : createPdftoppmCommand();
    for (const retained of [false, true]) it(`${command.name} ${format} rejects unusable page trees before publication (retained=${retained})`, async () => {
      for (const input of [broken, empty]) for (const quiet of [false, true]) {
        const args = [`-${format}`, ...(format === "png" ? ["-singlefile", "-scale-to", "600"] : []), ...(quiet ? ["-q"] : []), "input.pdf", "out"];
        const original = new Uint8Array([1, 2, 3]);
        const output = `out.${format}`;
        if (retained) {
          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, "/input.pdf", input);
          await writeFuseFile(fs, `/${output}`, original);
          const carrier = createCommandArguments(args);
          let stderr = "", stdout = "";
          const result = await command.execute({ command: command.name, args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
            stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } } });
          if (input === broken && cairo && ["pdf", "ps", "eps"].includes(format)) expect(result.exitCode).toBe(1);
          else expect(result.exitCode, stderr).toBe(99);
          if (quiet) expect(stderr).toBe("");
          else if (result.exitCode === 99) expect(stderr).toBe(diagnostic);
          else expect(stderr).toContain("PDF Error:");
          expect(stdout).toBe("");
          expect(await readFuseFile(fs, `/${output}`)).toEqual(original);
          expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
          expect((await readFuseDirectory(fs, "/")).map(entry => entry.name).sort()).toEqual(["input.pdf", output, "scratch"].map(name => new TextEncoder().encode(name)).sort());
        } else {
          for (const run of cairo ? [runPdftocairoCli, runPdftocairoCliSync] : [runPdftoppmCli, runPdftoppmCliSync]) {
            const files = new Map([["input.pdf", input], [output, original]]);
            const result = await run(args, files);
            expect(result.exitCode).toBe(99);
            expect(result.stderr).toBe(quiet ? "" : diagnostic);
            expect(result.stdout).toBe("");
            expect(files).toEqual(new Map([["input.pdf", input], [output, original]]));
          }
        }
      }
    });
  }
  for (const run of cairo ? [runPdftocairoCli, runPdftocairoCliSync] : [runPdftoppmCli, runPdftoppmCliSync]) {
    it(`${run.name} preserves valid one-page ranges and rejects empty even-page selection`, async () => {
      for (const flags of [[], ["-o"], ["-l", "9"], ["-e"], ["-f", "2"]]) {
        const files = new Map([["input.pdf", valid]]);
        const result = await run(["-png", "-singlefile", "-r", "72", ...flags, "input.pdf", "out"], files);
        expect(result.exitCode).toBe(flags.includes("-f") || flags.includes("-e") ? 99 : 0);
        if (flags.includes("-e")) expect(result.stderr).toBe("Invalid even/odd page selection, no pages match criteria.\n");
        if (flags.includes("-e") || flags.includes("-f")) expect(files.has("out.png")).toBe(false);
        else expect(decodePng(files.get("out.png")!).width).toBe(8);
      }
    });
  }
}

for (const command of [createPdftoppmCommand(), createPdftocairoCommand()]) {
  it(`${command.name} retained rendering preserves one-page range and parity selection`, async () => {
    for (const flags of [[], ["-o"], ["-l", "9"], ["-e"], ["-f", "2"]]) {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.pdf", valid);
      const args = createCommandArguments(["-png", "-singlefile", "-r", "72", ...flags, "input.pdf", "out"]);
      let stderr = "";
      const result = await command.execute({ command: command.name, args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } } });
      expect(result.exitCode).toBe(flags.includes("-f") || flags.includes("-e") ? 99 : 0);
      if (flags.includes("-e")) expect(stderr).toBe("Invalid even/odd page selection, no pages match criteria.\n");
      if (flags.includes("-e") || flags.includes("-f")) expect((await readFuseDirectory(fs, "/")).map(entry => entry.name)).not.toContainEqual(new TextEncoder().encode("out.png"));
      else expect(decodePng(await readFuseFile(fs, "/out.png")).width).toBe(8);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
  });
}
