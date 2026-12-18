import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { type HttpTransport, type NetworkLimits } from "safe-bash-network-engine/types";
import { createCurlCommand } from "./curl.js";

async function run(t: TestContext, args: string[], limits: Partial<NetworkLimits> = {}, allowed = true) {
  const fs = createMemoryFuseFileSystem();
  const lookup = t.mock.method(fs, "lookup");
  const open = t.mock.method(fs, "open");
  const read = t.mock.method(fs, "read");
  const invoke = t.mock.fn<NonNullable<CommandContext["invoke"]>>(() => { throw new Error("Unexpected helper"); });
  const authorize = t.mock.fn(() => allowed);
  const transport = t.mock.fn<HttpTransport>(async () => ({
    status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), async dispose() {},
  }));
  let stdout = "", stderr = "";
  const result = await createCurlCommand({ limits, authorize, transport }).execute({
    command: "curl", args, cwd: "/", env: {}, fs, invoke, signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { throw new Error("Unexpected stdin read"); } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(open.mock.callCount(), 0);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(invoke.mock.callCount(), 0);
  return { ...result, stdout, stderr, authorize, transport };
}

// curl 8.10.1 src/tool_getparam.c warns and ignores these obsolete options.
for (const option of ["random-file", "egd-file", "ntlm-wb"]) {
  test(`curl --${option} warns and performs an ordinary authorized GET`, async t => {
    const args = option === "ntlm-wb" ? [`--${option}`] : [`--${option}`, "/missing"];
    const result = await run(t, [...args, "https://example.test/"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "ok");
    assert.equal(result.stderr, `Warning: --${option} is deprecated and has no function anymore\n`);
    assert.equal(result.authorize.mock.callCount(), 1);
    assert.equal(result.transport.mock.callCount(), 1);
    const request = result.transport.mock.calls[0]!.arguments[0];
    assert.equal(request.url, "https://example.test/");
    assert.equal(request.method, "GET");
    assert.ok(!request.headers.some(([name]) => name.toLowerCase() === "authorization"));
  });
}

for (const option of ["random-file", "egd-file"]) {
  test(`curl --${option} accepts an attached nonexistent path`, async t => {
    const result = await run(t, [`--${option}=/missing`, "https://example.test/"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "ok");
    assert.equal(result.stderr, `Warning: --${option} is deprecated and has no function anymore\n`);
  });

  test(`curl --${option} still requires an operand`, async t => {
    const result = await run(t, ["https://example.test/", `--${option}`]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stderr, "curl: (2) Option requires an argument\n");
    assert.equal(result.transport.mock.callCount(), 0);
    assert.equal(result.authorize.mock.callCount(), 0);
  });
}

test("curl --ntlm-wb rejects an operand attached with equals", async t => {
  const result = await run(t, ["--ntlm-wb=helper", "https://example.test/"]);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stderr, "curl: (2) Unexpected option argument\n");
  assert.equal(result.transport.mock.callCount(), 0);
});

test("obsolete curl options retain authorization and input limits", async t => {
  const denied = await run(t, ["--ntlm-wb", "https://example.test/"], {}, false);
  assert.notEqual(denied.exitCode, 0);
  assert.equal(denied.authorize.mock.callCount(), 1);
  assert.equal(denied.transport.mock.callCount(), 0);
  const overLimit = await run(t, [...Array<string>(100).fill("--ntlm-wb"), "https://example.test/"], { maxBufferBytes: 64 });
  assert.equal(overLimit.exitCode, 2);
  assert.equal(overLimit.stderr, "curl: (2) Arguments exceed host buffer limit\n");
  assert.equal(overLimit.transport.mock.callCount(), 0);
  const repeated = await run(t, ["--ntlm-wb", "--ntlm-wb", "https://example.test/"], { maxBufferBytes: 64 });
  assert.equal(repeated.exitCode, 0, repeated.stderr);
  assert.equal(repeated.stderr, "Warning: --ntlm-wb is deprecated and has no function anymore\n".repeat(2));
});
