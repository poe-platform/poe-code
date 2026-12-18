import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const parameter of ["*", "@"]) {
  for (const count of [100, 5000]) {
    test(`\${${parameter}+word} does not traverse ${count} arguments after setup`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      let checking = false;
      let visited = 0;
      shell.register({ name: "ready", execute() { checking = true; return { exitCode: 0 }; } });
      shell.register({ name: "finishcheck", execute() { checking = false; return { exitCode: 0 }; } });
      const join = Array.prototype.join;
      const slice = Array.prototype.slice;
      context.after(() => { Array.prototype.join = join; Array.prototype.slice = slice; });
      Array.prototype.join = function(this: unknown[], separator?: string) {
        if (checking && this.length >= count) visited += this.length;
        return join.call(this, separator);
      };
      Array.prototype.slice = function(this: unknown[], start?: number, end?: number) {
        if (checking && this.length >= count) visited += this.length;
        return slice.call(this, start, end);
      };
      const result = await shell.exec(`set -- ${"v ".repeat(count)}; ready; for ((i=0;i<3;i++)); do : "\${${parameter}+yes}"; done; say "\${${parameter}+yes}"; finishcheck`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "yes\n");
      assert.equal(visited, 0, "presence checks must not copy or join the argument list");
    });
  }
}

const cases = [
  ["set --", ["", "", "", ""]],
  ['set -- ""', ["yes", "yes", "", ""]],
  ['set -- "" ""', ["yes", "yes", "yes", "yes"]],
  ['IFS=; set -- "" ""', ["yes", "yes", "", "yes"]],
  ['IFS=:; set -- "" ""', ["yes", "yes", "yes", "yes"]],
  ['IFS=:; set -- "a b" c', ["yes", "yes", "yes", "yes"]],
  ['set -- a b c; shift', ["yes", "yes", "yes", "yes"]],
  ['set -- a b c; shift 3', ["", "", "", ""]],
] as const;
for (const [source, expected] of cases) {
  test(`positional alternates preserve presence and colon semantics: ${source}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`${source}; args "\${*+yes}" "\${@+yes}" "\${*:+yes}" "\${@:+yes}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
  });
}

for (const parameter of ["*", "@"]) {
  test(`\${${parameter}+word} evaluates only selected operands and preserves their fields`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`set -u; set --; args \${${parameter}+\${unset:?wrong}} "\${${parameter}+$(err wrong)}"; set -- ""; n=0; args "\${${parameter}+$((n+=1))}" "$n"; set -- "a b" c; args pre\${${parameter}+"$@"}post; IFS=:; args \${${parameter}+a:b} "\${${parameter}+a:b}"; x=\${${parameter}+yes}; say "$x"; pass <<EOF
\${${parameter}+yes}
EOF`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '[""]["1","1"]["prea b","cpost"]["a","b","a:b"]yes\nyes\n');
  });
}
