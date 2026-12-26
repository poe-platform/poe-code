import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, type ByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

// Recorded GNU sed 4.9 results in LC_ALL=C; no native process runs in CI.
const cases = [
  ["raw pattern", "732fff2f5a2f67", "61ff610a", "615a610a"],
  ["raw replacement", "732f612fff2f67", "61620a", "ff620a"],
  ["raw translation", "792f612fff2f", "61620a", "ff620a"],
  ["UTF-8", "732fc3a92f5a2f67", "c3a90a", "5a0a"],
  ["replacement character", "732fefbfbd2f5a2f67", "ffefbfbd0a", "ff5a0a"],
  ["ASCII", "732f612f5a2f67", "61620a", "5a620a"],
] as const;

function fragments(input: Uint8Array, size: number): ByteSource {
  return { async *[Symbol.asyncIterator]() {
    const buffer = new Uint8Array(size);
    for (let offset = 0; offset < input.length; offset += size) {
      const length = Math.min(size, input.length - offset);
      buffer.set(input.subarray(offset, offset + length));
      yield buffer.subarray(0, length);
      yield new Uint8Array();
    }
  } };
}

for (const [name, programHex, inputHex, expectedHex] of cases) {
  for (const form of ["positional", "--", "-e", "-eattached", "-be", "--expression", "--expression=", "-f"]) {
    for (const size of [64, 1, 3]) {
      test(`sed ${name}, ${form}, ${size}-byte fragments`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const program = Buffer.from(programHex, "hex");
        await writeFuseFile(fs, "/script", program);
        const raw = shellValueFromBytes(program);
        const args = form === "-f" ? ["-f", "/script"]
          : form === "positional" ? [raw]
          : form === "-eattached" || form === "-be" || form === "--expression="
            ? [shellValueFromBytes(Buffer.concat([Buffer.from(form === "-eattached" ? "-e" : form), program]))]
            : [form, raw];
        const values = createCommandArguments(args);
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await createSedCommand().execute({
          command: "sed", args: values.args, argumentValues: values,
          cwd: "/", env: { LC_ALL: "C" }, fs,
          stdin: fragments(Buffer.from(inputHex, "hex"), size),
          signal: new AbortController().signal,
          stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
          stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
        });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).length, 0);
        assert.equal(Buffer.concat(stdout).toString("hex"), expectedHex);
      });
    }
  }
}

test("sed preserves bytes across multiple expression forms", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const values = createCommandArguments([
    "-e", shellValueFromBytes(Buffer.from("732fff2f612f67", "hex")),
    shellValueFromBytes(Buffer.from("2d65792f612ffe2f", "hex")),
    shellValueFromBytes(Buffer.from("2d2d65787072657373696f6e3d732ffe2f5a2f67", "hex")),
  ]);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSedCommand().execute({
    command: "sed", args: values.args, argumentValues: values,
    cwd: "/", env: { LC_ALL: "C" }, fs,
    stdin: fragments(Buffer.from("ff0a", "hex"), 1), signal: new AbortController().signal,
    stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
    stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
  });
  assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
  assert.equal(Buffer.concat(stderr).length, 0);
  assert.equal(Buffer.concat(stdout).toString("hex"), "5a0a");
});
