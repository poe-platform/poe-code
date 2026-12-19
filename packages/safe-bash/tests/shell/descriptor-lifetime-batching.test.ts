import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

test("idle file aliases do not add asynchronous work to each pipeline", async t => {
  const counts: number[] = [];
  for (const width of [1, 200]) {
    const { shell, fs } = setup();
    const aliases = Array.from({ length: width }, (_, index) => `${index + 10}>&3`).join(" ");
    const samples: number[] = [];
    let promises = 0;
    const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
    try {
      for (const repeats of [1, 9]) {
        promises = 0;
        hook.enable();
        const result = await shell.exec(`exec 3>log ${aliases}; for i in {1..${repeats}}; do : | :; done; say marker >&10; say "$i"`);
        hook.disable();
        samples.push(promises);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, `${repeats}\n`);
        assert.equal(result.stderr, "");
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "marker\n");
      }
      counts.push(samples[1]! - samples[0]!);
    } finally { hook.disable(); await shell.dispose(); }
  }
  t.diagnostic(`eight additional pipelines with 1 and 200 aliases: ${counts.join(", ")} promises`);
  assert.ok(counts[1]! - counts[0]! < 128, `idle aliases added ${counts[1]! - counts[0]!} promises`);
});

test("closing child aliases preserves siblings and the parent's final write", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const release = t.mock.method(fs, "release");
  const result = await shell.exec(`exec 3>log 10>&3 11>&3;
    { exec 3>&- 10>&-; say child >&11; exec 11>&-; } | :;
    say parent >&10; exec 3>&- 10>&-; say marker >&11; exec 11>&-`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(release.mock.callCount(), 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "child\nparent\nmarker\n");
});


test("inherited aliases retain their individual resource charges on admission failure", async t => {
  const { shell, fs, commands } = setup();
  t.after(() => shell.dispose());
  const release = t.mock.method(fs, "release");
  let prepared = false;
  commands.register({ name: "ready", execute() { prepared = true; return { exitCode: 0 }; } });
  const aliases = Array.from({ length: 200 }, (_, index) => `${index + 10}>&3`).join(" ");
  await assert.rejects(shell.exec(`exec 3>log ${aliases}; ready; : | :`, { limits: { maxExpansionFields: 1000 } }),
    error => error instanceof ShellLimitError && error.limit === "maxExpansionFields");
  assert.equal(prepared, true, "setup fits the limit before child frames inherit the aliases");
  assert.equal(release.mock.callCount(), 1);
});
