import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPrCommand, evalSyncPr } from "./index.js";
import cases from "./page-warning-cases.json" with { type: "json" };

// Recorded GNU coreutils 9.4 output, including EOF discovered on a page boundary.
for (const fixture of cases) {
  for (const quiet of [false, true]) {
    test(`pr starting page: ${fixture.name}, quiet=${quiet}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        for (const [path, contents] of Object.entries(fixture.files)) {
          await writeFuseFile(fs, `/${path}`, Buffer.from(contents));
        }
        const args = quiet ? ["-r", ...fixture.args] : fixture.args;
        const values = createCommandArguments(args);
        const input = Buffer.from(fixture.input);
        const original = Buffer.from(input);
        const expectedStderr = quiet ? fixture.stderr.replace("pr: missing: No such file or directory\n", "") : fixture.stderr;
        for (const chunkSize of [1, 11, 4096]) {
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const result = await createPrCommand().execute({
            command: "pr", args: values.args, argumentValues: values, cwd: "/",
            env: { LC_ALL: "C.UTF-8", TZ: "UTC" }, fs,
            stdin: { async *[Symbol.asyncIterator]() {
              for (let offset = 0; offset < input.length; offset += chunkSize) yield input.subarray(offset, offset + chunkSize);
            } },
            signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
          });
          assert.deepEqual({ exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, {
            exitCode: fixture.exitCode, stdout: fixture.stdout, stderr: expectedStderr,
          });
          assert.deepEqual(input, original);
        }
      } finally { await fs.destroy(); }
    });
  }

  test(`pr synchronous starting page: ${fixture.name}`, () => {
    const input = Buffer.from(fixture.input);
    const files: Record<string, string> = fixture.files;
    // Repeated evaluation must not cache away a required warning.
    for (let attempt = 0; attempt < 2; attempt++) {
      const output = evalSyncPr(input, fixture.args, path => files[path] === undefined ? undefined : Buffer.from(files[path]));
      if (fixture.stderr || fixture.input.includes("\f")) assert.equal(output, undefined);
      else assert.equal(output, fixture.stdout);
    }
  });
}
