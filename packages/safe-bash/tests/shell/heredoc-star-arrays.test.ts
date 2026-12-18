import assert from "node:assert/strict";
import { test } from "node:test";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash outputs; each expansion runs in its own document so an @
// expansion cannot change how a neighboring * expansion is split.
for (const limits of [undefined, { maxExpansionBytes: 65536 }]) for (const [initial, separator] of [["unset IFS", " "], ["IFS=", ""], ["IFS=:", ":"]]) {
  for (const [expansion, expected] of [
    ["${a[*]@Q}", "'north west' 'south' 'east'"],
    ["${a[@]@Q}", "'north west' 'south' 'east'"],
    ["${a[*]:1:2}", "south east"],
    ["${!a[*]}", "0 1 2"],
    ["${a[*]}", ["north west", "south", "east"].join(separator)],
    ["${a[*]#north}", " west south east"],
    ["${a[*]@U}", "NORTH WEST SOUTH EAST"],
    ["${*@Q}", "'north west' 'south' 'east'"],
  ]) {
    test(`heredoc star array separators: ${initial}; ${expansion}; bounded=${!!limits}`, async context => {
      const { shell } = setup({ extensions: [arraysExtension()], ...(limits === undefined ? {} : { limits }) });
      context.after(() => shell.dispose());
      const result = await shell.exec(`${initial}; a=('north west' south east); set -- "\${a[@]}"
pass <<EOF
${expansion}
EOF`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${expected}\n`);
    });
  }
}

test("quoted star arrays preserve separate jobs in a generated child script", async context => {
  const { shell } = setup({ extensions: [arraysExtension()] });
  context.after(() => shell.dispose());
  const result = await shell.exec(`IFS=; a=('north west' south east)
bash -s <<EOF
set -- \${a[*]@Q}
args "\\$#" "\\$@"
EOF`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), ["3", "north west", "south", "east"]);
});
