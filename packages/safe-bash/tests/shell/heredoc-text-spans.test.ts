import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const locale of ["C", "C.UTF-8"]) {
  test(`mixed heredoc positionals batch separator-free text in ${locale}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const counts: number[] = [];
    for (const length of [10_000, 250_000]) {
      let promises = 0;
      const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
      try {
        hook.enable();
        const result = await shell.exec(`LC_ALL=${locale}; set -- "$data"; read -r -N 1 x <<EOF\n$* $@\nEOF\nsay "$x"`, { env: { data: "a".repeat(length) } });
        hook.disable();
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "a\n");
        counts.push(promises);
      } finally { hook.disable(); }
    }
    context.diagnostic(`promise initializations: ${counts.join(", ")}`);
    // Long spans still checkpoint, but must not yield each character.
    assert.ok(counts[1]! - counts[0]! < 2048, `per-character async work: ${counts}`);
  });
}

for (const data of ["a".repeat(250_000), "é😀尾".repeat(2048)]) {
  test(`mixed heredoc positionals preserve the full ${data.length}-unit line`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec('LC_ALL=C.UTF-8; set -- "$data"; IFS= read -r x <<EOF\n$* $@\nEOF\nsay "$x"', { env: { data } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${data} ${data}\n`);
  });
}

for (const [ifs, data, expected] of [
  ["é😀", "éalpha😀😀尾é", " alpha  尾 "],
  [" \t\n:", " \talpha\n : \t:尾 \n", "alpha  尾 "],
  ["", " alpha\t尾  ", "alpha\t尾 "],
] as const) {
  test(`mixed heredoc text spans retain boundaries with IFS=${JSON.stringify(ifs)}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec('LC_ALL=C.UTF-8; IFS=$separators; set -- "$data"; pass <<EOF\n$*|$@\nEOF', { env: { separators: ifs, data } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${expected}|${data}\n`);
  });
}

test("mixed heredoc text scanning cooperates with cancellation", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = new Error("cancel heredoc text scan");
  shell.register({ name: "arm", execute() {
    const pending = setImmediate(() => controller.abort(reason));
    context.after(() => clearImmediate(pending));
    return { exitCode: 0 };
  } });
  let observed = false;
  shell.register({ name: "observe", execute() { observed = true; return { exitCode: 0 }; } });
  await assert.rejects(shell.exec('LC_ALL=C.UTF-8; set -- "$data"; arm; observe <<EOF\n$* $@\nEOF', {
    env: { data: "a".repeat(32_768) }, signal: controller.signal,
  }), error => error === reason);
  assert.equal(observed, false);
});
