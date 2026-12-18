import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource } from "safe-bash-contracts";
import { createApplyPatchCommand, createApplyPatchCommands } from "./index.js";
import { fixture, limitDocumentCache, run } from "./helpers.test-support.js";
import { PatchMetadata } from "./metadata.js";
import { Work } from "./shared.js";

const head = "*** Begin Patch\n*** Update File: /work/f\n@@\n-old\n+new\n*** End of File\n";

for (const [name, continuation, expected] of [
  ["empty separator", "\n", "new\n"],
  ["whitespace separator", " \t\u2003\n", "new\n"],
  ["next hunk", "@@\n+tail\n", "new\ntail\n"],
  ["separators before next hunk", "\n \t\n@@\n+tail\n", "new\ntail\n"],
  ["long separator", "\u2003".repeat(16384) + "\n", "new\n"],
] as const) test(`apply_patch accepts ${name} after EOF`, async () => {
  const fs = await fixture({ f: "old\n" });
  const result = await run("apply_patch", [], {
    fs, commands: createApplyPatchCommands(), stdin: head + continuation + "*** End Patch\n",
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Success. Updated the following files:\nM /work/f\n");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/f")), expected);
});

for (const continuation of ["invalid\n", " ".repeat(64) + "invalid\n", "+tail\n", "*** End of File\n", "@@\n"]) {
  test(`apply_patch rejects malformed EOF continuation ${JSON.stringify(continuation)}`, async t => {
    limitDocumentCache(t, 1);
    const fs = await fixture({ f: "old\n" });
    const open = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs);
    let opens = 0, closes = 0;
    t.mock.method(fs as Required<typeof fs>, "createAnonymous", async (...args: Parameters<typeof open>) => {
      opens++; return open(...args);
    });
    t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => { closes++; await release(...args); });
    const result = await run("apply_patch", [], {
      fs, commands: createApplyPatchCommands(), stdin: head + " \t".repeat(16384) + "\n" + continuation + "*** End Patch\n",
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(opens > 0, "patch storage must spill");
    assert.equal(closes, opens, "every spill handle must close");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/f")), "old\n");
  });
}

test("apply_patch counts an EOF continuation hunk before allocating its metadata", async t => {
  const lines = t.mock.method(PatchMetadata.prototype, "lines");
  const fs = await fixture({ f: "old\n" });
  const result = await run("apply_patch", [], {
    fs, commands: createApplyPatchCommands({ limits: { maxHunks: 1 } }), stdin: head + "@@\n+tail\n*** End Patch\n",
  });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxHunks limit exceeded/u);
  assert.equal(lines.mock.callCount(), 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/f")), "old\n");
});

test("apply_patch does not search backward for an anchor after EOF", async () => {
  const fs = await fixture({ f: "old\n" });
  const result = await run("apply_patch", [], {
    fs, commands: createApplyPatchCommands(), stdin: head + "@@ old\n+tail\n*** End Patch\n",
  });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /context anchor not found/u);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/f")), "old\n");
});

for (const limit of ["maxLines", "maxPatchBytes", "maxWork"] as const) {
  test(`apply_patch charges EOF separators against ${limit}`, async () => {
    const fs = await fixture({ f: "old\n" });
    const result = await run("apply_patch", [], {
      fs, commands: createApplyPatchCommands({ limits: { [limit]: limit === "maxLines" ? 10 : 256 } }),
      stdin: head + " \t\n".repeat(128) + "*** End Patch\n",
    });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, new RegExp(`${limit} limit exceeded`, "u"));
    assert.equal(result.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/f")), "old\n");
  });
}

test("apply_patch cancels while scanning a long EOF separator", async t => {
  const fs = await fixture({ f: "old\n" });
  const controller = new AbortController();
  const error = new Error("cancel separator scan");
  const metadata = t.mock.method(PatchMetadata.prototype, "lines");
  const step = Work.prototype.step;
  let scanned = 0;
  t.mock.method(Work.prototype, "step", function(this: Work, amount = 1) {
    // Unit steps after hunk allocation scan the stored separator's characters.
    if (metadata.mock.callCount() && amount === 1 && ++scanned === 4096) controller.abort(error);
    return step.call(this, amount);
  });
  await assert.rejects(Promise.resolve(createApplyPatchCommand().execute({
    command: "apply_patch", args: [], cwd: "/work", env: {}, fs, signal: controller.signal,
    stdin: toByteSource(head + " ".repeat(16384) + "\n*** End Patch\n"),
    stdout: { async write() { assert.fail("must not publish success"); } }, stderr: { async write() {} },
  })), error);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/f")), "old\n");
});

test("apply_patch retains the EOF target constraint before a later hunk", async () => {
  const fs = await fixture({ f: "old\nremaining\n" });
  const result = await run("apply_patch", [], {
    fs, commands: createApplyPatchCommands(), stdin: head + "@@\n+tail\n*** End Patch\n",
  });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /expected context not found/u);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/f")), "old\nremaining\n");
});
