import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createBoundedRegexProvider } from "safe-bash-regex-engine/execution/bounded-provider";
import { createGrepCommand } from "./index.js";

for (const limit of ["maxInputBytes", "maxWork"] as const) {
  for (const budget of [1, 10000]) test(`grep -P lookahead enforces ${limit}=${budget}`, async () => {
    let stdout = "", stderr = "";
    const result = await createGrepCommand({ regexExecutor: createBoundedRegexProvider({ [limit]: budget }) }).execute({
      command: "grep", args: ["-P", "a(?=b)"], cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource("ab\n"),
      signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, budget === 1 ? 2 : 0);
    assert.equal(stdout, budget === 1 ? "" : "ab\n");
    if (budget === 1) assert.ok(stderr.includes("limit exceeded"), stderr);
    else assert.equal(stderr, "");
  });
}

test("grep refuses VM execution when a custom provider cannot supply its budgets", async () => {
  let stdout = "", stderr = "";
  const provider = createBoundedRegexProvider();
  const result = await createGrepCommand({ regexExecutor: { createWorker: options => provider.createWorker(options) } }).execute({
    command: "grep", args: ["-P", "a(?=b)"], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("ab\n"), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 2);
  assert.equal(stdout, "");
  assert.ok(stderr.includes("regex provider does not support VM budget accounting"), stderr);
});

test("grep cancels a lookahead scan before output and closes stdin", async () => {
  const controller = new AbortController();
  const reason = new Error("stop grep");
  let closed = false;
  const cancel = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(async () => createGrepCommand().execute({
      command: "grep", args: ["-P", "a(?=b+)"], cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: controller.signal,
      stdin: (async function* () {
        try { yield new TextEncoder().encode("a" + "b".repeat(20000) + "\n"); }
        finally { closed = true; }
      })(),
      stdout: { async write() { assert.fail("cancelled match must not be published"); } },
      stderr: { async write() { assert.fail("cancellation must retain its reason"); } },
    }), error => error === reason);
    assert.equal(closed, true);
  } finally { clearImmediate(cancel); }
});
