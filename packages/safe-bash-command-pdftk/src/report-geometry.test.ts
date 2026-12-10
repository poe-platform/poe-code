import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

it.each(["dump_data", "dump_data_utf8", "file", "burst"])("rounds page geometry to three decimals in %s in both execution paths", async operation => {
  const doc = PdfDocument.create();
  doc.addPage([595.2756, 841.8898]);
  doc.addPage([595.303937007874, 841.889763779528]);
  doc.addPage([612, 792]);
  const offset = doc.addPage();
  dictSet(offset.dict, "MediaBox", cosArray([-0.0001, -10.1234, 100.0004, 200.9876].map(value => cosNumber(value))));
  const bytes = doc.save(), args = ["in.pdf", operation === "file" ? "dump_data" : operation, ...(operation === "file" ? ["output", "report.txt"] : [])];
  const files = new Map([["in.pdf", bytes]]);
  const direct = await runPdftkCli(args, files);
  expect(direct.exitCode).toBe(0);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", bytes);
  const carrier = createCommandArguments(args); let stdout = "", stderr = "";
  const streamed = await createPdftkCommand().execute({
    command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(streamed.exitCode).toBe(0); expect(stderr).toBe("");
  const reportFile = operation === "burst" ? "doc_data.txt" : operation === "file" ? "report.txt" : undefined;
  const reports = reportFile
    ? [new TextDecoder().decode(files.get(reportFile)!), new TextDecoder().decode(await readFuseFile(fs, `/${reportFile}`))]
    : [direct.stdout, stdout];
  for (const report of reports) {
    expect(report).toContain("PageMediaRect: 0 0 595.276 841.89\nPageMediaDimensions: 595.276 841.89\n");
    expect(report).toContain("PageMediaRect: 0 0 595.304 841.89\nPageMediaDimensions: 595.304 841.89\n");
    expect(report).toContain("PageMediaRect: 0 0 612 792\nPageMediaDimensions: 612 792\n");
    expect(report).toContain("PageMediaRect: 0 -10.123 100 200.988\nPageMediaDimensions: 100.001 211.111\n");
  }
});
