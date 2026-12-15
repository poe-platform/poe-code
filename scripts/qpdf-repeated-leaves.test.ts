import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../packages/pdf-ast/src/index.js";

// Exercise the producer before advancing QPDF's published dependency pin.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli, runQpdfCliSync } = await import("../packages/safe-bash-command-qpdf/src/index.js");

// Recorded QPDF 12.4.2 recovery: Kids [3 4 4 5] represent PAGE 1, PAGE 2,
// PAGE 2, PAGE 3; selection 3,1 is PAGE 2, PAGE 1. The unique control is 1,2,3.
for (const repeated of [false, true]) for (const route of ["sync", "async", "command"] as const) {
  for (const operation of ["count", "rewrite", "select"] as const) {
    it(`${route}: ${operation} preserves ${repeated ? "repeated" : "unique"} source leaves`, async () => {
      const input = new Uint8Array(readFileSync(new URL(`../packages/pdf-ast/src/fixtures/repeated-leaf-${repeated ? "repeated-page" : "clean"}.pdf`, import.meta.url)));
      const order = repeated ? [1, 2, 2, 3] : [1, 2, 3];
      const sentinel = new TextEncoder().encode("KEEP");
      const args = operation === "count" ? ["--show-npages", "input.pdf"]
        : operation === "select" ? ["input.pdf", "--pages", ".", "3,1", "--", "output.pdf"]
        : ["input.pdf", "output.pdf"];
      const files = new Map([["input.pdf", input], ["output.pdf", sentinel]]);
      let output: Uint8Array, stdout: string;
      if (route === "command") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
        const chunks: Uint8Array[] = [], errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({
          command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        expect([0, 3], Buffer.concat(errors).toString()).toContain(result.exitCode);
        stdout = Buffer.concat(chunks).toString();
        output = await readFuseFile(fs, "/output.pdf");
        expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } else {
        const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        expect([0, 3], result.stderr).toContain(result.exitCode);
        stdout = result.stdout;
        output = files.get("output.pdf")!;
        expect(files.get("input.pdf")).toEqual(input);
      }
      if (operation === "count") {
        expect(stdout).toBe(`${order.length}\n`);
        expect(output).toEqual(sentinel);
        return;
      }
      const expected = operation === "select" ? [order[2], order[0]] : order;
      const document = PdfDocument.load(output);
      expect(document.getPageCount()).toBe(expected.length);
      for (const [index, number] of expected.entries()) {
        const page = document.getPage(index);
        expect(page.getMediaBox()).toEqual([0, 0, 240, 180]);
        expect(page.extractText()).toContain(`PAGE ${number}`);
        expect(new TextDecoder().decode(page.getRawContentStream())).toContain(
          number === 1 ? "1 0 0 rg" : number === 2 ? "0 1 0 rg" : "0 0 1 rg");
      }
    });
  }
}
