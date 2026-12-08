import { expect, it } from "vitest";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

it.each([
  ["in.pdf"],
  ["in.pdf", "output"],
  ["in.pdf", "cat", "1"],
  ["in.pdf", "cat", "1", "output"],
  ["in.pdf", "dump_data", "output"],
  ["in.pdf", "burst", "output"],
].map(args => ({ args })))("rejects missing output filenames: $args", async ({ args }) => {
  const doc = PdfDocument.create(); doc.addPage();
  const input = doc.save();
  for (const run of [runPdftkCli, runPdftkCliSync]) {
    const files = new Map([["in.pdf", input]]);
    const result = await run(args, files);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stdoutBytes?.length ?? 0).toBe(0);
    expect(result.stderr).toContain("output");
    expect([...files.keys()]).toEqual(["in.pdf"]);
  }
  const fs = createMemoryFileSystem(); await fs.writeFile("/in.pdf", input);
  const carrier = createCommandArguments(args);
  const output: Uint8Array[] = []; let errors = "";
  const result = await createPdftkCommand().execute({
    command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs.fuse!,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { output.push(bytes); } },
    stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
  });
  expect(result.exitCode).toBe(1);
  expect(output).toEqual([]);
  expect(errors).toContain("output");
  expect(await fs.readdir("/")).toEqual([{ name: "in.pdf", type: "file" }]);
});

it.each(["dump_data", "dump_data_utf8", "dump_data_fields", "dump_data_fields_utf8", "dump_data_annots", "dump_data_annots_utf8", "generate_fdf", "burst", "unpack_files"])("preserves default output for %s", async operation => {
  const doc = PdfDocument.create(); doc.addPage();
  const result = await runPdftkCli(["in.pdf", operation], new Map([["in.pdf", doc.save()]]));
  expect(result.exitCode, result.stderr).toBe(0);
});
