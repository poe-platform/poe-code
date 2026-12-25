import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";
import fixtures from "./fixtures/info-dictionary.json" with { type: "json" };

for (const fixture of fixtures.cases) {
  for (const operation of ["dump_data", "dump_data_utf8"] as const) {
    for (const output of [undefined, "-", "/report"]) {
      it(`matches PDFtk's ${fixture.name} Info dictionary in ${operation}, output=${output}`, async () => {
        const input = new TextEncoder().encode(fixture.pdf);
        const args = ["/in.pdf", operation, ...(output ? ["output", output] : [])];
        const expected = { exitCode: 0, stdout: output === "/report" ? "" : fixture.reports[operation], stderr: fixture.stderr };
        const files = new Map([["/in.pdf", input]]);
        expect(await runPdftkCli(args, files)).toEqual(expected);
        if (output === "/report") expect(new TextDecoder().decode(files.get(output))).toBe(fixture.reports[operation]);

        const fs = createMemoryFuseFileSystem();
        try {
          await mkdirFusePath(fs, "/scratch");
          await writeFuseFile(fs, "/in.pdf", input);
          const carrier = createCommandArguments(args);
          let stdout = "", stderr = "";
          const result = await createPdftkCommand().execute({
            command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          expect({ ...result, stdout, stderr }).toEqual(expected);
          if (output === "/report") expect(new TextDecoder().decode(await readFuseFile(fs, output))).toBe(fixture.reports[operation]);
          expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
        } finally { await fs.destroy(); }
      });
    }
  }
}
