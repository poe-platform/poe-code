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
