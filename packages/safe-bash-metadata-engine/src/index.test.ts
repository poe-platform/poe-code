import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { MetadataBudget, metadataCommand, settings } from "./index.js";
test("metadata limits are optional", () => { assert.equal(settings().limits.maxDepth, Infinity); assert.equal(settings({ limits: { maxDepth: 2 } }).limits.maxDepth, 2); });

test("metadata limits accept undefined and Infinity while validating finite opt-ins", () => {
  const defaults = settings().limits;
  for (const [key, value] of Object.entries(defaults)) {
    assert.equal(value, Infinity, key);
    for (const disabled of [undefined, Infinity]) {
      assert.deepEqual(settings({ limits: { [key]: disabled } }).limits, defaults);
    }
    assert.deepEqual(settings({ limits: { [key]: 8 } }).limits, { ...defaults, [key]: 8 });
    for (const invalid of [-1, NaN, -Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => settings({ limits: { [key]: invalid } }), RangeError);
    }
  }
});

test("metadata argument count includes empty arguments and accepts the exact boundary", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const args of [["a", "b"], ["", ""]]) {
      const values = createCommandArguments(args);
      const context: CommandContext = {
        command: "stat", args: values.args, argumentValues: values, fs, cwd: "/", env: {},
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write() { assert.fail("unexpected output"); } },
        stderr: { async write() { assert.fail("unexpected diagnostic"); } },
      };
      assert.throws(() => new MetadataBudget(context, settings({ limits: { maxArguments: 1 } }).limits),
        (error: unknown) => error instanceof FsError && error.code === "EFBIG");
      assert.doesNotThrow(() => new MetadataBudget(context, settings({ limits: { maxArguments: 2 } }).limits));
      assert.doesNotThrow(() => new MetadataBudget(context, settings().limits));
      const { maxArguments: ignoredMaxArguments, ...limits } = settings().limits;
      assert.doesNotThrow(() => new MetadataBudget(context, limits));
    }
  } finally {
    await fs.destroy();
  }
});


test("metadata information shares invocation budgets without running the handler", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const name of ["stat", "chmod", "mktemp"]) {
      for (const flag of ["--help", "--version"]) {
        for (const limits of [{ maxArgumentBytes: 1 }, { maxOutputBytes: 1 }, {}]) {
          const values = createCommandArguments([flag]);
          let stdout = "", stderr = "";
          const command = metadataCommand(name, () => assert.fail("information must not run the handler"), settings({ limits }).limits);
          const result = await command.execute({
            command: name, args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
            stdin: toByteSource(""), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          if (Object.keys(limits).length) {
            assert.equal(result.exitCode, 1);
            assert.equal(stdout, "");
            assert.ok(stderr.includes("EFBIG"));
          } else {
            assert.equal(result.exitCode, 0);
            assert.ok(stdout.startsWith(flag === "--help" ? `Usage: ${name} ` : `${name} (safe-bash virtual implementation)`));
            assert.equal(stderr, "");
          }
        }
      }
    }
  } finally { await fs.destroy(); }
});

test("metadata output rejects oversized verbose text before encoding or writing", async (t) => {
  const fs = createMemoryFuseFileSystem();
  try {
    const values = createCommandArguments([]);
    const writes: Uint8Array[] = [];
    const context: CommandContext = {
      command: "chmod", args: values.args, argumentValues: values, fs, cwd: "/", env: {},
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { writes.push(bytes); } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    };
    const budget = new MetadataBudget(context, settings({ limits: { maxOutputBytes: 1 } }).limits);
    const encode = t.mock.method(TextEncoder.prototype, "encode");
    const encodeInto = t.mock.method(TextEncoder.prototype, "encodeInto");
    const message = `mode of '${"é界😀".repeat(16_384)}' changed from 0644 (rw-r--r--) to 0600 (rw-------)\n`;
    await assert.rejects(budget.output(message),
      (error: unknown) => error instanceof FsError && error.code === "EFBIG");
    assert.equal(encode.mock.callCount(), 0);
    assert.equal(encodeInto.mock.callCount(), 0);
    assert.deepEqual(writes, []);
    await budget.output("x");
    assert.deepEqual(writes, [Uint8Array.of(120)]);
  } finally { await fs.destroy(); }
});

test("metadata output uses the remaining UTF-8 byte budget and accepts exact fits", async (t) => {
  const fs = createMemoryFuseFileSystem();
  try {
    const values = createCommandArguments([]);
    for (const text of ["é", "界", "😀", "\ud800", "\udc00", Uint8Array.of(255, 0, 128)]) {
      const expected = typeof text === "string" ? new TextEncoder().encode(text) : text;
      const writes: Uint8Array[] = [];
      const context: CommandContext = {
        command: "chmod", args: values.args, argumentValues: values, fs, cwd: "/", env: {},
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { writes.push(bytes); } },
        stderr: { async write() { assert.fail("unexpected diagnostic"); } },
      };
      const budget = new MetadataBudget(context, settings({ limits: { maxOutputBytes: expected.byteLength + 1 } }).limits);
      await budget.output("é");
      const encode = t.mock.method(TextEncoder.prototype, "encode");
      const encodeInto = t.mock.method(TextEncoder.prototype, "encodeInto");
      await assert.rejects(budget.output(text),
        (error: unknown) => error instanceof FsError && error.code === "EFBIG");
      assert.equal(encode.mock.callCount(), 0);
      assert.equal(encodeInto.mock.callCount(), 0);
      assert.deepEqual(writes, [Uint8Array.of(195, 169)]);
      await budget.output(new Uint8Array(expected.byteLength - 1));
      await assert.rejects(budget.output("x"),
        (error: unknown) => error instanceof FsError && error.code === "EFBIG");
      const exact = new MetadataBudget(context, settings({ limits: { maxOutputBytes: expected.byteLength + 1 } }).limits);
      await exact.output("x");
      await exact.output(text);
      assert.deepEqual(writes.at(-1), expected);
      t.mock.restoreAll();
    }
  } finally { await fs.destroy(); }
});
