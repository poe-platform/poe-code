import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { toByteSource } from "safe-bash-contracts/io";
import { createMdqCommand, mdq } from "./index.js";

// mdq v0.10.0 accepts Linux-x64 usize widths, including the full u64 range.
for (const [width, expected] of [
  ["0", "hello\nworld\nagain\n"],
  ["12", "hello world\nagain\n"],
  ["9007199254740991", "hello world again\n"],
  ["9007199254740992", "hello world again\n"],
  ["18446744073709551615", "hello world again\n"]
] as const) {
  test(`mdq renders --wrap-width ${width}`, async () => {
    const output: Uint8Array[] = [], errors: Uint8Array[] = [];
    const result = await createMdqCommand().execute({
      command: "mdq", args: ["--wrap-width", width], cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: toByteSource(new TextEncoder().encode("hello world again\n")),
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(output).toString(), expected);
    assert.equal(Buffer.concat(errors).toString(), "");
  });
}

for (const limited of [false, true]) {
  test(`mdq SDK large wrap width preserves output limits: ${limited}`, async () => {
    const output: Uint8Array[] = [], errors: Uint8Array[] = [];
    const result = await mdq({
      command: "mdq", args: [], cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: toByteSource(new TextEncoder().encode("hello world again\n")),
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    }, { wrapWidth: 9007199254740992, limits: { outputBytes: limited ? 5 : Infinity } });
    assert.equal(result.exitCode, limited ? 1 : 0);
    assert.equal(Buffer.concat(output).toString(), limited ? "" : "hello world again\n");
    assert.equal(Buffer.concat(errors).toString(), limited ? "mdq: outputBytes limit exceeded\n" : "");
  });
}
