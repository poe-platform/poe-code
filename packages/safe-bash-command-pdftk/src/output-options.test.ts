import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createPdftkCommand, runPdftkCli } from "./index.js";

it.each([
  ["flaten"], ["encrypt_256bit"], ["uncompress", "--this-is-invalid"],
  ["flatten", "compress", "unexpected"], ["allow", "Printing", "Prnting"],
].map(options => ({ options })))("rejects unknown output data $options without publishing", async ({ options }) => {
  const doc = PdfDocument.create(); doc.addPage();
  const field = doc.cos.allocateObject(cosDict({ T: cosString("name"), FT: cosName("Tx"), V: cosString("value"), Subtype: cosName("Widget"), Rect: cosArray([0, 0, 100, 20].map(value => cosNumber(value))) }));
  dictSet(doc.getPage(0).pageDict, "Annots", cosArray([field]));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
  const input = doc.save(), sentinel = new TextEncoder().encode("keep");
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/out.pdf", sentinel);
  const carrier = createCommandArguments(["in.pdf", "output", "out.pdf", ...options]);
  let stderr = "";
  const result = await createPdftkCommand().execute({
    command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() { throw new Error("unexpected output"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  expect(result.exitCode).toBe(1);
  expect(stderr).toBe(`Error: Unexpected data in output section: ${options.at(-1)}\n`);
  expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
  expect(await readFuseFile(fs, "/out.pdf")).toEqual(sentinel);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("preserves page operands and option-like filenames and passwords", async () => {
  const doc = PdfDocument.create(); doc.addPage();
  const files = new Map([["--input.pdf", doc.save()]]);
  const result = await runPdftkCli(["--input.pdf", "cat", "1", "output", "--output.pdf", "user_pw", "--secret", "owner_pw", "--owner", "allow", "Printing", "encrypt_128bit"], files);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(files.has("--output.pdf")).toBe(true);
  const read = await runPdftkCli(["--output.pdf", "input_pw", "--secret", "dump_data"], files);
  expect(read.exitCode, read.stderr).toBe(0);
  expect(read.stdout).toContain("NumberOfPages: 1");
});
