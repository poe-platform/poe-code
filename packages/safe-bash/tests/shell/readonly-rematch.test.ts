import assert from "node:assert/strict";
import { test } from "node:test";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { setup } from "./helpers.js";

// GNU Bash 5.2.21, LC_ALL=C: regex results replace readonly BASH_REMATCH.
test("a successful regex publishes fresh captures after readonly BASH_REMATCH", async context => {
  const { shell } = setup({ extensions: [arraysExtension()], env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('[[ old =~ (old) ]]; readonly BASH_REMATCH; [[ new =~ (new) ]]; say "$? ${BASH_REMATCH[1]}"');
  assert.equal(result.stdout, "0 new\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("an unsuccessful regex clears readonly captures", async context => {
  const { shell } = setup({ extensions: [arraysExtension()], env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('[[ old =~ (old) ]]; readonly BASH_REMATCH; [[ new =~ (old) ]]; say "$? ${#BASH_REMATCH[@]} <${BASH_REMATCH[1]}>"');
  assert.equal(result.stdout, "1 0 <>\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("regex publication preserves readonly protection for ordinary variables", async context => {
  const { shell } = setup({ extensions: [arraysExtension()], env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('readonly value=old; [[ old =~ (old) ]]; readonly BASH_REMATCH; [[ new =~ (new) ]]; (value=new); say "$? $value ${BASH_REMATCH[1]}"');
  assert.equal(result.stdout, "1 old new\n");
  assert.equal(result.stderr, "shell: line 1: value: readonly variable\n");
  assert.equal(result.exitCode, 0);
});

for (const subject of ["new", "no-match"]) {
  test(`regex publication replaces the readonly attribute: ${subject}`, async context => {
    const { shell } = setup({ extensions: [arraysExtension()], env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`[[ old =~ (old) ]]; readonly BASH_REMATCH; [[ ${subject} =~ (new) ]]; BASH_REMATCH[1]=changed; say "\${BASH_REMATCH[1]}"`);
    assert.equal(result.stdout, "changed\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
