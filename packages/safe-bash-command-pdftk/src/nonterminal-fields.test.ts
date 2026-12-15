import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, getDocumentFormFields } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output";
import { expect, it } from "vitest";
import fixtures from "./fixtures/nonterminal-fields.json" with { type: "json" };
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

for (const mode of ["nested", "terminal", "widgets", "nonvisual", "empty-kids"] as const) {
  const input = Uint8Array.from(fixtures[mode], c => c.charCodeAt(0));
  const expected = mode === "terminal" ? fixtures.report.slice(0, 126).replace("group.answer", "answer") : mode === "nonvisual" ? fixtures.report.slice(0, 126) : fixtures.report;
  for (const operation of ["dump_data_fields", "dump_data_fields_utf8"]) {
    it(`reports children before parents without widget duplicates (${mode}, ${operation})`, async () => {
      const args = ["in.pdf", operation];
      for (const run of [runPdftkCli, runPdftkCliSync]) {
        const files = new Map([["in.pdf", input]]);
        expect(await run(args, files)).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
        expect(files.get("in.pdf")).toEqual(input);
      }
      // The SDK still enumerates terminal fields only.
      expect(getDocumentFormFields(PdfDocument.load(input).cos).map(field => field.name)).toEqual([mode === "terminal" ? "answer" : "group.answer"]);
      const fs = createMemoryFuseFileSystem(), budget = new PdfMemoryBudget(64 * 1024 * 1024);
      try {
        await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
        const carrier = createCommandArguments(args); let stdout = "";
        const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget: budget,
          signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write() {} } });
        expect(result.exitCode).toBe(0); expect(stdout).toBe(expected);
        expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        expect(budget.liveBytes).toBe(0);
      } finally { budget.close(); await fs.destroy(); }
    });
  }
}

for (const mode of ["nested", "nonvisual"] as const) for (const operation of ["dump_data_fields", "dump_data_fields_utf8"]) {
  const expected = mode === "nonvisual" ? fixtures.report.slice(0, 126) : fixtures.report;
  for (const limit of [expected.length - 1, expected.length, expected.length + 1]) it(`accounts the complete report before publication (${mode}, ${operation}, ${limit})`, async () => {
    const input = Uint8Array.from(fixtures[mode], c => c.charCodeAt(0)), keep = new TextEncoder().encode("KEEP");
    const fs = createMemoryFuseFileSystem(), budget = new PdfMemoryBudget(64 * 1024 * 1024);
    const cleanups: (() => void | Promise<void>)[] = [];
    try {
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.txt", keep);
      const carrier = createCommandArguments(["in.pdf", operation, "output", "out.txt"]); let charged = 0;
      const context = { command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget: budget,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }, registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); } };
      const refused = new Error("output byte limit");
      bindFileOutputBudget(context, sink => ({ async write(bytes) {
        if (charged + bytes.length > limit) throw refused;
        charged += bytes.length; await sink.write(bytes);
      } }));
      const run = createPdftkCommand().execute(context);
      if (limit < expected.length) await expect(run).rejects.toBe(refused);
      else { expect((await run).exitCode).toBe(0); expect(charged).toBe(expected.length); }
      for (const cleanup of cleanups) await cleanup();
      expect(await readFuseFile(fs, "/out.txt")).toEqual(limit < expected.length ? keep : new TextEncoder().encode(expected));
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect(budget.liveBytes).toBe(0);
    } finally { budget.close(); await fs.destroy(); }
  });
}
