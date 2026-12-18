import assert from "node:assert/strict";
import test from "node:test";
import {
  createCommandArguments, shellValueFromBytes,
  type CommandArguments, type CommandContext,
} from "safe-bash-contracts";
import { createGetconfCommand } from "./index.js";

function invocation(argumentValues: CommandArguments) {
  const output = { stdout: "", stderr: "" };
  const context: CommandContext = {
    command: "getconf", args: argumentValues.args, argumentValues, cwd: "/", env: {},
    signal: new AbortController().signal,
    get fs(): never { return assert.fail("variable lookup must not access the filesystem"); },
    get stdin(): never { return assert.fail("variable lookup must not read stdin"); },
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, output };
}

test("getconf counts owned bytes without copying or charging admitted arguments again", async () => {
  for (const bytes of [Uint8Array.of(0xff), Uint8Array.of(0xef, 0xbf, 0xbd)]) {
    let admitted = false;
    const argumentValues = createCommandArguments([shellValueFromBytes(bytes)], {
      assertOpen() {},
      reserve() {
        assert.equal(admitted, false, "admission must not allocate another argument copy");
        return { commit() {}, release() {} };
      },
    });
    admitted = true;
    const { context, output } = invocation(argumentValues);
    const result = await createGetconfCommand({ limits: { maxArgumentBytes: 1 } }).execute(context);
    assert.deepEqual(result, { exitCode: bytes.length === 1 ? 2 : 1 });
    assert.deepEqual(output, { stdout: "", stderr: bytes.length === 1
      ? "getconf: Unrecognized variable `�'\n" : "getconf: argument budget exceeded\n" });
  }
});

test("getconf distinguishes invalid bytes from configured UTF-8 names, including aliases", async () => {
  for (const prefix of ["", "_SC_"]) {
    for (const bytes of [Uint8Array.of(0xff), Uint8Array.of(0xfe), Uint8Array.of(0xf0, 0x90, 0x80), Uint8Array.of(0xef, 0xbf, 0xbd)]) {
      const argumentValues = createCommandArguments(["--", shellValueFromBytes(
        Uint8Array.from([...new TextEncoder().encode(prefix), ...bytes]))]);
      const { context, output } = invocation(argumentValues);
      const result = await createGetconfCommand({ variables: { "�": "configured" } }).execute(context);
      const valid = bytes[0] === 0xef;
      assert.deepEqual(result, { exitCode: valid ? 0 : 2 });
      assert.deepEqual(output, { stdout: valid ? "configured\n" : "",
        stderr: valid ? "" : `getconf: Unrecognized variable \`${prefix}�'\n` });
    }
  }
});

test("getconf rejects a carrier with different argv identity before effects", async () => {
  for (const args of [["ARG_MAX"], ["--help"], ["NAME_MAX", "/"]]) {
    const { context, output } = invocation(createCommandArguments(args));
    Object.defineProperty(context, "args", { value: args });
    let reads = 0;
    await assert.rejects(async () => createGetconfCommand({ variables: {
      get CUSTOM() { reads++; return "configured"; },
    } }).execute(context), /Command argument identity/);
    assert.equal(reads, 0);
    assert.deepEqual(output, { stdout: "", stderr: "" });
  }
});

test("getconf preserves legacy string and owned UTF-8 argument lookup", async () => {
  for (const name of ["ARG_MAX", "é", "�"]) {
    for (const owned of [false, true]) {
      const { context, output } = invocation(createCommandArguments([shellValueFromBytes(new TextEncoder().encode(name))]));
      if (!owned) {
        Reflect.deleteProperty(context, "argumentValues");
        Object.defineProperty(context, "args", { value: [name] });
      }
      const result = await createGetconfCommand({ variables: { [name]: "configured" } })
        .execute(context);
      assert.deepEqual(result, { exitCode: 0 });
      assert.deepEqual(output, { stdout: "configured\n", stderr: "" });
    }
  }
});

test("getconf preserves allocation ownership when validating a replacement-containing name", async () => {
  const reason = new Error("argument copy denied");
  let admitted = false;
  const argumentValues = createCommandArguments([shellValueFromBytes(Uint8Array.of(0xff))], {
    assertOpen() {},
    reserve() {
      if (admitted) throw reason;
      return { commit() {}, release() {} };
    },
  });
  admitted = true;
  const { context, output } = invocation(argumentValues);
  await assert.rejects(async () => createGetconfCommand({ variables: { "�": "configured" } }).execute(context),
    error => error === reason);
  assert.deepEqual(output, { stdout: "", stderr: "" });
});
