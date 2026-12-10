import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const input = readFileSync(new URL("../../pdf-ast/src/fixtures/qpdf-shared-images.pdf", import.meta.url));

for (const path of ["buffered", "sync", "retained"]) {
  for (const group of [1, 2, 3]) {
    it(`${path}: generates object streams in every split output for groups of ${group}`, async () => {
      const files = new Map<string, Uint8Array>([["in.pdf", input]]);
      const args = ["in.pdf", `--split-pages=${group}`, "--object-streams=generate", "out.pdf"];
      if (path === "retained") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input);
        const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({
          command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() { assert.fail("Unexpected stdout"); } },
          stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
        });
        assert.equal(result.exitCode, 0);
        assert.equal(Buffer.concat(errors).toString(), "");
        files.clear();
        for (const entry of await readFuseDirectory(fs, "/")) {
          if (new TextDecoder().decode(entry.name) !== "scratch") files.set(new TextDecoder().decode(entry.name), await readFuseFile(fs, `/${new TextDecoder().decode(entry.name)}`));
        }
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const result = await (path === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
      }
      const names = [];
      for (let start = 1; start <= 10; start += group) {
        const end = Math.min(10, start + group - 1);
        const range = group === 1 ? String(start).padStart(2, "0") : `${String(start).padStart(2, "0")}-${String(end).padStart(2, "0")}`;
        const name = `out-${range}.pdf`;
        names.push(name);
        const bytes = files.get(name)!;
        assert.equal(PdfDocument.load(bytes).getPageCount(), end - start + 1);
        const xref = await runQpdfCli([name, "--show-xref"], files);
        assert.equal(xref.exitCode, 0);
        assert.equal(xref.stderr, "");
        assert.ok(xref.stdout.includes(": compressed; stream = "), `${name}: ${xref.stdout}`);
      }
      assert.deepEqual([...files.keys()].sort(), ["in.pdf", ...names].sort());
      assert.deepEqual(Buffer.from(files.get("in.pdf")!), input);
    });
  }
}
