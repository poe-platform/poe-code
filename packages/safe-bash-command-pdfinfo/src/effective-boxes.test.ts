import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPdfinfoCommand, runPdfinfoCli } from "./index.js";

for (const name of ["pdfinfo-effective-boxes", "pdfinfo-box-ranges"]) {
  const fixture = JSON.parse(readFileSync(new URL(`../../safe-bash-rust/tests/fixtures/${name}.json`, import.meta.url), "utf8")) as {
    pdf: string;
    cases: { name: string; args: string[]; status: number; stdout: string; stderr: string }[];
  };
  for (const retained of [false, true]) for (const sample of fixture.cases) {
    it(`reports effective boxes like Poppler: ${sample.name} (retained=${retained})`, async () => {
      const bytes = new Uint8Array(Buffer.from(fixture.pdf, "base64"));
      const original = bytes.slice();
      const expected = { exitCode: sample.status, stdout: sample.stdout, stderr: sample.stderr };
      if (!retained) {
        const files = new Map([["in.pdf", bytes], ["KEEP", new Uint8Array([42])]]);
        assert.deepEqual(await runPdfinfoCli(sample.args, files), expected);
        assert.deepEqual([...files.keys()], ["in.pdf", "KEEP"]);
        assert.deepEqual(files.get("KEEP"), new Uint8Array([42]));
      } else {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", bytes);
        await writeFuseFile(fs, "/KEEP", new Uint8Array([42]));
        let stdout = "", stderr = "";
        const result = await createPdfinfoCommand().execute({
          command: "pdfinfo", args: sample.args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, expected);
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), original);
        assert.deepEqual(await readFuseFile(fs, "/KEEP"), new Uint8Array([42]));
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      }
      assert.deepEqual(bytes, original);
    });
  }
}
