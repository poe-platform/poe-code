import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const [definingLocale, savedLocale, expected] of [
  ["C", "C", "original done\n"],
  ["C", "C.UTF-8", "original done\n"],
  ["POSIX", "C.UTF-8", "original done\n"],
  ["C.UTF-8", "C", "done staged\n"],
] as const) {
  test(`JSON functions retain ANSI-C quotes from ${definingLocale} after saving in ${savedLocale}`, async () => {
    const { shell } = setup({ env: { LC_ALL: definingLocale } });
    const { shell: fresh } = setup();
    const session = shell.createSession();
    const definition = `f(){ say done >$'\\u00e9'; }\nLC_ALL=${savedLocale}`;
    const invocation = "say original >é; say staged >'\\u00E9'; f; say \"$(<é) $(<'\\u00E9')\"";
    try {
      const control = await shell.exec(`${definition}\n${invocation}`);
      assert.deepEqual([control.stdout, control.stderr, control.exitCode], [expected, "", 0]);
      const defined = await session.exec(definition);
      assert.deepEqual([defined.stdout, defined.stderr, defined.exitCode], ["", "", 0]);
      const original = await shell.exec(invocation, { state: session.state });
      assert.deepEqual([original.stdout, original.stderr, original.exitCode], [expected, "", 0]);

      for (const target of [shell, fresh]) {
        const restored = await target.exec(invocation, { state: JSON.parse(JSON.stringify(session.state)) });
        assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], [expected, "", 0]);
      }
    } finally {
      await session.dispose();
      await shell.dispose();
      await fresh.dispose();
    }
  });
}

test("JSON functions retain separate parse locales through nested definitions and repeated persistence", async () => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  const session = shell.createSession();
  const definition = "outer(){ inner(){ say $'\\u00e9'; }; }\nLC_ALL=C.UTF-8\nfunction unicode { say $'\\u00e9'; }\nouter";
  const invocation = "inner; unicode";
  const expected = ["\\u00E9\né\n", "", 0];
  try {
    const control = await shell.exec(`${definition}\n${invocation}`);
    assert.deepEqual([control.stdout, control.stderr, control.exitCode], expected);
    const defined = await session.exec(definition);
    assert.deepEqual([defined.stdout, defined.stderr, defined.exitCode], ["", "", 0]);
    for (let round = 0; round < 2; round++) {
      session.state = JSON.parse(JSON.stringify(session.state));
      const restored = await session.exec(`outer; ${invocation}`);
      assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], expected);
    }
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});
