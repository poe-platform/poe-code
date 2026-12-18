import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

const input = JSON.stringify("a".repeat(80));
const limitDiagnostic = "jq: maxOutputBytes limit exceeded\n";

for (const maxOutputBytes of [100, 110, 111]) {
  test(`runtime errors share stdout's budget of ${maxOutputBytes} bytes`, async () => {
    const result = await run(["-c", '., error("x")'], input, { limits: { maxOutputBytes } });
    assert.equal(result.stdout, `${input}\n`);
    assert.equal(result.stderr, maxOutputBytes < 111 ? limitDiagnostic : "jq: error (at <stdin>:0): x\n");
    assert.equal(result.exitCode, 5);
  });
}

for (const [filter, diagnostic] of [
  ["debug", `["DEBUG:",${input}]\n`],
  ["stderr", "a".repeat(80)],
] as const) {
  for (const fits of [false, true]) {
    test(`${filter} and a later runtime error share an exact output budget (${fits})`, async () => {
      const runtimeDiagnostic = "jq: error (at <stdin>:0): x\n";
      const maxOutputBytes = Buffer.byteLength(diagnostic + runtimeDiagnostic) - (fits ? 0 : 1);
      const result = await run(["-c", `${filter} | error("x")`], input, { limits: { maxOutputBytes } });
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, diagnostic + (fits ? runtimeDiagnostic : limitDiagnostic));
      assert.equal(result.exitCode, 5);
    });
  }
}

for (const fits of [false, true]) {
  test(`deferred runtime errors charge the final line number before encoding (${fits})`, async () => {
    async function* chunks() {
      yield new TextEncoder().encode("\n".repeat(9) + input);
      yield new TextEncoder().encode("\n");
    }
    const result = await run(["-c", '., error("x")'], chunks(), { limits: { maxOutputBytes: fits ? 112 : 111 } });
    assert.equal(result.stdout, `${input}\n`);
    assert.equal(result.stderr, fits ? "jq: error (at <stdin>:10): x\n" : limitDiagnostic);
    assert.equal(result.exitCode, 5);
  });
}

test("queued runtime diagnostics reserve output bytes before subsequent results", async () => {
  const result = await run(["-c", 'if . == 0 then error("x") else . end'], `0 ${input}`, {
    limits: { maxOutputBytes: 100 },
  });
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "jq: error (at <stdin>:0): x\n" + limitDiagnostic);
  assert.equal(result.exitCode, 5);
});

test("admitted runtime diagnostics survive a later debug output limit", async () => {
  const result = await run(["-c", 'if . == 0 then error("x") else debug | empty end'], `0 ${input}`, {
    limits: { maxOutputBytes: 100 },
  });
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "jq: error (at <stdin>:0): x\n" + limitDiagnostic);
  assert.equal(result.exitCode, 5);
});

test("null-input diagnostics charge the unknown location and UTF-8 message exactly", async () => {
  const diagnostic = "jq: error (at <unknown>): é\n";
  const result = await run(["-n", 'error("é")'], "", { limits: { maxOutputBytes: Buffer.byteLength(diagnostic) } });
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, diagnostic);
  assert.equal(result.exitCode, 5);
});

test("deferred diagnostic overflow during parse-error cleanup reports the output limit", async () => {
  async function* chunks() {
    yield new TextEncoder().encode("\n".repeat(9) + input);
    yield new TextEncoder().encode("]\n");
  }
  const result = await run(["-c", '., error("x")'], chunks(), { limits: { maxOutputBytes: 111 } });
  assert.equal(result.stdout, `${input}\n`);
  assert.equal(result.stderr, limitDiagnostic);
  assert.equal(result.exitCode, 5);
});

test("deferred diagnostic overflow during halt cleanup reports the output limit", async () => {
  async function* chunks() {
    yield new TextEncoder().encode("\n".repeat(9) + input);
    yield new TextEncoder().encode("0\n");
  }
  const result = await run(["-c", 'if . == 0 then halt else ., error("x") end'], chunks(), {
    limits: { maxOutputBytes: 111 },
  });
  assert.equal(result.stdout, `${input}\n`);
  assert.equal(result.stderr, limitDiagnostic);
  assert.equal(result.exitCode, 5);
});
