import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource } from "safe-bash-contracts";
import { createPatchCommand } from "./index.js";
import { contents, filesystem, storageBudget, run } from "./helpers.test.js";

for (const atomic of [false, true]) for (const failure of ["none", "sink", "cancel"]) test(`verbose patch status uses bounded writes: atomic=${atomic}, ${failure}`, async () => {
  const lines = Array.from({ length: 650 }, (_, index) => `line${index}\n`);
  const fs = await filesystem({ target: lines.join("") });
  const input = "--- target\n+++ target\n" + lines.map((line, index) => `@@ -${index + 1} +${index + 1} @@\n-${line}+new${index}\n`).join("");
  let output = "", diagnostic = "", writes = 0;
  const controller = new AbortController(), reason = new Error("status sink stopped");
  const result = createPatchCommand().execute({ command: "patch", args: ["--verbose", ...(atomic ? ["--atomic"] : [])],
    cwd: "/work", env: {}, fs, signal: controller.signal, stdin: toByteSource(input),
    stdout: { async write(bytes) {
      assert.ok(bytes.length <= 16384, `oversized status write: ${bytes.length}`); await Promise.resolve();
      if (++writes === 2) {
        if (failure === "sink") throw reason;
        if (failure === "cancel") controller.abort(reason);
      }
      output += new TextDecoder().decode(bytes);
    } },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  });
  if (failure === "cancel") await assert.rejects(Promise.resolve(result), error => error === reason);
  else assert.equal((await result).exitCode, failure === "none" ? 0 : 2, diagnostic);
  if (failure === "none") assert.ok(output.endsWith("Hunk #650 succeeded at 650.\ndone\n"));
  assert.equal(await contents(fs, "target"), atomic || failure === "none" ? lines.map((_, index) => `new${index}\n`).join("") : lines.join(""));
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
});

for (const failure of ["none", "storage", "cancel"]) test(`reject output spills with bounded writes and cleanup: ${failure}`, async t => {
  storageBudget(t, 2);
  const fs = await filesystem({ target: "actual\n" });
  const old = "a".repeat(40000), next = "b".repeat(40000);
  const patch = `--- target\n+++ target\n@@ -1 +1 @@\n-${old}\n+${next}\n`;
  const controller = new AbortController(), reason = new Error("reject spill failed");
  let opened = 0, closed = 0, writes = 0;
  const core = fs, anonymous = core.createAnonymous!.bind(core), write = core.write!.bind(core), release = core.release.bind(core);
  const scratch = new Set<Awaited<ReturnType<typeof anonymous>>["fh"]>();
  t.mock.method(core as Required<typeof core>, "createAnonymous", async (...args: Parameters<typeof anonymous>) => {
    const entry = await anonymous(...args); opened++; scratch.add(entry.fh);
    return entry;
  });
  t.mock.method(core as Required<typeof core>, "write", async (...args: Parameters<typeof write>) => {
    if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384); writes++;
        if (failure === "storage") throw reason;
        if (failure === "cancel") controller.abort(reason);
    }
    return write(...args);
  });
  t.mock.method(core, "release", async (...args: Parameters<typeof release>) => {
    if (scratch.delete(args[1])) closed++;
    return release(...args);
  });
  const result = run("patch", [], { fs, input: patch, signal: controller.signal });
  if (failure === "cancel") await assert.rejects(result, error => error === reason);
  else {
    const output = await result;
    assert.equal(output.exitCode, failure === "none" ? 1 : 2, output.stderr);
    if (failure !== "none") assert.equal(output.stdout, "");
  }
  assert.ok(writes > 0); assert.equal(closed, opened);
  assert.equal(await contents(fs, "target"), "actual\n");
  if (failure === "none") assert.equal(await contents(fs, "target.rej"), patch);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), failure === "none" ? ["target", "target.orig", "target.rej"] : ["target"]);
});
