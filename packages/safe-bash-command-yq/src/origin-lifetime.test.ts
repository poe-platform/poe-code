import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { Evaluator } from "./evaluate.js";
import { createMikeYqCommand } from "./mike.js";

test("output boundaries no longer access a completed input document", async t => {
  const run = Evaluator.prototype.run;
  let revoke: (() => void) | undefined;
  t.mock.method(Evaluator.prototype, "run", async function(this: Evaluator, ...args: Parameters<Evaluator["run"]>) {
    const candidates = await run.apply(this, args);
    if (candidates[0]?.document.documentIndex === 0) {
      const wrapper = Proxy.revocable(candidates[0].document, {});
      candidates[0].document = wrapper.proxy;
      revoke = wrapper.revoke;
    }
    return candidates;
  });
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createMikeYqCommand().execute({
      command: "yq", ...createCommandArguments(["-p=json", "."]), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        yield new TextEncoder().encode("1\n");
        assert.ok(revoke);
        revoke();
        yield new TextEncoder().encode("2\n");
      } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, "1\n---\n2\n", ""]);
  } finally { await fs.destroy(); }
});
