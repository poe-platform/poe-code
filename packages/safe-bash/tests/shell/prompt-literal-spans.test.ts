import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

const literal = "Aé😀".repeat(4096);
for (const [name, value, expected] of [
  ["empty", "", ""],
  ["plain", literal, literal],
  ["unescaped expansion", `${literal}$name`, `${literal}expanded`],
  ["sparse escapes", `${literal}\\n${literal}\\t$name\\r${literal}`, `${literal}\n${literal}\texpanded\r${literal}`],
  ["adjacent escapes", `\\n\\t${literal}\\a\\e\\E`, `\n\t${literal}\x07\x1b\x1b`],
  ["escaped substitution", `${literal}\\$name|\\$(probe)|\\$((1 + 2))`, `${literal}$name|$(probe)|$((1 + 2))`],
  ["escaped backslash", `${literal}\\\\n`, `${literal}\\n`],
  ["unknown escape", `${literal}\\q`, `${literal}\\q`],
  ["trailing backslash", `${literal}\\n${literal}\\`, `${literal}\n${literal}\\`],
  ["only backslash", "\\", "\\"],
] as const) {
  test(`prompt expansion preserves ${name} literal spans`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    let calls = 0;
    shell.register({ name: "probe", execute() { calls++; return { exitCode: 0 }; } });
    const result = await shell.exec('args "${value@P}"', { state: { cwd: "/", variables: { value, name: "expanded" } } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [expected]);
    assert.equal(calls, 0);
  });
}
