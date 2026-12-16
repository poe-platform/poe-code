import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createCurlCommand } from "./index.js";

test("curl -L forwards custom headers across origins without forwarding credentials", async () => {
  let calls = 0, stdout = "", stderr = "";
  const values = createCommandArguments([
    "-L", "-H", "X-Trace: example", "-H", "Accept:", "-H", "X-Empty;",
    "-H", "Authorization: Bearer secret", "-H", "Cookie: session=secret", "https://example.test/start",
  ]);
  const command = createCurlCommand({ authorize: () => true, transport: async request => {
    calls++;
    return {
      status: calls === 1 ? 302 : 200, statusText: "OK",
      headers: calls === 1 ? [["Location", "https://other.test/target"]] : [],
      body: toByteSource(JSON.stringify(request.headers)), async dispose() {},
    };
  } });
  const result = await command.execute({
    command: "curl", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(calls, 2);
  assert.deepEqual(JSON.parse(stdout), [
    ["User-Agent", "virtual-bash-curl/0.0"], ["Accept-Encoding", "identity"],
    ["X-Trace", "example"], ["X-Empty", ""],
  ]);
});
