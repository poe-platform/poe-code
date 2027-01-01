import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { Shell } from "../../src/shell/index.js";

// Recorded GNU Bash results; no native reference tools run in these tests.
function check(label: string, source: string, stdout: string): void {
  test(label, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/", extensions: [arraysExtension()] });
    shell.commands.register(createPrintfCommand());
    try {
      const result = await shell.exec(source);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

check("reading a nested bare array preserves the global scalar",
  `record=global;g(){ local -a record;printf '%s' "$record"; };f(){ local record=middle; g; printf '|f=%s' "$record"; }; f;printf '|global=%s\\n' "$record"`,
  "|f=middle|global=global\n");
check("unsetting an inherited nested array element preserves the global scalar",
  `shopt -s localvar_inherit;record=global;g(){ local -a record;unset 'record[0]';:; };f(){ local record=middle; g; printf '|f=%s' "$record"; }; f;printf '|global=%s\\n' "$record"`,
  "|f=middle|global=global\n");

const scalarBindings = 'declare -- record="middle"\ndeclare -- record="global"\n';
for (const declaration of ["local -a", "declare -A"]) {
  for (const read of ['$record', '${record@a}', '${record[0]-M}', '${!record[@]}']) {
    check(`${declaration} restores scalar value and type after reading ${read}`,
      `record=global; g(){ ${declaration} record; : "${read}"; };
       f(){ local record=middle; g; declare -p record; }; f; declare -p record`,
      scalarBindings);
    check(`${declaration} restores an absent global after reading ${read}`,
      `g(){ ${declaration} record; : "${read}"; };
       f(){ local record=middle; g; declare -p record; }; f;
       printf 'global=%s;attributes=%s\\n' "\${record-missing}" "\${record@a}"`,
      'declare -- record="middle"\nglobal=missing;attributes=\n');
  }
}

for (const options of ["", "localvar_inherit", "localvar_unset", "localvar_inherit localvar_unset"]) {
  for (const action of [":", "unset 'record[0]'", "unset record"]) {
    check(`nested bare array restores scalar bindings: ${options || "defaults"}, ${action}`,
      `${options ? `shopt -s ${options};` : ""} record=global;
       g(){ local -a record; ${action}; :; };
       f(){ local record=middle; g; declare -p record; }; f; declare -p record`,
      scalarBindings);
  }
}

for (const declaration of ["local -a record", "local -a record=()", "local -a record=(value)", "local record"]) {
  for (const nested of [false, true]) {
    check(`${declaration} restores scalars at ${nested ? "two" : "one"} local depths`,
      `record=global; g(){ ${declaration}; : "$record"; };
       f(){ local record=middle; g; declare -p record; };
       ${nested ? "f" : "g"}; declare -p record`,
      nested ? scalarBindings : 'declare -- record="global"\n');
  }
}
