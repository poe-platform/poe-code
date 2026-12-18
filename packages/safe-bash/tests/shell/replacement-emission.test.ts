import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ShellLimitError } from "../../src/shell/types.js";

test("replacement promises grow with scanned input, not match density", async context => {
  const counts: number[] = [];
  for (const matches of [0, 256, 2048, 4096]) {
    const value = "0".repeat(matches) + "9".repeat(4096 - matches);
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: value } });
    let observed: readonly string[] | undefined;
    shell.register({ name: "observe", execute(command) { observed = command.args; return { exitCode: 0 }; } });
    let promises = 0;
    const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
    try {
      hook.enable();
      const result = await shell.exec('shopt -s nocasematch; v=1; observe "${VALUE//[01]/$v}"');
      hook.disable();
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(observed, ["1".repeat(matches) + "9".repeat(4096 - matches)]);
      counts.push(promises);
    } finally { hook.disable(); await shell.dispose(); }
  }
  context.diagnostic(`promise counts at 0, 256, 2048 and 4096 matches: ${counts.join(", ")}`);
  for (const count of counts.slice(1)) assert.ok(count < counts[0]! + 1024, `per-match promises: ${counts.join(", ")}`);
});

for (const [value, replacement] of [
  ["z" + "0".repeat(1024), "é🙂"],
  ["z0", "é🙂".repeat(1024)],
] as const) test(`replacement emission yields during ${value.length > 2 ? "dense matches" : "a long fragment"}`, async context => {
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "replacement emission" });
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: value, R: replacement, LC_ALL: "C.UTF-8" } });
  let emitting = false;
  let abort: NodeJS.Immediate | undefined;
  let calls = 0;
  shell.register({ name: "observe", execute() { calls++; return { exitCode: 0 }; } });
  const slice = String.prototype.slice;
  context.mock.method(String.prototype, "slice", function(this: string, start: number, end?: number) {
    if (!emitting && String(this) === value && start === 0 && end === 1) {
      emitting = true;
      abort = setImmediate(() => controller.abort(reason));
    }
    return slice.call(this, start, end);
  });
  try {
    await assert.rejects(shell.exec('shopt -s nocasematch; observe "${VALUE//[01]/"$R"}"', { signal: controller.signal }), error => error === reason);
    assert.equal(emitting, true);
    assert.equal(calls, 0);
  } finally { clearImmediate(abort); await shell.dispose(); }
});

test("replacement emission enforces the byte limit for growing Unicode output", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: "0".repeat(16), R: "🙂".repeat(128), LC_ALL: "C.UTF-8" } });
  let observed: readonly string[] | undefined;
  shell.register({ name: "observe", execute(command) { observed = command.args; return { exitCode: 0 }; } });
  const source = 'shopt -s nocasematch; observe "${VALUE//[01]/"$R"}"';
  try {
    const result = await shell.exec(source, { limits: { maxExpansionBytes: 32768 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(observed, ["🙂".repeat(2048)]);
    observed = undefined;
    await assert.rejects(shell.exec(source, { limits: { maxExpansionBytes: 4096 } }), error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
    assert.equal(observed, undefined);
  } finally { await shell.dispose(); }
});
