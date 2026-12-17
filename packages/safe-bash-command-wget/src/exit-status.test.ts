import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createWgetCommand } from "./index.js";

// GNU Wget manual, Exit Status: authentication=6, protocol=7, server=8;
// the lowest nonzero status wins regardless of URL order.
for (const [responses, expected] of [
  [[401], 6], [[403], 8], [[99], 7], [["HPE_INVALID_HEADER_TOKEN"], 7],
  [["ECONNRESET"], 4], [["CERT_HAS_EXPIRED"], 5],
  [[401, 403, 200], 6], [[403, 401, 200], 6],
  [["CERT_HAS_EXPIRED", 403], 5], [[403, "CERT_HAS_EXPIRED"], 5],
  [["ECONNRESET", 99], 4], [[99, "ECONNRESET"], 4], [[200, 200], 0],
] as const) test(`wget exit category for ${responses.join(",")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/combined", new TextEncoder().encode("old"));
  let calls = 0, disposed = 0, stdout = "", stderr = "";
  const command = createWgetCommand({ authorize: () => true, limits: { maxRetries: 0 }, transport: async () => {
    const response = responses[calls++]!;
    if (typeof response === "string") throw Object.assign(new Error("transport failed"), { code: response });
    return { status: response, statusText: "", headers: [], body: toByteSource("ok"), async dispose() { disposed++; } };
  } });
  const result = await command.execute({
    command: "wget", args: ["-O", "/combined", ...responses.map((_, index) => `https://example.test/${index}`)],
    cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, expected, stderr);
  assert.equal(stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/combined")), responses.filter(status => status === 200).map(() => "ok").join(""));
  assert.equal(calls, responses.length);
  assert.equal(disposed, responses.filter(status => typeof status === "number").length);
  assert.equal(stderr === "", expected === 0);
});
