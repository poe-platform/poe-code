import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-pdfinfo/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdffontsCommand, createPdfinfoCommand, runPdffontsCliSync, runPdffontsCli } = await import("../packages/safe-bash-command-pdfinfo/src/index.js");

for (const fixture of ["dangling-font", "clean", "fontless"]) {
  it(`distinguishes ${fixture} font inventory without changing metadata or input`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`../packages/pdf-ast/src/fixtures/font-resources/${fixture}.pdf`, import.meta.url)));
    const original = input.slice();
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", input);
    const files = new Map([["in.pdf", input]]);
    const reports = [runPdffontsCliSync(["in.pdf"], files), await runPdffontsCli(["in.pdf"], files)];
    try {
      for (const command of [createPdffontsCommand(), createPdfinfoCommand()]) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: command.name, args: ["in.pdf"], cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        if (command.name === "pdffonts") reports.push({ ...result, stdout, stderr });
        else {
          expect(result.exitCode, stderr).toBe(0);
          expect(stderr).toBe("");
          expect(stdout).toContain("100 x 80 pts");
        }
      }
      for (const report of reports) {
        if (fixture === "dangling-font") {
          expect(report.exitCode).toBe(1);
          expect(report.stderr).toContain("F1");
          expect(report.stderr).toContain("98");
          expect(report.stdout).not.toContain("Helvetica");
        } else {
          expect(report.exitCode, report.stderr).toBe(0);
          expect(report.stderr).toBe("");
          const rows = report.stdout.trimEnd().split("\n").slice(2);
          expect(rows).toHaveLength(fixture === "clean" ? 1 : 0);
          if (fixture === "clean") {
            expect(rows[0]).toContain("Helvetica");
            expect(rows[0]).toContain("WinAnsi");
          }
        }
      }
      expect(input).toEqual(original);
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(original);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { await fs.destroy(); }
  });
}
