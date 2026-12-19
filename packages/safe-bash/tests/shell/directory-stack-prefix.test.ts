import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";

test("dirs matching HOME prefixes create promises per span", async context => {
  const counts: number[] = [];
  for (const length of [8, 1024]) {
    const home = `/${"d/".repeat(length / 2).slice(0, -1)}`;
    const directoryStack = Array.from({ length: 128 }, (_, index) => `${home}/s${index}`);
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { HOME: home } });
    let promises = 0;
    const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
    try {
      hook.enable();
      const result = await shell.exec("dirs -p", { state: { cwd: "/", directoryStack } });
      hook.disable();
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, ["/", ...directoryStack.map((_, index) => `~/s${index}`)].join("\n") + "\n");
      counts.push(promises);
    } finally { hook.disable(); await shell.dispose(); }
  }
  context.diagnostic(`promise counts: ${counts.join(", ")}`);
  assert.ok(counts[1]! - counts[0]! < 16_384, `per-character promises: ${counts.join(", ")}`);
});

test("dirs prefix spans preserve exact HOME, slash boundaries, mismatches and Unicode", async context => {
  const home = `/${"a".repeat(126)}🙂é/${"b".repeat(128)}`;
  const entries = [home, `${home}/🙂`, `${home}x`, "/other", `${home.slice(0, 127)}🙃${home.slice(129)}`, `${home.slice(0, -1)}c`];
  const displayed = ["/", "~", "~/🙂", ...entries.slice(2)];
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { HOME: home } });
  context.after(() => shell.dispose());
  for (const [command, expected] of [
    ["dirs -p", displayed.join("\n") + "\n"],
    ["dirs -v", displayed.map((entry, index) => `${String(index).padStart(2, " ")}  ${entry}\n`).join("")],
    ["dirs -l -p", ["/", ...entries].join("\n") + "\n"],
  ] as const) {
    const result = await shell.exec(command, { state: { cwd: "/", directoryStack: entries } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  }
});

test("dirs prefix spans charge only through the first mismatch and retain exact work limits", async context => {
  const home = `/${"a".repeat(256)}🙂`;
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { HOME: home } });
  context.after(() => shell.dispose());
  for (const [entry, compared, displayed] of [
    [home, home.length, "~"],
    [`${home}/é`, home.length + 1, "~/é"],
    [`${home}x`, home.length + 1, `${home}x`],
    [`/b${home.slice(2)}`, 2, `/b${home.slice(2)}`],
    [`${home.slice(0, 127)}b${home.slice(128)}`, 128, `${home.slice(0, 127)}b${home.slice(128)}`],
    [`${home.slice(0, -2)}🙃`, home.length, `${home.slice(0, -2)}🙃`],
  ] as const) {
    // +1 argument and numeric index: 5; cwd: 1; entry: 1; newline: 1.
    const work = 8 + Buffer.byteLength(home) + compared + Buffer.byteLength(displayed);
    for (const maxCdWork of [7 + Buffer.byteLength(home) + compared - 1, work - 1, work]) {
      const result = await shell.exec("dirs +1", { state: { cwd: "/", directoryStack: [entry] }, limits: { maxCdWork } });
      assert.equal(result.exitCode, maxCdWork === work ? 0 : 1, result.stderr);
      assert.equal(result.stdout, maxCdWork === work ? `${displayed}\n` : "");
      assert.equal(result.stderr, maxCdWork === work ? "" : "shell: line 1: dirs: helper work limit exceeded\n");
    }
  }
});

test("dirs can cancel in a matching prefix after HOME validation", async context => {
  const home = `/${"a".repeat(1023)}`;
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { HOME: home } });
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "HOME comparison" });
  let checkpoints = 0;
  let writes = 0;
  let timer: NodeJS.Immediate | undefined;
  const cancel = (): void => {
    // Eight turns scan HOME; the ninth is inside its first comparison.
    if (++checkpoints === 9) controller.abort(reason);
    else timer = setImmediate(cancel);
  };
  context.after(() => clearImmediate(timer));
  shell.use((command, next) => {
    if (command.command === "dirs") timer = setImmediate(cancel);
    return next();
  });
  await assert.rejects(shell.exec("dirs +1", {
    state: { cwd: "/", directoryStack: [`${home}/child`] },
    signal: controller.signal,
    stdout: { async write() { writes++; } },
  }), error => error === reason);
  assert.equal(checkpoints, 9);
  assert.equal(writes, 0);
});
