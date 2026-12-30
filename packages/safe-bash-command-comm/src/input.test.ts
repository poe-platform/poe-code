import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type CommandInput } from "safe-bash-contracts";
import { createCommCommand } from "./index.js";

// GNU coreutils 9.12, LC_ALL=C: shared stdin succeeds and prints totals.
for (const [name, args, stdin, expected] of [
  ["paired", ["-", "-"], "a\na\nb\nb\n", "\t\ta\n\t\tb\n"],
  ["empty", ["-", "-"], "", ""],
  ["total", ["--total", "-", "-"], "a\na\nb\nb\n", "\t\ta\n\t\tb\n0\t0\t2\ttotal\n"],
  ["empty total", ["--total", "-", "-"], "", "0\t0\t0\ttotal\n"],
  ["odd total", ["--total", "-", "-"], "a\na\nb\n", "\t\ta\nb\n1\t0\t1\ttotal\n"],
  ["binary", ["--total", "-", "-"], "\xff\n\xff\n", "\t\t\xff\n0\t0\t1\ttotal\n"],
  ["overlap", ["-12", "-", "-"], "a\na\nb\n", "a\n"],
  ["total only", ["-123", "--total", "-", "-"], "a\na\nb\nb\n", "0\t0\t2\ttotal\n"],
  ["NUL records", ["-z", "--total", "-", "-"], "a\0a\0b\0b\0", "\t\ta\0\t\tb\x000\t0\t2\ttotal\0"],
  ["empty delimiter", ["--output-delimiter=", "--total", "-", "-"], "a\na\nb\nb\n", "\0\0a\n\0\0b\n0\x000\x002\0total\n"],
  ["two files", ["--total", "/left", "/right"], "", "a\n\t\tb\n\tc\n1\t1\t1\ttotal\n"],
  ["stdin first", ["--total", "-", "/right"], "a\nb\n", "a\n\t\tb\n\tc\n1\t1\t1\ttotal\n"],
  ["stdin second", ["--total", "/left", "-"], "b\nc\n", "a\n\t\tb\n\tc\n1\t1\t1\ttotal\n"],
  ["same file twice", ["--total", "/left", "/left"], "", "\t\ta\n\t\tb\n0\t0\t2\ttotal\n"],
] as const) {
  test(`comm GNU 9.12 input completion: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/left", Buffer.from("a\nb\n"));
    await writeFuseFile(fs, "/right", Buffer.from("b\nc\n"));
    const bytes = Buffer.from(stdin, "latin1"), stdout: Buffer[] = [], stderr: Buffer[] = [];
    let live = 0;
    const result = await createCommCommand().execute({
      command: "comm", args: [...args], cwd: "/", env: { LC_ALL: "C" }, fs,
      stdin: { async *[Symbol.asyncIterator]() {
        const chunk = Buffer.alloc(3);
        for (let offset = 0; offset < bytes.length; offset += chunk.length) {
          const size = bytes.copy(chunk, 0, offset, offset + chunk.length);
          yield chunk.subarray(0, size);
        }
      } },
      stdout: { async write(chunk) { stdout.push(Buffer.from(chunk)); } },
      stderr: { async write(chunk) { stderr.push(Buffer.from(chunk)); } },
      signal: new AbortController().signal,
      memoryBudget: { reserve(size) {
        live += size;
        let released = false;
        return () => { assert.equal(released, false); released = true; live -= size; };
      } },
    });
    assert.equal(live, 0);
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.deepEqual(Buffer.concat(stdout), Buffer.from(expected, "latin1"));
    assert.equal(Buffer.concat(stderr).toString(), "");
  });
}

for (const separator of [10, 0]) {
  for (const bounded of [false, true]) {
    test(`comm preserves remaining descriptor bytes with separator=${separator}, readAvailable=${bounded}`, async () => {
      const bytes = Uint8Array.of(111, 110, 101, separator, 116, 119, 111, separator);
      let position = 0;
      const input: CommandInput = {
        get position() { return position; },
        async read(maxBytes) {
          const value = bytes.slice(position, position + maxBytes);
          position += value.length;
          return value.length ? { done: false, value } : { done: true, value: undefined };
        },
        ...(bounded ? { async readAvailable(maxBytes: number, signal: AbortSignal, delimiter?: number) {
          const end = delimiter === undefined ? -1 : bytes.indexOf(delimiter, position);
          return input.read(Math.min(maxBytes, end < 0 ? bytes.length - position : end + 1 - position), signal);
        } } : {}),
      };
      let stdout = "", stderr = "";
      const result = await createCommCommand().execute({
        command: "comm", args: [...(separator === 0 ? ["-z"] : []), "-", "missing"],
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(bytes), stdinInput: input,
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        signal: new AbortController().signal,
      });
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("missing"), stderr);
      assert.equal(stdout, "");
      assert.equal(position, 4);
      assert.deepEqual((await input.read(4, new AbortController().signal)).value, bytes.subarray(4));
    });
  }
}
