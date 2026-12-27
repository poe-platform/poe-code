import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results include the declaration renderer and all definition spellings.
const cases = [
  {"source": "i=0; x=outside; f() if [[ \"$1\" == yes ]]; then local x=inside; printf \"%s:%s\" \"$x\" \"$1\"; return 7; else printf no; fi; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "inside:yes:7:outside:0f () \n{ \n    if [[ \"$1\" == yes ]]; then\n        local x=inside;\n        printf \"%s:%s\" \"$x\" \"$1\";\n        return 7;\n    else\n        printf no;\n    fi\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; f() for x in \"$@\"; do printf \"<%s>\" \"$x\"; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "<yes><two>:0:two:0f () \n{ \n    for x in \"$@\";\n    do\n        printf \"<%s>\" \"$x\";\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; f() for ((i=0;i<2;i++)); do printf \"%s\" \"$i\"; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "01:0:outside:2f () \n{ \n    for ((i=0; i<2; i++))\n    do\n        printf \"%s\" \"$i\";\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; f() while ((i++<2)); do printf \"%s\" \"$i\"; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "12:0:outside:3f () \n{ \n    while ((i++<2)); do\n        printf \"%s\" \"$i\";\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; f() until ((i++>=2)); do printf \"%s\" \"$i\"; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "12:0:outside:3f () \n{ \n    until ((i++>=2)); do\n        printf \"%s\" \"$i\";\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; f() case \"$1\" in yes) printf yes;;& *) printf all;; esac; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "yesall:0:outside:0f () \n{ \n    case \"$1\" in \n        yes)\n            printf yes\n        ;;&\n        *)\n            printf all\n        ;;\n    esac\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; f() [[ \"$1\" == yes ]]; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": ":0:outside:0f () \n{ \n    [[ \"$1\" == yes ]]\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; f() ((i+=2)); f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": ":0:outside:2f () \n{ \n    ((i+=2))\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; f() select x in first second; do printf \"%s:%s\" \"$x\" \"$REPLY\"; break; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "second:2:0:second:0f () \n{ \n    select x in first second;\n    do\n        printf \"%s:%s\" \"$x\" \"$REPLY\";\n        break;\n    done\n}\n", "stderr": "1) first\n2) second\n#? ", "status": 0},
  {"source": "i=0; x=outside; function f if [[ \"$1\" == yes ]]; then local x=inside; printf \"%s:%s\" \"$x\" \"$1\"; return 7; else printf no; fi; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "inside:yes:7:outside:0f () \n{ \n    if [[ \"$1\" == yes ]]; then\n        local x=inside;\n        printf \"%s:%s\" \"$x\" \"$1\";\n        return 7;\n    else\n        printf no;\n    fi\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f for x in \"$@\"; do printf \"<%s>\" \"$x\"; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "<yes><two>:0:two:0f () \n{ \n    for x in \"$@\";\n    do\n        printf \"<%s>\" \"$x\";\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f for ((i=0;i<2;i++)); do printf \"%s\" \"$i\"; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "01:0:outside:2f () \n{ \n    for ((i=0; i<2; i++))\n    do\n        printf \"%s\" \"$i\";\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f while ((i++<2)); do printf \"%s\" \"$i\"; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "12:0:outside:3f () \n{ \n    while ((i++<2)); do\n        printf \"%s\" \"$i\";\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f until ((i++>=2)); do printf \"%s\" \"$i\"; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "12:0:outside:3f () \n{ \n    until ((i++>=2)); do\n        printf \"%s\" \"$i\";\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f case \"$1\" in yes) printf yes;;& *) printf all;; esac; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "yesall:0:outside:0f () \n{ \n    case \"$1\" in \n        yes)\n            printf yes\n        ;;&\n        *)\n            printf all\n        ;;\n    esac\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f [[ \"$1\" == yes ]]; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": ":0:outside:0f () \n{ \n    [[ \"$1\" == yes ]]\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f ((i+=2)); f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": ":0:outside:2f () \n{ \n    ((i+=2))\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f select x in first second; do printf \"%s:%s\" \"$x\" \"$REPLY\"; break; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "second:2:0:second:0f () \n{ \n    select x in first second;\n    do\n        printf \"%s:%s\" \"$x\" \"$REPLY\";\n        break;\n    done\n}\n", "stderr": "1) first\n2) second\n#? ", "status": 0},
  {"source": "i=0; x=outside; function f() if [[ \"$1\" == yes ]]; then local x=inside; printf \"%s:%s\" \"$x\" \"$1\"; return 7; else printf no; fi; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "inside:yes:7:outside:0f () \n{ \n    if [[ \"$1\" == yes ]]; then\n        local x=inside;\n        printf \"%s:%s\" \"$x\" \"$1\";\n        return 7;\n    else\n        printf no;\n    fi\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f() for x in \"$@\"; do printf \"<%s>\" \"$x\"; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "<yes><two>:0:two:0f () \n{ \n    for x in \"$@\";\n    do\n        printf \"<%s>\" \"$x\";\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f() for ((i=0;i<2;i++)); do printf \"%s\" \"$i\"; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "01:0:outside:2f () \n{ \n    for ((i=0; i<2; i++))\n    do\n        printf \"%s\" \"$i\";\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f() while ((i++<2)); do printf \"%s\" \"$i\"; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "12:0:outside:3f () \n{ \n    while ((i++<2)); do\n        printf \"%s\" \"$i\";\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f() until ((i++>=2)); do printf \"%s\" \"$i\"; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "12:0:outside:3f () \n{ \n    until ((i++>=2)); do\n        printf \"%s\" \"$i\";\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f() case \"$1\" in yes) printf yes;;& *) printf all;; esac; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "yesall:0:outside:0f () \n{ \n    case \"$1\" in \n        yes)\n            printf yes\n        ;;&\n        *)\n            printf all\n        ;;\n    esac\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f() [[ \"$1\" == yes ]]; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": ":0:outside:0f () \n{ \n    [[ \"$1\" == yes ]]\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f() ((i+=2)); f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": ":0:outside:2f () \n{ \n    ((i+=2))\n}\n", "stderr": "", "status": 0},
  {"source": "i=0; x=outside; function f() select x in first second; do printf \"%s:%s\" \"$x\" \"$REPLY\"; break; done; f yes two; printf \":%s:%s:%s\" $? \"$x\" \"$i\"; declare -f f", "stdout": "second:2:0:second:0f () \n{ \n    select x in first second;\n    do\n        printf \"%s:%s\" \"$x\" \"$REPLY\";\n        break;\n    done\n}\n", "stderr": "1) first\n2) second\n#? ", "status": 0},
  {"source": "f() if :; then local x=old; f() while :; do printf new; break; done; printf \"%s\" \"$x\"; f; fi; f; f; declare -f f", "stdout": "oldnewnewf () \n{ \n    while :; do\n        printf new;\n        break;\n    done\n}\n", "stderr": "", "status": 0},
  {"source": "eval 'f() case \"$1\" in yes) return 7;; *) return 3;; esac'; f yes; printf \"%s\" $?; f no; printf \"%s\" $?; export -f f; export -pf", "stdout": "73f () \n{ \n    case \"$1\" in \n        yes)\n            return 7\n        ;;\n        *)\n            return 3\n        ;;\n    esac\n}\ndeclare -fx f\n", "stderr": "", "status": 0},
  {"source": "f() for x in one two; do printf \"%s\\n\" \"$x\"; done; f | while IFS= read -r x; do printf \"<%s>\" \"$x\"; done", "stdout": "<one><two>", "stderr": "", "status": 0},
  {"source": "f() if (( $1 > 0 )); then local n=$1; f \"$((n-1))\"; printf \"%s\" \"$n\"; fi; f 3", "stdout": "123", "stderr": "", "status": 0},
  {"source": "f() for x in one two; do local y=$x; return 8; done; x=outer; f; printf \"%s:%s:%s\" $? \"$x\" \"$y\"", "stdout": "8:one:", "stderr": "", "status": 0},
  {"source": "f() while ((i++<2)); do continue; done; i=0; f; printf \"%s:%s\" $? \"$i\"", "stdout": "0:3", "stderr": "", "status": 0},
  {"source": "f() case x in x) printf matched;;& *) printf all;; esac; trap f EXIT; :", "stdout": "matchedall", "stderr": "", "status": 0},
  {"source": "f() ((i++)); i=0; f || printf fail; f && printf ok; declare -f f", "stdout": "failokf () \n{ \n    ((i++))\n}\n", "stderr": "", "status": 0},
  {"source": "f() [[ \"$1\" =~ (a)(b) ]]; f ab; declare -p BASH_REMATCH; f zz || printf absent", "stdout": "declare -a BASH_REMATCH=([0]=\"ab\" [1]=\"a\" [2]=\"b\")\nabsent", "stderr": "", "status": 0}
];
for (const entry of cases) test('compound function bodies restore every event: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(entry.source, { fs, commands, stdin: '2\n' });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), entry.stderr);
  } finally { await fs.destroy(); }
});


test('compound function redirections retain one open description across nested checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'f() for item in first second; do local x=$item; printf "%s\\n" "$x"; done > /out; f; printf "%s" "${x-unset}"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'first\nsecond\n');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'unset'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('simple commands, nested definitions and negated commands are not function bodies', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  try {
    for (const body of [':', 'g(){ :; }', 'function g(){ :; }', '! { :; }'])
      assert.throws(() => new DurableExecution('effect; f() ' + body, { fs, commands }), SyntaxError);
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});
