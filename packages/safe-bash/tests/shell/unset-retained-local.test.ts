import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { Shell } from "../../src/shell/index.js";

// Recorded GNU Bash 5.2 results; tests never invoke the host shell.
function check(label: string, source: string, stdout: string, rejected = false): void {
  test(label, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C.UTF-8" }, extensions: [arraysExtension()] });
    shell.commands.register(createPrintfCommand());
    try {
      const result = await shell.exec(source);
      assert.equal(result.stdout, stdout);
      assert.equal(result.exitCode, 0);
      if (rejected) assert.match(result.stderr, /unset: record: not an array variable/);
      else assert.equal(result.stderr, "");
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

check("subscripted unset evaluates an already unset current local",
  `record=outer; f(){ local record; unset record; i=1; unset 'record[i++]'; printf 'rc=%s;i=%s\\n' "$?" "$i"; }; f; printf 'outer=%s\\n' "$record"`,
  "rc=1;i=2\nouter=outer\n", true);

for (const [route, declaration, operand, element] of [
  ["direct", "", "record[i++]", false],
  ["whole-name reference", "local -n ref=record;", "ref[i++]", false],
  ["element reference", "local -n ref='record[i++]';", "ref", true],
  ["chained element reference", "local -n ref='record[i++]' link=ref;", "link", true],
] as const) {
  for (const options of ["", "shopt -s localvar_inherit localvar_unset;"]) {
    for (const i of [0, 1]) {
      const rejected = i !== 0 && !element;
      check(`retained local via ${route}, i=${i}, options=${options || "default"}`,
        `${options} record=outer; f(){ local record; unset record; ${declaration} i=${i};
          if unset '${operand}'; then printf 'success;'; else printf 'rc=%s;' "$?"; fi;
          printf 'i=%s;value=%s\\n' "$i" "\${record-missing}";
        }; f; printf 'outer=%s\\n' "$record"`,
        `${rejected ? "rc=1;" : "success;"}i=${i + 1};value=missing\nouter=outer\n`, rejected);
    }
  }
}

for (const i of [0, 1]) {
  check(`missing global leaves subscript unevaluated, i=${i}`,
    `unset record; i=${i}; unset 'record[i++]'; printf 'rc=%s;i=%s;value=%s\\n' "$?" "$i" "\${record-missing}"`,
    `rc=0;i=${i};value=missing\n`);
  check(`declared scalar evaluates subscript, i=${i}`,
    `declare record; i=${i}; unset 'record[i++]'; printf 'rc=%s;i=%s;value=%s\\n' "$?" "$i" "\${record-missing}"`,
    `rc=${i};i=${i + 1};value=missing\n`, i !== 0);

  for (const retain of [false, true]) {
    const visible = !retain && i !== 0 ? "outer" : "missing";
    check(`caller local ${retain ? "retained" : "removed"} before subscripted unset, i=${i}`,
      `${retain ? "shopt -s localvar_unset;" : ""} record=outer;
        g(){ unset record; i=${i}; unset 'record[i++]';
          printf 'rc=%s;i=%s;child=%s\\n' "$?" "$i" "\${record-missing}"; };
        f(){ local record=inner; g; printf 'caller=%s\\n' "\${record-missing}"; };
        f; printf 'outer=%s\\n' "\${record-missing}"`,
      `rc=${i};i=${i + 1};child=${visible}\ncaller=${visible}\nouter=${retain || i !== 0 ? "outer" : "missing"}\n`, i !== 0);
  }
}
