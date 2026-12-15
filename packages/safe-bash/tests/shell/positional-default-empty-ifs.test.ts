import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommands } from "safe-bash-command-printf";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 output, LC_ALL=C.
test("empty IFS preserves positional default expansion boundaries", async t => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());
  for (const command of createPrintfCommands()) shell.commands.register(command);
  const result = await shell.exec("set -- a b; IFS=; printf '<%s>\\n' ${@-fallback}; args \"$@\"");
  assert.equal(result.stdout, '<a>\n<b>\n["a","b"]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const operator of ["-", ":-"]) {
  test(`empty IFS positional ${operator} skips an unused operand`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`set -- 'a b' '' c; IFS=; unset changed; args pre\${@${operator}\${changed:=after}}post; args "\${changed-unset}" "$@"`);
    assert.equal(result.stdout, '["prea b","cpost"]["unset","a b","","c"]');
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
