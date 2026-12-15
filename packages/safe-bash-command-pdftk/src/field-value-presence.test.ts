import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfMemoryBudget, parseFormDataBytes } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it } from "vitest";
import fixtures from "./fixtures/field-value-presence.json" with { type: "json" };
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

for (const mode of ["buffered", "sync", "retained"] as const) {
  it.each(fixtures.cases)(`preserves current value presence without changing FDF (${mode}): $name`, async fixture => {
    const input = Uint8Array.from(fixture.pdf, c => c.charCodeAt(0));
    const files = new Map([["in.pdf", input]]), fs = createMemoryFuseFileSystem();
    const budget = new PdfMemoryBudget(64 * 1024 * 1024);
    try {
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      for (const operation of ["dump_data_fields", "dump_data_fields_utf8", "generate_fdf"]) {
        const args = ["in.pdf", operation, "output", "out.txt"];
        let output: Uint8Array;
        if (mode === "retained") {
          await writeFuseFile(fs, "/out.txt", new TextEncoder().encode("KEEP"));
          const carrier = createCommandArguments(args); let stdout = "", stderr = "";
          const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget: budget,
            signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
          expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
          output = await readFuseFile(fs, "/out.txt");
          expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
          expect(budget.liveBytes).toBe(0);
        } else {
          files.set("out.txt", new TextEncoder().encode("KEEP"));
          const run = mode === "sync" ? runPdftkCliSync : runPdftkCli;
          expect(await run(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
          output = files.get("out.txt")!;
        }
        if (operation === "generate_fdf") {
          const name = fixture.report.split("FieldName: ")[1]!.split("\n")[0]!;
          expect(parseFormDataBytes(output)).toEqual(new Map([[name, [fixture.fdfValue]]]));
        } else expect(new TextDecoder().decode(output)).toBe(fixture.report);
      }
      expect(files.get("in.pdf")).toEqual(input);
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
    } finally { budget.close(); await fs.destroy(); }
  });
}
