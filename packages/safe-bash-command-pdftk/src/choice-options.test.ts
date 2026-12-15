import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfMemoryBudget } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it } from "vitest";
import fixtures from "./fixtures/choice-options.json" with { type: "json" };
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

// Sort whole option records, keeping each display line with its export value.
const records = (report: string) => report.split("FieldStateOption: ").sort();

for (const retained of [false, true]) for (const operation of ["dump_data_fields", "dump_data_fields_utf8"] as const) {
  it.each(fixtures.cases)(`preserves choice export/display pairs in ${operation} (retained=${retained}): $name`, async fixture => {
    const input = Uint8Array.from(fixture.pdf, c => c.charCodeAt(0));
    const args = ["in.pdf", operation, "output", "out.txt"];
    const expected = records(fixture[operation]);
    if (!retained) {
      for (const run of [runPdftkCli, runPdftkCliSync]) {
        const files = new Map([["in.pdf", input]]);
        expect(await run(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        expect(records(new TextDecoder().decode(files.get("out.txt")))).toEqual(expected);
        expect(files.get("in.pdf")).toEqual(input);
      }
      return;
    }
    const fs = createMemoryFuseFileSystem(), budget = new PdfMemoryBudget(64 * 1024 * 1024);
    try {
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const carrier = createCommandArguments(args);
      const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget: budget,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
      expect(result.exitCode).toBe(0);
      expect(records(new TextDecoder().decode(await readFuseFile(fs, "/out.txt")))).toEqual(expected);
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect(budget.liveBytes).toBe(0);
    } finally { budget.close(); await fs.destroy(); }
  });
}
