import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded Bash/glibc behavior, including the shell's variable and count paths.
for (const [script, stdout, exitCode] of [
  [`LC_ALL=en_US.utf8 printf "%'#x|%'#o" 1234567 1234567`, "0x12d,687|04,553,207", 0],
  [`LC_NUMERIC=de_DE.UTF-8 printf "%'d %.1f" 1234567 1,5`, "1.234.567 1,5", 0],
  [`LC_ALL=C LC_NUMERIC=de_DE.UTF-8 printf "%'d %.1f" 1234567 1.5`, "1234567 1.5", 0],
  [`LC_NUMERIC=fr_FR.UTF-8 printf -v value "%'d%n" 1234567 count; printf '%s|%s' "$value" "$count"`, "1\u202f234\u202f567|13", 0],
  [`for i in 1 2; do LC_NUMERIC=de_DE.UTF-8 printf '%.1f|' 1,5; done`, "1,5|1,5|", 0],
  [`LC_NUMERIC=de_DE.UTF-8 printf '%.1f' 1.5`, "1,0", 1],
] as const) {
  test(`printf numeric locale: ${script}`, async () => {
    const { shell, commands } = setup();
    for (const command of basicCommands()) commands.register(command);
    try {
      const result = await shell.exec(script);
      assert.equal(result.stdout, stdout);
      assert.equal(result.exitCode, exitCode);
      assert.equal(result.stderr, exitCode ? "printf: '1.5': invalid number\n" : "");
    } finally { await shell.dispose(); }
  });
}
