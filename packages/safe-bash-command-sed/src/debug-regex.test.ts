import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";
import cases from "./debug-regex-cases.json" with { type: "json" };

// Recorded GNU sed 4.9 output with LC_ALL=C; no native reference runs in tests.
for (const entry of cases) for (const bytewise of [false, true]) {
  test(`debug regex escapes ${entry.name}, ${bytewise ? "byte" : "record"} chunks`, async () => {
    const values = createCommandArguments(entry.args);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createSedCommand().execute({
      command: "sed", args: values.args, argumentValues: values,
      cwd: "/", env: { LC_ALL: "C" }, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: (async function* () {
        for (const block of entry.blocks) {
          const bytes = Buffer.from(block, "hex");
          if (bytewise) for (const byte of bytes) yield Uint8Array.of(byte);
          else yield bytes;
        }
      })(),
      stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
      stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
    });
    assert.equal(result.exitCode, entry.code);
    assert.equal(Buffer.concat(stderr).toString(), "");
    assert.equal(Buffer.concat(stdout).toString("hex"), entry.stdout);
  });
}
