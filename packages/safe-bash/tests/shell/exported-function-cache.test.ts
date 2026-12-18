import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const exported of [false, true]) {
  test(`child launches format an unchanged function at most once (exported=${exported})`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const trimEnd = String.prototype.trimEnd;
    let renders = 0;
    context.mock.method(String.prototype, "trimEnd", function (this: string) {
      if (this.includes(": exported_marker")) renders++;
      return trimEnd.call(this);
    });
    const result = await shell.exec(`helper(){ ${": exported_marker; ".repeat(20)} }; ${exported ? "export -f helper;" : ""}
      for i in {1..10}; do bash -c 'bash -c :'; done; say "$i"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "10\n");
    assert.equal(renders, exported ? 1 : 0);
  });
}

test("exported functions use fresh definitions after redefinition and unset", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    helper(){ say first; }; export -f helper
    bash -c helper
    helper(){ say second; }
    bash -c helper
    unset -f helper
    helper(){ say third; }
    bash -c 'type -t helper || say absent'
    export -f helper
    bash -c helper
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "first\nsecond\nabsent\nthird\n");
});

for (const change of ["remove", "replace", "rename"] as const) {
  test(`child import checks the supplied environment after middleware ${change}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    let launches = 0;
    shell.use(async (command, next) => {
      if (command.command === "bash" && ++launches === 2) {
        const key = "BASH_FUNC_helper%%";
        if (change === "replace") command.env[key] = "() { say forged; }";
        else {
          if (change === "rename") command.env["BASH_FUNC_other%%"] = command.env[key]!;
          delete command.env[key];
        }
      }
      return next();
    });
    const result = await shell.exec(`helper(){ say original; }; export -f helper
      bash -c helper
      bash -c 'type -t helper || say absent; type -t other || say absent'
      bash -c helper`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "original\nabsent\nabsent\noriginal\n");
    assert.equal(launches, 3);
  });
}
