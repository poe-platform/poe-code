import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PDFDocument } from "pdf-lib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// QPDF 12.4.3 recorded results plus range-key identity controls from its parser.
// Page 2 inherits its initial 90-degree rotation.
const input = await readFile(new URL("./fixtures/rotation-options.pdf", import.meta.url));
const cases: { name: string; args: string[]; rotations: number[] | null }[] = JSON.parse(
  await readFile(new URL("./fixtures/rotation-options.json", import.meta.url), "utf8")
);

for (const route of ["sync", "retained", "async"] as const) for (const job of [false, true]) {
  // The async SDK uses the same buffered implementation as the sync SDK.
  for (const { name, args: flags, rotations } of route === "async"
    ? cases.filter(test => test.name === "repeated-flags" || test.name === "invalid-angle") : cases) {
    it(`${route}: ${job ? "job" : "CLI"} rotation options match QPDF for ${name}`, async () => {
      const args = job ? ["--job-json-file=job.json"] : ["in.pdf", ...flags, "out.pdf"];
      const jobBytes = new TextEncoder().encode(JSON.stringify({ inputFile: "in.pdf", outputFile: "out.pdf", rotate: flags.map(flag => flag.slice("--rotate=".length)) }));
      const keep = Buffer.from("KEEP");
      let output: Uint8Array;
      let result: { exitCode: number; stdout: string; stderr: string };
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input);
        await writeFuseFile(fs, "/out.pdf", keep);
        if (job) await writeFuseFile(fs, "/job.json", jobBytes);
        const carrier = createCommandArguments(args), errors: Uint8Array[] = [], stdout: Uint8Array[] = [];
        const execution = await createQpdfCommand().execute({
          command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } }
        });
        result = { exitCode: execution.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(errors).toString() };
        output = await readFuseFile(fs, "/out.pdf");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pdf")), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const files = new Map<string, Uint8Array>([["in.pdf", input], ["out.pdf", keep]]);
        if (job) files.set("job.json", jobBytes);
        result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        output = files.get("out.pdf")!;
        assert.deepEqual(files.get("in.pdf"), input);
      }
      assert.equal(result.exitCode, rotations ? 0 : 2, result.stderr);
      assert.equal(result.stdout, "");
      if (rotations) {
        assert.equal(result.stderr, "");
        const document = await PDFDocument.load(output);
        assert.deepEqual(document.getPages().map(page => page.getRotation().angle), rotations);
        assert.deepEqual(document.getPages().map(page => [page.getWidth(), page.getHeight()]), [[201, 117], [202, 117], [203, 117]]);
      } else {
        assert.match(result.stderr, /angle must be a multiple of 90/);
        assert.deepEqual(Buffer.from(output), keep);
      }
    });
  }
}
