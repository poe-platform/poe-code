import assert from "node:assert/strict";
import { test } from "node:test";
import { toByteSource } from "../../src/contracts/index.js";
import { shellValueBytes, shellValueFromBytes } from "../../src/contracts/value.js";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellInput } from "../../src/shell/input.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const length of [1024, 65536]) {
  test(`empty IFS reuses the decoded ${length}-character record`, async context => {
    const budget = new Budget(defaultLimits);
    const input = new ShellInput(toByteSource(`${"é".repeat(length)}\n`), budget);
    const decode = context.mock.method(TextDecoder.prototype, "decode");
    try {
      const record = await input.line(true);
      try {
        const before = budget.values.usage;
        for (const maximum of [1, 2, undefined]) {
          const fields = await record.fields("", maximum);
          assert.equal(fields.length, 1);
          assert.equal(fields[0]!.start, 0);
          assert.equal(fields[0]!.end, length * 2);
          assert.equal(fields[0]!.value, record.shellValue);
          assert.ok(Object.isFrozen(fields));
          assert.ok(Object.isFrozen(fields[0]));
        }
        const fullDecodes = decode.mock.calls.filter(call => call.arguments[0]?.byteLength === length * 2);
        assert.equal(fullDecodes.length, 1);
        assert.ok(budget.values.usage.bytes > before.bytes);
        assert.ok(budget.values.usage.bytes - before.bytes < 1024, "fields reserve metadata without another record copy");
        assert.ok(budget.values.usage.slots > before.slots);
        assert.deepEqual(await record.fields("", 0), []);
        await assert.rejects(record.fields("", -1), RangeError);
      } finally { await record.release(); }
      assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
      await assert.rejects(record.fields(""), /closed/);
    } finally { await input.close(); budget.close(); budget.values.close(); }
  });
}

test("redirected empty-IFS read decodes UTF-8 once and clears unused destinations", async context => {
  const { fs, shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  const length = 10000;
  await writeFuseFile(fs, "/data", new TextEncoder().encode(`${"é".repeat(length)}\n`));
  const decode = context.mock.method(TextDecoder.prototype, "decode");
  const result = await shell.exec('b=old; IFS= read -r a b </data; args "$?" "${#a}" "${a:0:1}" "$b"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), ["0", String(length), "é", ""]);
  assert.equal(decode.mock.calls.filter(call => call.arguments[0]?.byteLength === length * 2).length, 1);
});

for (const { name, stdin, options, value, status } of [
  { name: "raw whitespace", stdin: " \té🎈\\ \t\n", options: "-r", value: " \té🎈\\ \t", status: "0" },
  { name: "processed escapes", stdin: " \\ é\\\n🎈\\ \t\n", options: "", value: "  é🎈 \t", status: "0" },
  { name: "empty line", stdin: "\n", options: "-r", value: "", status: "0" },
  { name: "empty EOF", stdin: "", options: "-r", value: "", status: "1" },
  { name: "unterminated record", stdin: " \té🎈 \t", options: "-r", value: " \té🎈 \t", status: "1" },
]) {
  for (const array of [false, true]) {
    test(`empty-IFS ${array ? "array" : "destinations"} preserves ${name}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const script = array
        ? `rows=(old stale); IFS= read ${options} -a rows; args "$?" "\${rows[@]}"`
        : `a=old; b=stale; IFS= read ${options} a b; args "$?" "$a" "$b"`;
      const result = await shell.exec(script, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), array ? [status, ...(value ? [value] : [])] : [status, value, ""]);
    });
  }
}

test("empty byte-backed IFS preserves invalid UTF-8 and record ownership", async () => {
  const budget = new Budget(defaultLimits);
  const bytes = Uint8Array.of(32, 255, 195, 9);
  const input = new ShellInput(toByteSource(Uint8Array.of(...bytes, 10)), budget);
  const retained = budget.values.scope();
  try {
    const record = await input.line(true);
    try {
      const fields = await record.fields(shellValueFromBytes(new Uint8Array()), 2);
      assert.equal(fields[0]!.value, record.shellValue);
      retained.hold(fields[0]!.value);
      await record.release();
      assert.deepEqual(shellValueBytes(fields[0]!.value), bytes);
      assert.ok(budget.values.usage.bytes > 0);
    } finally { await record.release(); retained.close(); }
    assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
  } finally { retained.close(); await input.close(); budget.close(); budget.values.close(); }
});

test("empty-IFS fields preserve cancellation reasons and release reservations", async () => {
  const controller = new AbortController();
  const budget = new Budget(defaultLimits, controller.signal);
  const input = new ShellInput(toByteSource("é\n"), budget);
  const reason = new Error("cancel read fields");
  try {
    const record = await input.line(true);
    try {
      controller.abort(reason);
      await assert.rejects(record.fields("", 2), error => error === reason);
    } finally { await record.release(); }
    assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
  } finally {
    try { await input.close(); } catch (error) { assert.equal(error, reason); }
    budget.close(); budget.values.close();
  }
});

for (const limit of ["maxExpansionBytes", "maxExpansionFields"] as const) {
  test(`empty-IFS field metadata respects ${limit}`, async () => {
    const budget = new Budget({ ...defaultLimits, maxExpansionBytes: 4096, maxExpansionFields: 32 });
    const input = new ShellInput(toByteSource("é\n"), budget);
    const occupied = budget.values.scope();
    try {
      const record = await input.line(true);
      try {
        occupied.reserve(0, 0);
        const usage = budget.values.usage;
        occupied.reserve(limit === "maxExpansionBytes" ? 4096 - usage.bytes : 0,
          limit === "maxExpansionFields" ? 32 - usage.slots : 0);
        await assert.rejects(record.fields("", 2), error => error instanceof Error && error.message.includes(limit));
      } finally { await record.release(); occupied.close(); }
      assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
    } finally {
      occupied.close();
      try { await input.close(); } catch (error) { assert.equal(error, budget.signal.reason); }
      budget.close(); budget.values.close();
    }
  });
}
