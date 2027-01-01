import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { Shell } from "../../src/shell/index.js";

// Recorded GNU Bash results; tests run entirely in memory without native tools.
function check(label: string, source: string, stdout: string, rejected = true): void {
  test(label, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/", extensions: [arraysExtension()] });
    shell.commands.register(createPrintfCommand());
    try {
      const result = await shell.exec(source);
      assert.equal(result.stdout, stdout);
      assert.equal(result.exitCode, 0);
      if (rejected) assert.match(result.stderr, /cannot convert array kind/);
      else assert.equal(result.stderr, "");
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

for (const [kind, opposite] of [["a", "A"], ["A", "a"]]) {
  for (const command of ["local", "declare"]) {
    for (const initializer of ["", "=()", "=([0]=rejected)"]) {
      for (const [action, inner] of [
        ["record[0]=changed", "changed"],
        ["unset 'record[0]'", "M"],
        ["unset record", "M"],
      ]) {
        check(`${command} -${opposite} record${initializer} retains inherited -${kind} after ${action}`,
          `shopt -s localvar_inherit; declare -${kind} record=([0]=keep);
           f(){ ${command} -${opposite} record${initializer};
             printf 'decl=%s;value=%s;kind=%s\\n' "$?" "\${record[0]-M}" "\${record@a}";
             ${action}; printf 'inner=%s\\n' "\${record[0]-M}";
           }; f; printf 'caller=%s;kind=%s\\n' "\${record[0]-M}" "\${record@a}"`,
          `decl=1;value=keep;kind=${kind}\ninner=${inner}\ncaller=keep;kind=${kind}\n`);
      }
    }

    for (const unsetOption of ["", "localvar_unset"]) {
      check(`${command} rejected inheritance restores nested -${kind} locals with ${unsetOption || "default unset"}`,
        `shopt -s localvar_inherit ${unsetOption}; declare -${kind} record=([0]=global);
         g(){ ${command} -${opposite} record;
           printf 'decl=%s;inner=%s\\n' "$?" "\${record[0]}";
           unset record; printf 'unset=%s\\n' "\${record[0]-M}";
           record[0]=changed;
         };
         f(){ local -${kind} record=([0]=middle); g;
           printf 'caller=%s;kind=%s\\n' "\${record[0]}" "\${record@a}";
         }; f; printf 'global=%s;kind=%s\\n' "\${record[0]}" "\${record@a}"`,
        `decl=1;inner=middle\nunset=M\ncaller=middle;kind=${kind}\nglobal=global;kind=${kind}\n`);
    }

    check(`${command} rejects attributes and continues with later operands over -${kind}`,
      `shopt -s localvar_inherit; declare -${kind} record=([0]=keep);
       f(){ ${command} -${opposite}rix record later=2+3;
         printf 'decl=%s;kind=%s;later=%s\\n' "$?" "\${record@a}" "\${later[0]}";
         record[0]=text; printf 'inner=%s\\n' "\${record[0]}";
       }; f; printf 'caller=%s;kind=%s\\n' "\${record[0]}" "\${record@a}"`,
      `decl=1;kind=${kind};later=5\ninner=text\ncaller=keep;kind=${kind}\n`);

    check(`${command} preserves an existing -${kind} local after another rejected declaration`,
      `shopt -s localvar_inherit; declare -${kind} record=([0]=global);
       f(){ local -${kind} record=([0]=middle); ${command} -${opposite} record;
         printf 'decl=%s;inner=%s\\n' "$?" "\${record[0]}";
         record[0]=changed;
       }; f; printf 'caller=%s;kind=%s\\n' "\${record[0]}" "\${record@a}"`,
      `decl=1;inner=middle\ncaller=global;kind=${kind}\n`);

    for (const inherit of [false, true]) {
      const requested = inherit ? kind : opposite;
      check(`${command} ${inherit ? "inherits the same kind" : "shadows the opposite kind without inheritance"}: -${kind}`,
        `${inherit ? "shopt -s localvar_inherit;" : ""} declare -${kind} record=([0]=keep);
         f(){ ${command} -${requested} record;
           printf 'decl=%s;value=%s;kind=%s\\n' "$?" "\${record[0]-M}" "\${record@a}";
           record[0]=changed;
         }; f; printf 'caller=%s;kind=%s\\n' "\${record[0]}" "\${record@a}"`,
        `decl=0;value=${inherit ? "keep" : "M"};kind=${requested}\ncaller=keep;kind=${kind}\n`, false);
    }
  }

  check(`explicit -I inheritance retains -${kind} after rejection`,
    `declare -${kind} record=([0]=keep);
     f(){ local -I${opposite} record;
       printf 'decl=%s\\n' "$?"; unset record;
       printf 'inner=%s\\n' "\${record[0]-M}";
     }; f; printf 'caller=%s;kind=%s\\n' "\${record[0]}" "\${record@a}"`,
    `decl=1\ninner=M\ncaller=keep;kind=${kind}\n`);
}
