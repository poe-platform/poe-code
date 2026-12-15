import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfMemoryBudget } from "../packages/pdf-ast/src/index.js";
import { trackAnonymousFiles } from "../packages/pdf-ast/testing/fuse.js";

for (const command of ["pdfimages", "pdfinfo"]) {
  const dependency = findPackageJSON("@poe-code/pdf-ast", new URL(`../packages/safe-bash-command-${command}/src/index.ts`, import.meta.url))!;
  vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
}
const { createPdfimagesCommand } = await import("../packages/safe-bash-command-pdfimages/src/index.js");
const { createPdfinfoCommand } = await import("../packages/safe-bash-command-pdfinfo/src/index.js");

it.each(["dangling-image", "font-resources/clean", "font-resources/fontless"])("reports %s image inventory while preserving metadata, input and scratch", async fixture => {
  const input = new Uint8Array(readFileSync(new URL(`../packages/pdf-ast/src/fixtures/${fixture}.pdf`, import.meta.url)));
  const original = input.slice();
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs);
  const memoryBudget = new PdfMemoryBudget(128 * 1024 * 1024);
  await writeFuseFile(fs, "/in.pdf", input);
  const seed = new TextEncoder().encode("unrelated file");
  await writeFuseFile(fs, "/seed", seed);
  try {
    for (const command of [createPdfimagesCommand(), createPdfinfoCommand()]) {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: command.name, args: command.name === "pdfimages" ? ["-list", "in.pdf"] : ["in.pdf"],
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      if (command.name === "pdfimages" && fixture === "dangling-image") {
        expect(result.exitCode).toBe(1);
        expect(stderr).toContain("Cannot resolve XObject 'Im1' on page 1");
        expect(stdout).toBe("");
      } else {
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        if (command.name === "pdfinfo") expect(stdout).toContain("100 x 80 pts");
        else {
          const rows = stdout.trimEnd().split("\n").slice(2);
          expect(rows).toHaveLength(fixture === "font-resources/clean" ? 1 : 0);
          if (rows.length) expect(rows[0]).toBe("   1     0 image       1     1  rgb     3   8  image  no         5  0     6     6    3B 100%");
        }
      }
      expect(memoryBudget.liveBytes).toBe(0);
      expect(live.size).toBe(0);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(original);
      expect(await readFuseFile(fs, "/seed")).toEqual(seed);
      expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "scratch", "seed"]);
    }
    expect(input).toEqual(original);
  } finally { await fs.destroy(); }
});
