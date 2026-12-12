import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/strict-catalogs.json", import.meta.url), "utf8")) as { cases: { size: { pdf: string } } };
const source = Buffer.from(fixtures.cases.size.pdf, "base64").toString();

// Independently checked against native QPDF 11.9.0 and the 12.4.2 fixture.
for (const size of [3, 4, 12]) {
  for (const operation of ["--show-object=trailer", "--show-npages", "out.pdf"]) {
    for (const flags of [[], ["--warning-exit-0"], ["--no-warn"], ["--no-warn", "--warning-exit-0"]]) {
      const input = Buffer.from(source.replace("/Size 12", `/Size ${size}`));
      const args = ["in.pdf", operation, ...flags];
      const status = size !== 4 && !flags.includes("--warning-exit-0") ? 3 : 0;
      const stdout = operation === "--show-npages" ? "0\n" : operation === "out.pdf" ? "" : `<< /Root 1 0 R /Size ${size} >>\n`;
      const warning = `WARNING: in.pdf: reported number of objects (${size}) is not one plus the highest object number (3)\n`;
      function check(result: { exitCode: number; stdout: string; stderr: string }): void {
        assert.equal(result.exitCode, status, result.stderr);
        assert.equal(result.stdout, stdout);
        if (size !== 4 && !flags.includes("--no-warn")) {
          assert.ok(result.stderr.startsWith(warning), result.stderr);
          assert.ok(result.stderr.includes("qpdf: operation succeeded with warnings"), result.stderr);
        } else assert.equal(result.stderr, "");
      }
      for (const run of [runQpdfCli, runQpdfCliSync]) {
        it(`validates trailer Size ${size} through ${run.name}: ${args.join(" ")}`, async () => {
          const files = new Map<string, Uint8Array>([["in.pdf", Buffer.from(input)], ["out.pdf", Buffer.from("KEEP")]]);
          check(await run(args, files));
          assert.deepEqual(files.get("in.pdf"), input);
          if (operation === "out.pdf") {
            const reopened = await run(["out.pdf", "--show-npages"], files);
            assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, "0\n", ""]);
          } else assert.deepEqual(files.get("out.pdf"), Buffer.from("KEEP"));
        });
      }
      it(`validates trailer Size ${size} through the public FUSE command: ${args.join(" ")}`, async () => {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input);
        await writeFuseFile(fs, "/out.pdf", Buffer.from("KEEP"));
        const out: Uint8Array[] = [], err: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({
          command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { out.push(bytes.slice()); } },
          stderr: { async write(bytes) { err.push(bytes.slice()); } }
        });
        check({ ...result, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() });
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), new Uint8Array(input));
        const output = await readFuseFile(fs, "/out.pdf");
        if (operation === "out.pdf") {
          const reopened = runQpdfCliSync(["out.pdf", "--show-npages"], new Map([["out.pdf", output]]));
          assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, "0\n", ""]);
        } else assert.deepEqual(output, new TextEncoder().encode("KEEP"));
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      });
    }
  }
}
