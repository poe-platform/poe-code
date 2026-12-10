import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

it.each([
  ["in.pdf", "cat", "1-2", "output", "in.pdf"],
  ["in.pdf", "output", "in.pdf"],
  ["A=other.pdf", "B=in.pdf", "cat", "A1", "output", "in.pdf"],
  ["A=in.pdf", "A=other.pdf", "shuffle", "A1", "output", "in.pdf"],
  ["in.pdf", "dump_data", "output", "in.pdf"],
  ["in.pdf", "generate_fdf", "output", "in.pdf"],
].map(args => ({ args })))("preserves every input when output matches a filename: $args", async ({ args }) => {
  const doc = PdfDocument.create();
  for (let page = 0; page < 5; page++) doc.addPage();
  const input = doc.save();
  for (const run of [runPdftkCli, runPdftkCliSync]) {
    const files = new Map([["in.pdf", input], ["other.pdf", input]]);
    const result = await run(args, files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("matches an input filename");
    expect(result.stdout).toBe("");
    expect(result.stdoutBytes?.length ?? 0).toBe(0);
    expect(files).toEqual(new Map([["in.pdf", input], ["other.pdf", input]]));
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/other.pdf", input);
  const carrier = createCommandArguments(args);
  const output: Uint8Array[] = []; let errors = "";
  const result = await createPdftkCommand().execute({
    command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { output.push(bytes); } },
    stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
  });
  expect(result.exitCode).toBe(1);
  expect(errors).toContain("matches an input filename");
  expect(output).toEqual([]);
  expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
  expect(await readFuseFile(fs, "/other.pdf")).toEqual(input);
  expect(PdfDocument.load(await readFuseFile(fs, "/in.pdf")).pageCount).toBe(5);
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "other.pdf"]);
});

it("rejects matching filenames before opening any input", async () => {
  for (const run of [runPdftkCli, runPdftkCliSync]) {
    const result = await run(["missing.pdf", "output", "missing.pdf"], new Map());
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("matches an input filename");
  }
});

it("allows stdin and stdout to both use the dash operand", async () => {
  const doc = PdfDocument.create(); doc.addPage();
  for (const run of [runPdftkCli, runPdftkCliSync]) {
    const result = await run(["-", "output", "-"], new Map([["-", doc.save()]]));
    expect(result.exitCode, result.stderr).toBe(0);
    expect(PdfDocument.load(result.stdoutBytes!).pageCount).toBe(1);
  }
});
