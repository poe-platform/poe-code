import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/qpdf-selection-parity.json", import.meta.url), "utf8")) as { name: string; pdf: string }[];
const damaged = new Uint8Array(Buffer.from(fixtures.find(fixture => fixture.name === "zeroPages")!.pdf, "base64"));
const sentinel = new TextEncoder().encode("KEEP");

for (const route of ["sync", "async", "retained"] as const) {
  for (const source of ["damaged", "valid", "--empty"] as const) for (const copy of [false, true]) {
    const empty = source !== "damaged";
    it(`${route}: ${source}: ${empty ? "empty PDF succeeds" : "empty recovery is fatal"} on ${copy ? "copy" : "page count"}`, async () => {
      const input = empty ? PdfDocument.create().save() : damaged;
      const args = [source === "--empty" ? "--empty" : "in.pdf", copy ? "out.pdf" : "--show-npages", "--warning-exit-0", "--no-warn"];
      const files = new Map<string, Uint8Array>([["in.pdf", input], ["out.pdf", sentinel]]);
      let result: { exitCode: number; stdout: string; stderr: string };
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const execution = await createQpdfCommand().execute({
          command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
        });
        result = { exitCode: execution.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
        for (const name of files.keys()) files.set(name, await readFuseFile(fs, `/${name}`));
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      }
      assert.deepEqual(files.get("in.pdf"), new Uint8Array(input));
      if (!empty || !copy) assert.deepEqual(files.get("out.pdf"), sentinel);
      else assert.equal(PdfDocument.load(files.get("out.pdf")!).getPageCount(), 0);
      assert.equal(result.exitCode, empty ? 0 : 2, result.stderr);
      assert.equal(result.stdout, empty && !copy ? "0\n" : "");
      assert.equal(result.stderr, empty ? "" : "qpdf: in.pdf: unable to find any pages while recovering damaged file\n");
    });
  }
}
