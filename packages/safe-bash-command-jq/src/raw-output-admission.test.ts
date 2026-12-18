import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./test-helpers.js";

for (const [flags, suffix] of [
  [["-nr"], "\n"],
  [["-nj"], ""],
  [["-n", "--raw-output0"], "\0"],
] as const) {
  for (const maxOutputBytes of [1, 4 + suffix.length]) {
    test(`raw ${flags.join(" ")} admits UTF-8 bytes before encoding (limit=${maxOutputBytes})`, async t => {
      const encode = t.mock.method(TextEncoder.prototype, "encode");
      const result = await run([...flags, '"éé"'], "", { limits: { maxOutputBytes } });
      const accepted = maxOutputBytes === 4 + suffix.length;
      assert.equal(result.exitCode, accepted ? 0 : 5);
      assert.equal(result.stdout, accepted ? `éé${suffix}` : "");
      assert.equal(result.stderr.includes("maxOutputBytes"), !accepted);
      const encodings = encode.mock.calls.filter(call => call.arguments[0]?.includes("éé"));
      assert.deepEqual(encodings.map(call => call.arguments[0]), accepted ? [`éé${suffix}`] : []);
      if (accepted) assert.equal(encodings[0]!.result?.byteLength, maxOutputBytes);
    });
  }
}

test("raw output checks the remaining budget before encoding the next result", async t => {
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const result = await run(["-nr", '"x", "éé"'], "", { limits: { maxOutputBytes: 6 } });
  assert.equal(result.exitCode, 5);
  assert.equal(result.stdout, "x\n");
  assert.ok(result.stderr.includes("maxOutputBytes"));
  assert.equal(encode.mock.calls.some(call => call.arguments[0]?.includes("éé")), false);
});

test("raw value limits retain precedence over output admission", async t => {
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const result = await run(["-nr", '"éé"'], "", { limits: { maxValueBytes: 3, maxOutputBytes: 1 } });
  assert.equal(result.exitCode, 5);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("maxValueBytes"));
  assert.equal(encode.mock.calls.some(call => call.arguments[0]?.includes("éé")), false);
});
