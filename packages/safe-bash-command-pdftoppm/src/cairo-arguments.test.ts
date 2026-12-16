import { expect, it } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync } from "./index.js";

const document = PdfDocument.create();
document.addPage([2, 2]);
const input = document.save();
const existing = new TextEncoder().encode("preserve existing output");
const usage = "Usage: pdftocairo [options] <PDF-file> [<output-file>]\n";
// The documented Cairo command accepts one input and at most one output operand.
const invalid = [
  { args: ["-pdf", "-unknown-flag", "in.pdf", "out.pdf"], stderr: "Unknown option '-unknown-flag'\n" },
  { args: ["-pdf", "in.pdf", "out.pdf", "extra.pdf"], stderr: usage },
  { args: ["-pdf", "--", "in.pdf", "out.pdf", "extra.pdf"], stderr: usage },
];

it.each(invalid)("rejects $args without publishing or replacing output", async ({ args, stderr }) => {
  for (const run of [runPdftocairoCli, runPdftocairoCliSync]) {
    const files = new Map([["in.pdf", input], ["out.pdf", existing]]);
    expect(await run(args, files)).toEqual({ exitCode: 99, stdout: "", stderr });
    expect(files).toEqual(new Map([["in.pdf", input], ["out.pdf", existing]]));
    expect(await run(args, new Map())).toEqual({ exitCode: 99, stdout: "", stderr });
  }
});

it("validates retained PDF arguments before writing files or stdout", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/out.pdf", existing);
  try {
    for (const { args, stderr } of invalid) {
      const argumentValues = createCommandArguments(args), output: Uint8Array[] = [], errors: Uint8Array[] = [];
      const result = await createPdftocairoCommand().execute({
        command: "pdftocairo", args: argumentValues.args, argumentValues, fs, cwd: "/", env: { TMPDIR: "/scratch" },
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { output.push(bytes.slice()); } },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }, registerCleanup() {},
      });
      expect(result.exitCode).toBe(99);
      expect(output).toEqual([]);
      expect(Buffer.concat(errors).toString()).toBe(stderr);
      expect(await readFuseFile(fs, "/out.pdf")).toEqual(existing);
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
      expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "out.pdf"]);
    }
  } finally { await fs.destroy(); }
});

it("preserves supported PDF options, stdin/stdout, and escaped filenames", async () => {
  for (const args of [
    ["-pdf", "-o", "-f", "1", "-l", "1", "-origpagesizes", "in.pdf", "out.pdf"],
    ["-pdf", "-", "-"],
    ["-pdf", "--", "-input.pdf", "out.pdf"],
  ]) {
    const files = new Map([["in.pdf", input], ["-", input], ["-input.pdf", input]]);
    const result = await runPdftocairoCli(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(PdfDocument.load(result.stdoutBytes ?? files.get("out.pdf")!).pageCount).toBe(1);
  }
});
