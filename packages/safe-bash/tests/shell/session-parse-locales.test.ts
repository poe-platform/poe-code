import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const locales of [["C", "C.UTF-8", "C"], ["C.UTF-8", "C", "C.UTF-8"]] as const) {
  test(`cached scripts follow the live session locale: ${locales.join(" -> ")}`, async () => {
    const { shell } = setup({
      env: { LC_ALL: locales[0], HOME: "/", PATH: "/bin:/usr/bin" },
    });
    const session = shell.createSession();
    const script = "say original >é; say staged >'\\u00E9'; say done >$'\\u00e9'; say \"$LC_ALL $(<é) $(<'\\u00E9')\"";
    try {
      for (const [round, locale] of locales.entries()) {
        const changed = await session.exec(`LC_ALL=${locale}`);
        assert.deepEqual([changed.stdout, changed.stderr, changed.exitCode], ["", "", 0]);
        const expected = `${locale} ${locale === "C" ? "original done" : "done staged"}\n`;
        const repeated = await session.exec(script);
        const control = await session.exec(`${script}${" ".repeat(round + 1)}`);
        assert.deepEqual([control.stdout, control.stderr, control.exitCode], [expected, "", 0]);
        assert.deepEqual([repeated.stdout, repeated.stderr, repeated.exitCode], [expected, "", 0]);
      }
    } finally {
      await session.dispose();
      await shell.dispose();
    }
  });
}
