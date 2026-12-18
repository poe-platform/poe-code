import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { collectBytes, toByteSource, type CommandContext } from "safe-bash-contracts";
import { defaultNetworkLimits, type NetworkLimits } from "safe-bash-network-engine/types";
import { createCurlCommand } from "./curl.js";
import { parseCurlInput } from "./input.js";

function context(args: string[]): CommandContext {
  return {
    command: "curl", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
}

async function run(input: CommandContext, limits: Partial<NetworkLimits> = {}) {
  const requests: { url: string; method: string; body: string }[] = [];
  let stderr = "", authorizations = 0;
  const result = await createCurlCommand({ limits,
    authorize: () => { authorizations++; return true; },
    transport: async request => {
      requests.push({ url: request.url, method: request.method,
        body: request.body ? Buffer.from(await collectBytes(request.body, { maxBytes: 4096 })).toString() : "" });
      return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), async dispose() {} };
    },
  }).execute({ ...input, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, stderr, requests, authorizations };
}

// curl 8.10.1 src/var.c: setvariable warns and skips malformed definitions.
for (const definition of ["v", "-bad=x", "v-bad=x", "=x", "v!@/missing", `${"x".repeat(128)}=x`]) {
  test(`curl skips malformed variable ${JSON.stringify(definition)} without losing earlier values`, async () => {
    const result = await run(context(["--variable", "v=keep", "--variable", definition,
      "--expand-data", "{{v}}", "https://example.test/a"]));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.requests[0]!.body, "keep");
    assert.ok(result.stderr.includes("Warning:"));
  });
}

test("curl accepts 127-character variable names and skips 128-character names before input reads", async t => {
  const name = "x".repeat(127);
  const input = { ...context(["-q", "--variable", `${name}=boundary`, "--variable", `${name}x@/missing`,
    "--variable", `%${name}x@-`, "--variable", "neighbor=valid",
    "--expand-data", `{{${name}}}|{{neighbor}}`, "https://example.test/a"]),
    stdin: { [Symbol.asyncIterator]() { throw new Error("unexpected stdin read"); } },
  };
  const read = t.mock.method(input.fs, "read", () => { throw new Error("unexpected file read"); });
  Object.defineProperty(input.env, `${name}x`, { get() { throw new Error("unexpected environment read"); } });
  const result = await run(input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.requests[0]!.body, "boundary|valid");
  assert.equal(result.stderr.split("Warning:").length - 1, 2);
  assert.equal(read.mock.callCount(), 0);
});

test("curl still charges repeated valid variable values against the cumulative input budget", async () => {
  await assert.rejects(parseCurlInput(context(["--variable", `v=${"x".repeat(40)}`, "--variable", "v",
    "--variable", `v=${"x".repeat(40)}`, "https://example.test/a"]),
  { ...defaultNetworkLimits, maxBufferBytes: 64 }), { exitCode: 2, message: "Curl input exceeds host buffer limit" });
});
