import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PDFDocument } from "pdf-lib";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createPdftkCommand, runPdftkCliSync } from "./index.js";

const a = new Uint8Array(readFileSync(new URL("./fixtures/label-metadata.pdf", import.meta.url)));
const b = new Uint8Array(readFileSync(new URL("./fixtures/destinationless.pdf", import.meta.url)));
const sentinel = new TextEncoder().encode("KEEP");

for (const retained of [false, true]) {
  it.each([
    { declarations: ["A=a.pdf", "A=b.pdf"], selection: ["cat", "A"], duplicate: "A=b.pdf" },
    { declarations: ["A=a.pdf", "A=a.pdf"], selection: ["cat", "A"], duplicate: "A=a.pdf" },
    { declarations: ["AE=a.pdf", "B=b.pdf", "AE=b.pdf"], selection: ["cat", "AE"], duplicate: "AE=b.pdf" },
    { declarations: ["A=a.pdf", "B=a.pdf"], selection: ["shuffle", "A1", "B2"], duplicate: undefined },
    { declarations: ["A=a.pdf", "AE=b.pdf"], selection: ["cat", "AE1", "A2"], duplicate: undefined },
  ])(`validates input handles retained=${retained}: $declarations`, async ({ declarations, selection, duplicate }) => {
    const args = [...declarations, ...selection, "output", "out.pdf"];
    const files = new Map<string, Uint8Array>([["a.pdf", a.slice()], ["b.pdf", b.slice()], ["out.pdf", sentinel.slice()]]);
    let exitCode: number, stderr: string;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
      const carrier = createCommandArguments(args);
      stderr = "";
      const result = await createPdftkCommand().execute({
        command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() { throw new Error("unexpected output"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      exitCode = result.exitCode;
      for (const path of files.keys()) files.set(path, await readFuseFile(fs, `/${path}`));
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      await fs.destroy();
    } else {
      ({ exitCode, stderr } = runPdftkCliSync(args, files));
    }
    expect(files.get("a.pdf")).toEqual(a);
    expect(files.get("b.pdf")).toEqual(b);
    if (duplicate) {
      expect(exitCode, stderr).toBe(1);
      expect(stderr).toBe(`Error: Handle given here:\n      ${duplicate}\n   is already associated with:\n      a.pdf\n   Exiting.\n`);
      expect(files.get("out.pdf")).toEqual(sentinel);
    } else {
      expect(exitCode, stderr).toBe(0);
      const output = await PDFDocument.load(files.get("out.pdf")!);
      expect(output.getPageCount()).toBe(2);
    }
  });
}
