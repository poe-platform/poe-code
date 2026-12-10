import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

it.each(["dump_data", "dump_data_utf8", "burst"])("escapes XML metadata in %s in both execution paths", async operation => {
  const doc = PdfDocument.create(); doc.addPage();
  doc.setTitle("'\"<>&ż😀");
  const info = doc.cos.resolveDict(doc.cos.infoRef)!;
  for (const key of ["CreationDate", "ModDate"]) dictSet(info, key, cosString("D:20000101000000+00'00'"));
  const bytes = doc.save(), args = ["in.pdf", operation];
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
  const reports = operation === "burst"
    ? [new TextDecoder().decode(files.get("doc_data.txt")!), new TextDecoder().decode(await readFuseFile(fs, "/doc_data.txt"))]
    : [direct.stdout, stdout];
  for (const report of reports) {
    const utf8 = operation.endsWith("_utf8");
    expect(report).toContain(`InfoKey: Title\nInfoValue: ${utf8 ? "'\"<>&ż😀" : "&apos;&quot;&lt;&gt;&amp;&#380;&#128512;"}\n`);
    for (const key of ["CreationDate", "ModDate"]) expect(report).toContain(`InfoKey: ${key}\nInfoValue: D:20000101000000+00${utf8 ? "'00'" : "&apos;00&apos;"}\n`);
  }
});
