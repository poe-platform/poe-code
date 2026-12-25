import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { type HttpTransport, type NetworkLimits } from "safe-bash-network-engine/types";
import { createCurlCommand } from "./curl.js";

async function run(t: TestContext, args: string[], limits: Partial<NetworkLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  const lookup = t.mock.method(fs, "lookup");
  const open = t.mock.method(fs, "open");
  const read = t.mock.method(fs, "read");
  const stdin = t.mock.fn(async function* () { yield new TextEncoder().encode("input"); });
  const transport = t.mock.fn(async () => { throw new Error("Unexpected transport"); });
  const authorize = t.mock.fn(() => true);
  let stdout = "", stderr = "";
  const result = await createCurlCommand({ limits, authorize, transport }).execute({
    command: "curl", args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]: stdin },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(lookup.mock.callCount(), 0, "must not resolve later input files");
  assert.equal(open.mock.callCount(), 0, "must not open later input files");
  assert.equal(read.mock.callCount(), 0, "must not read later input files");
  assert.equal(stdin.mock.callCount(), 0, "must not consume later stdin operands");
  assert.equal(transport.mock.callCount(), 0);
  assert.equal(authorize.mock.callCount(), 0);
  return { ...result, stdout, stderr };
}

// curl 8.10.1 tool_getparam.c returns help, manual and version requests
// immediately; parse_args stops at the first information request.
for (const [args, information] of [
  [["--manual"], "help"],
  [["-M"], "help"],
  [["--manual", "--no-manual", "https://example.test/a"], "help"],
  [["--manual", "-K", "/missing", "--not-real"], "help"],
  [["-sMK-"], "help"],
  [["--no-manual", "--manual"], "help"],
  [["--help", "--not-real"], "help"],
  [["--help", "--no-help", "https://example.test/a"], "help"],
  [["--version", "--no-version", "https://example.test/a"], "version"],
  [["--no-help", "--help", "https://example.test/a"], "help"],
  [["--no-version", "--version", "https://example.test/a"], "version"],
  [["--version", "--not-real"], "version"],
  [["--help", "--version"], "help"],
  [["--version", "--help"], "version"],
  [["-shV?"], "help"],
  [["-sVh?"], "version"],
  [["--help", "-K", "/missing"], "help"],
  [["--version", "-K", "-"], "version"],
  [["-hK/missing"], "help"],
  [["-VK-"], "version"],
  [["--help", "--variable", "v@/missing"], "help"],
  [["--version", "--variable", "v@-"], "version"],
  [["--help", "-H", "@/missing"], "help"],
  [["--version", "-H", "@-"], "version"],
  [["--variable", "v=ok", "--help", "--expand-data", "{{v:unsupported}}"], "help"],
  [["--version", "--max-time"], "version"],
  [["https://example.test/", "--next", "--help", "--not-real"], "help"],
] as const) test(`curl stops at the first information request in ${JSON.stringify(args)}`, async t => {
  const result = await run(t, [...args]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.startsWith(information === "help" ? "Usage: curl " : "virtual-bash curl "), result.stdout);
  assert.ok(result.stdout.length < 2048, "information output stays bounded");
});

for (const args of [
  ["--not-real", "--help"], ["-?h"], ["-?V"],
  ["--max-time", "invalid", "--help"], ["--header", "invalid", "--version"],
  ["--manual=value"], ["--no-manual=value"], ["-?M"], ["--help=value"], ["--version=value"], ["--expand-help", "--help"],
  ["--max-time"], ["-m"], ["--max-time", "--help"], ["-mV"],
]) test(`curl preserves option errors in ${JSON.stringify(args)}`, async t => {
  const result = await run(t, args);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.startsWith("curl: (2) "), result.stderr);
});

for (const flag of ["--help", "--manual"]) test(`curl ${flag} retains whole-argument byte admission`, async t => {
  const result = await run(t, [flag, "x".repeat(64)], { maxBufferBytes: 32 });
  assert.deepEqual(result, { exitCode: 2, stdout: "", stderr: "curl: (2) Arguments exceed host buffer limit\n" });
});

test("curl help and version describe the runtime transport defaults", async t => {
  const help = await run(t, ["--help"]);
  for (const option of ["--write-out", "--remote-header-name", "--trace", "--progress-bar"]) assert.ok(help.stdout.includes(option), option);
  const version = await run(t, ["--version"]);
  for (const output of [help.stdout, version.stdout]) {
    assert.ok(output.includes("Node HTTP on Bun; Fetch elsewhere"));
  }
});

for (const flag of ["--no-help", "--no-version", "--no-manual"]) test(`curl ${flag} continues the authorized transfer`, async t => {
  const authorize = t.mock.fn(() => true);
  const transport = t.mock.fn<HttpTransport>(async () => ({
    status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), async dispose() {},
  }));
  let stdout = "", stderr = "";
  const result = await createCurlCommand({ authorize, transport }).execute({
    command: "curl", args: [flag, "https://example.test/a"], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "ok", stderr: "" });
  assert.equal(authorize.mock.callCount(), 1);
  assert.equal(transport.mock.callCount(), 1);
  const request = transport.mock.calls[0]!.arguments[0];
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://example.test/a");
});

test("curl manual describes the virtual transport and file boundaries", async t => {
  const result = await run(t, ["--manual"]);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const text of ["--manual", "--no-manual", "HTTP(S) only", "Fetch", "virtual filesystem", "authorization", "TLS", "host limits"]) {
    assert.ok(result.stdout.includes(text), text);
  }
});

for (const cancel of [false, true]) test(`curl manual awaits stdout and preserves cancellation (${cancel})`, async t => {
  const controller = new AbortController();
  const reason = new Error("Stopped manual output");
  let release!: () => void, writing!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { writing = resolve; });
  const stdout = t.mock.fn(async (bytes: Uint8Array) => {
    assert.ok(bytes.length > 0 && bytes.length < 2048);
    writing();
    await blocked;
  });
  let settled = false;
  const execution = Promise.resolve(createCurlCommand().execute({
    command: "curl", args: ["--manual"], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: controller.signal, stdin: toByteSource(""),
    stdout: { write: stdout }, stderr: { async write() { assert.fail("Unexpected diagnostic"); } },
  }));
  void execution.then(() => { settled = true; }, () => { settled = true; });
  await started;
  assert.equal(settled, false);
  if (cancel) {
    controller.abort(reason);
    await assert.rejects(execution, error => error === reason);
    release();
  } else {
    release();
    assert.deepEqual(await execution, { exitCode: 0 });
  }
  assert.equal(stdout.mock.callCount(), 1);
});
