import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { limitsFor } from "safe-bash-network-engine/shared";
import { parseArguments } from "./args.js";
import { createCurlCommand } from "./index.js";

for (const option of ["--max-time", "-m", "--connect-timeout"]) {
  test(`${option} rejects decimal and hexadecimal timeout underflow`, () => {
    for (const magnitude of ["1e-999", "0x1p-9999", "1e-" + "9".repeat(400), "0x1p-" + "9".repeat(400)]) {
      for (const sign of ["", "+", "-"]) {
        const value = sign + magnitude;
        assert.throws(() => parseArguments([option, value, "https://example.test/a"], limitsFor()),
          { exitCode: 2 }, value);
      }
    }
  });

  test(`${option} preserves zero and truncates representable tiny timeouts to milliseconds`, () => {
    for (const value of ["0", "-0", "+0", "0e-999", "-0x0p-9999", "0x0p9999", "1e-300", "0x1p-1000", "0.0009"]) {
      const parsed = parseArguments([option, value, "https://example.test/a"], limitsFor());
      assert.equal(parsed.maxTimeMs, Infinity, value);
      assert.equal(parsed.connectTimeoutMs, undefined, value);
    }
    for (const maxTimeMs of [Infinity, 1]) {
      const parsed = parseArguments([option, "0.0019", "https://example.test/a"], limitsFor({ maxTimeMs }));
      assert.equal(option === "--connect-timeout" ? parsed.connectTimeoutMs : parsed.maxTimeMs, 1);
      const capped = parseArguments([option, "2", "https://example.test/a"], limitsFor({ maxTimeMs }));
      assert.equal(option === "--connect-timeout" ? capped.connectTimeoutMs : capped.maxTimeMs, Math.min(2000, maxTimeMs));
    }
    for (const value of ["1e999", "0x1p9999", "9007199254740992", "-0.0009"]) {
      assert.throws(() => parseArguments([option, value, "https://example.test/a"], limitsFor()), { exitCode: 2 }, value);
    }
  });
}

test("curl rejects timeout underflow before authorization or transport", async () => {
  let authorizations = 0, requests = 0;
  const command = createCurlCommand({
    authorize: () => { authorizations++; return true; },
    transport: async () => {
      requests++;
      return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), async dispose() {} };
    },
  });
  for (const [option, value] of [["--max-time", "1e-999"], ["--connect-timeout", "-0x1p-9999"]] as const) {
    const argumentValues = createCommandArguments([option, value, "https://example.test/a"]);
    const result = await command.execute({
      command: "curl", args: argumentValues.args, argumentValues, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 2);
  }
  assert.equal(authorizations, 0);
  assert.equal(requests, 0);
});
