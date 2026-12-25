import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const layout of ["dense", "sparse", "associative"]) {
  test(`array alternate checks do bounded work after ${layout} setup`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    let promises = 0;
    let enumerations = 0;
    let checking = false;
    const hook = createHook({ init(_id, type) { if (checking && type === "PROMISE") promises++; } });
    context.after(() => hook.disable());
    shell.register({ name: "begin", execute() { checking = true; hook.enable(); return { exitCode: 0 }; } });
    shell.register({ name: "end", execute() { checking = false; hook.disable(); return { exitCode: 0 }; } });
    const members = Runtime.prototype.arrayMembers;
    context.mock.method(Runtime.prototype, "arrayMembers", function(this: Runtime, ...args: Parameters<typeof members>) {
      if (checking) enumerations++;
      return members.apply(this, args);
    });
    const counts: number[] = [];
    for (const size of [8, 256]) {
      const entries = Array.from({ length: size }, (_, index) => layout === "dense" ? "v" : `[${layout === "sparse" ? index * 1000 + 7 : `key${index}`}]=v`).join(" ");
      promises = enumerations = 0;
      const result = await shell.exec(`${layout === "associative" ? "declare -A " : ""}a=(${entries}); begin; for i in 1 2 3; do args "\${a[@]+yes}" "\${a[*]:+yes}"; done; end`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '["yes","yes"]'.repeat(3));
      assert.equal(enumerations, 0, "alternate checks must not gather array members");
      counts.push(promises);
    }
    assert.ok(counts[1]! <= counts[0]! + 10, `promise work grew with array size: ${counts}`);
  });
}

for (const [assignment, plain, nonnull] of [
  ["unset a", "", ""],
  ["a=()", "", ""],
  ["declare -A a=()", "", ""],
  ['a=([999]="")', "yes", ""],
  ['declare -A a=([key]="")', "yes", ""],
  ['a=("" "")', "yes", "yes"],
  ['declare -A a=([one]="" [two]="")', "yes", "yes"],
  ["a=([999]=value)", "yes", "yes"],
  ["declare -A a=([key]=value)", "yes", "yes"],
  ["a=value", "yes", "yes"],
  ["a=''", "yes", ""],
  [String.raw`a=([999]=$'\xff')`, "yes", "yes"],
] as const) {
  test(`array alternate presence preserves null and lazy operand semantics: ${assignment}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`set -u; ${assignment}; i=0; args "\${a[@]+yes}" "\${a[@]:+yes}" "\${a[*]+yes}" "\${a[*]:+yes}"; x=\${a[@]:+yes}; args "$x" \${a[@]:+yes}; : "\${a[@]+$((i+=1))}" "\${a[*]:+$((i+=1))}"; args "$i"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, JSON.stringify(plain ? [plain, nonnull, plain, nonnull] : [plain, nonnull]) + JSON.stringify(nonnull ? [nonnull, nonnull] : [""]) + JSON.stringify([String(Number(plain !== "") + Number(nonnull !== ""))]));
  });
}

test("array alternate checks observe changes through namerefs", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('a=([9]=v); declare -n r=a; args "${r[@]:+yes}"; a[9]=""; args "${r[@]:+yes}"; a[50]=""; args "${r[@]:+yes}"; unset "a[9]"; args "${r[@]:+yes}"; unset a; args "${r[@]+yes}"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["yes"][""]["yes"][""][]');
});
