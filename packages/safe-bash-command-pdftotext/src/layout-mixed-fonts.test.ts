import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

for (const fixture of ["mixed-small-boundary", "small-left-4", "large-left-12"]) {
  test(`matches native mixed-font layout on all APIs (${fixture})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`../../pdf-ast/src/fixtures/layout-${fixture}.pdf`, import.meta.url))), original = input.slice();
    const args = ["-layout", "/input.pdf", "-"];
    const expected = "tudin line   tas line\n\f";
    const direct = extractPdfToTextBytes(input, args);
    const buffered = await runPdftotextCli(args, new Map([["/input.pdf", input]]));
    for (const result of [direct, buffered]) {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output, expected);
    }
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
    const argumentValues = createCommandArguments(args), chunks: Uint8Array[] = [];
    const retained = await createPdftotextCommand().execute({
      command: "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(retained.exitCode, 0);
    assert.equal(Buffer.concat(chunks).toString(), expected);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), original);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
