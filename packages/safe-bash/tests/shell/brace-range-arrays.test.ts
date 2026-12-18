import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const [source, expected] of [
  ['for j in {1..3}; do set -- {1..256}; done; args "$#" "$1" "${!#}"', '["256","1","256"]'],
  ['for j in {1..3}; do for value in {1..256}; do break; done; done; args "$value"', '["1"]'],
] as const) {
  test(`unused arrays do not add per-field asynchronous range work: ${source}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const counts: number[] = [];
    for (const prefix of ["", "a=(unchanged); "]) {
      let promises = 0;
      const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
      try {
        hook.enable();
        const result = await shell.exec(prefix + source);
        hook.disable();
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected);
        counts.push(promises);
      } finally { hook.disable(); }
    }
    assert.ok(counts[1]! < counts[0]! + 256, `unused array added per-field promises: ${counts.join(" → ")}`);
  });
}

for (const declaration of ["a=(unchanged)", "declare -i unrelated=7"]) {
  test(`literal ranges remain independent of ${declaration}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`${declaration}; ` + 'for j in {1..3}; do set -- {1..32}; done; args "$#" "$1" "${!#}"; for value in pre{3..1}post; do args "$value"; done');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["32","1","32"]["pre3post"]["pre2post"]["pre1post"]');
  });
}

for (const [source, expected] of [
  ['a=("x y" z); args before {1..2} "${a[@]}" pre{2..1}post after', '["before","1","2","x y","z","pre2post","pre1post","after"]'],
  ['a=("x y" z); args {1..2}"${a[0]}" {3..4}${a[1]} "{5..6}"', '["1x y","2x y","3z","4z","{5..6}"]'],
  ['a=("x y" z); for value in {1..2} "${a[@]}" {3..4}"${a[1]}"; do args "$value"; done', '["1"]["2"]["x y"]["z"]["3z"]["4z"]'],
  ['a=(unchanged); set +B; args {1..2}; for value in {3..4}; do args "$value"; done', '["{1..2}"]["{3..4}"]'],
  ['a=(first second); for a in {1..3}; do :; done; args "${a[@]}"', '["3","second"]'],
  ['declare -A a=([0]=first [key]=second); for a in {1..3}; do :; done; args "${a[0]}" "${a[key]}"', '["3","second"]'],
  ['a1=(first second); a2=(third fourth); declare -n ref; for ref in a{1..2}; do ref=changed; done; args "${a1[@]}" "${a2[@]}"', '["changed","second","changed","fourth"]'],
  ['declare -ia a=(7 8); for a in {1..3}; do :; done; args "${a[@]}"', '["3","8"]'],
] as const) {
  test(`range expansion with arrays: ${source}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

test("literal range loops preserve readonly array assignment errors", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('readonly -a a=(first second); for a in {1..3}; do args unexpected; done');
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /a: readonly variable/);
  assert.equal(result.stdout, "");
});

for (const [limit, source] of [
  ["maxExpansionFields", "args {1..1024}"],
  ["maxExpansionFields", 'args "${a[@]}" {1..512} {513..1025}'],
  ["maxExpansionFields", "for value in {1..1025}; do :; done"],
  ["maxExpansionBytes", "args prefix{1..8192}suffix"],
  ["maxExpansionBytes", "for value in prefix{1..8192}suffix; do :; done"],
] as const) {
  test(`array-backed shells retain ${limit}: ${source}`, async context => {
    const { shell } = setup({ limits: { [limit]: limit === "maxExpansionFields" ? 1024 : 65536 } });
    context.after(() => shell.dispose());
    await assert.rejects(shell.exec(`a=(unchanged) && ${source}`), (error: unknown) => error instanceof ShellLimitError && error.limit === limit);
  });
}
