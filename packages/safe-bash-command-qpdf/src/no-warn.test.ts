import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const valid = readFileSync(new URL("../../pdf-ast/src/fixtures/qpdf-prefixed-table.pdf", import.meta.url)).subarray(14);
const headerEnd = valid.indexOf("\n") + 1;
const damaged = Buffer.concat([valid.subarray(0, headerEnd), Buffer.from("%junkjunkjunk\n"), valid.subarray(headerEnd)]);
const linearized = readFileSync(new URL("./fixtures/linearized-malformed.pdf", import.meta.url));
const missingRoot = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-issue18986.pdf", import.meta.url));
const cases = [
  { name: "rewrite", input: damaged, args: ["in.pdf", "out.pdf"], status: 3 },
  { name: "check", input: damaged, args: ["--check", "in.pdf"], status: 3 },
  { name: "linearized check", input: linearized, args: ["--check", "in.pdf"], status: 3 },
  { name: "check linearization", input: linearized, args: ["--check-linearization", "in.pdf"], status: 3 },
  { name: "show linearization", input: linearized, args: ["--show-linearization", "in.pdf"], status: 3 },
  { name: "fatal error", input: missingRoot, args: ["in.pdf", "out.pdf"], status: 2 }
];
for (const mode of ["sync", "async", "retained"]) for (const warningExit0 of [false, true]) for (const { name, input, args, status } of cases) {
  it(`--no-warn suppresses warnings and preserves ${name} status (${mode}, warningExit0=${warningExit0})`, async () => {
    const argv = ["--no-warn", ...args, ...(warningExit0 ? ["--warning-exit-0"] : [])];
    let result: { exitCode: number; stdout: string; stderr: string };
    let output: Uint8Array | undefined;
    if (mode === "retained") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const guarded = new Proxy(fs, { get(target, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
        const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
      } });
      const execution = await createQpdfCommand().execute({ command: "qpdf", args: argv, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      result = { ...execution, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
      if (name === "rewrite") output = await readFuseFile(fs, "/out.pdf");
      if (status === 2) assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["in.pdf", "scratch"]);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map<string, Uint8Array>([["in.pdf", input]]);
      result = await (mode === "sync" ? runQpdfCliSync : runQpdfCli)(argv, files);
      output = files.get("out.pdf");
      if (status === 2) assert.equal(output, undefined);
    }
    assert.equal(result.exitCode, status === 3 && warningExit0 ? 0 : status, result.stderr);
    if (status === 2) {
      assert.ok(result.stderr.includes("unable to find /Root dictionary"), result.stderr);
      assert.ok(!result.stderr.includes("WARNING:"), result.stderr);
      assert.equal(result.stdout, "");
    } else {
      assert.equal(result.stderr, "");
      assert.ok(!result.stdout.includes("No syntax or stream encoding errors"));
      if (name === "rewrite") {
        assert.equal(result.stdout, "");
        assert.equal(PdfDocument.load(output!).getPageCount(), PdfDocument.load(valid).getPageCount());
        assert.equal(runQpdfCliSync(["--check", "out.pdf"], new Map([["out.pdf", output!]])).exitCode, 0);
      } else if (name === "show linearization") assert.ok(result.stdout.startsWith("in.pdf: linearization data:\n"));
      else if (name.endsWith("check")) assert.ok(result.stdout.startsWith("checking in.pdf\n"));
    }
  });
}
