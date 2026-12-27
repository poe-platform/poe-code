import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';
// Recorded Bash results omit invocation-specific diagnostic prefixes.
// Filesystem diagnostics use the supplied SafeFS error format.
import { mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
const cases = [
  {
    "source": "printf \"<%s>\" \"$BASH_COMMAND\"",
    "stdout": "<printf \"<%s>\" \"$BASH_COMMAND\">",
    "stderr": "",
    "status": 0
  },
  {
    "source": ": one; printf \"<%s>\" \"$BASH_COMMAND\"",
    "stdout": "<printf \"<%s>\" \"$BASH_COMMAND\">",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=1; printf \"<%s>\" \"$BASH_COMMAND\"",
    "stdout": "<printf \"<%s>\" \"$BASH_COMMAND\">",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"<%s>\" \"${BASH_COMMAND@a}\"; declare -p BASH_COMMAND",
    "stdout": "<>declare -- BASH_COMMAND=\"declare -p BASH_COMMAND\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "BASH_COMMAND=custom; printf \"<%s>\" \"$BASH_COMMAND\"",
    "stdout": "<printf \"<%s>\" \"$BASH_COMMAND\">",
    "stderr": "",
    "status": 0
  },
  {
    "source": "unset BASH_COMMAND; printf \"<%s>\" \"$BASH_COMMAND\"; BASH_COMMAND=custom; printf \"<%s>\" \"$BASH_COMMAND\"",
    "stdout": "<><custom>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"D:<%s>\\n\" \"$BASH_COMMAND\"' DEBUG; x=\"hello\"; printf \"%s\" \"$x\"; for x in a b; do :; done",
    "stdout": "D:<x=\"hello\">\nD:<printf \"%s\" \"$x\">\nhelloD:<for x in a b>\nD:<:>\nD:<for x in a b>\nD:<:>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"D:<%s>\\n\" \"$BASH_COMMAND\"' DEBUG; for ((i=0;i<1;i++)); do :; done",
    "stdout": "D:<((i=0))>\nD:<((i<1))>\nD:<:>\nD:<((i++))>\nD:<((i<1))>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"D:<%s>\\n\" \"$BASH_COMMAND\"' DEBUG; case x in x) :;; esac; [[ a = b ]]; ((1+2)); ! :",
    "stdout": "D:<case x in >\nD:<:>\nD:<[[ a = b ]]>\nD:<((1+2))>\nD:<:>\n",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf \"D:<%s>\\n\" \"$BASH_COMMAND\"' DEBUG; f() { : body; }; declare -ft f; f arg",
    "stdout": "D:<declare -ft f>\nD:<f arg>\nD:<f arg>\nD:<: body>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:<%s>\\n\" \"$BASH_COMMAND\"; : handler; printf \"E2:<%s>\\n\" \"$BASH_COMMAND\"' ERR; false",
    "stdout": "E:<false>\nE2:<false>\n",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf \"X:<%s>\\n\" \"$BASH_COMMAND\"' EXIT; : last",
    "stdout": "X:<: last>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf \"R:<%s>\\n\" \"$BASH_COMMAND\"' RETURN; f() { : last; }; f",
    "stdout": "R:<: last>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "for BASH_COMMAND in a; do printf \"<%s>\" \"$BASH_COMMAND\"; done",
    "stdout": "<printf \"<%s>\" \"$BASH_COMMAND\">",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { local BASH_COMMAND=inner; printf \"<%s>\" \"$BASH_COMMAND\"; }; f; printf \"<%s>\" \"$BASH_COMMAND\"",
    "stdout": "<inner><printf \"<%s>\" \"$BASH_COMMAND\">",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -n n=BASH_COMMAND; printf \"<%s>\" \"$n\"",
    "stdout": "<printf \"<%s>\" \"$n\">",
    "stderr": "",
    "status": 0
  },
  {
    "source": "readonly BASH_COMMAND; : next; printf \"<%s>\" \"$BASH_COMMAND\"",
    "stdout": "<printf \"<%s>\" \"$BASH_COMMAND\">",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT; for x in a; do :; done",
    "stdout": "<:>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT; for x in; do :; done",
    "stdout": "<trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT; case a in a) :;; esac",
    "stdout": "<:>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT; case a in b) :;; esac",
    "stdout": "<case a in >",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT; ((1+2))",
    "stdout": "<((1+2))>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT; for ((i=0;i<0;i++)); do :; done",
    "stdout": "<((i<0))>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT; : first | : last",
    "stdout": "<: last>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT; if false; then :; fi",
    "stdout": "<false>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { local BASH_COMMAND=inner; trap 'printf \"<%s>\" \"$BASH_COMMAND\"' RETURN; : last; }; f",
    "stdout": "<inner>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=$(printf \"%s\" \"$BASH_COMMAND\"); printf \"<%s>\" \"$x\" \"$BASH_COMMAND\"",
    "stdout": "<printf \"%s\" \"$BASH_COMMAND\"><printf \"<%s>\" \"$x\" \"$BASH_COMMAND\">",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; declare -p BASH_COMMAND",
    "stdout": "declare -x BASH_COMMAND=\"declare -p BASH_COMMAND\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -a; :; declare -p BASH_COMMAND",
    "stdout": "declare -- BASH_COMMAND=\"declare -p BASH_COMMAND\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a BASH_COMMAND; :; declare -p BASH_COMMAND",
    "stdout": "declare -a BASH_COMMAND=([0]=\"declare -a BASH_COMMAND\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i BASH_COMMAND=3; :; declare -p BASH_COMMAND",
    "stdout": "declare -i BASH_COMMAND=\"declare -p BASH_COMMAND\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -n BASH_COMMAND=ref; :; declare -p BASH_COMMAND ref",
    "stdout": "declare -n BASH_COMMAND=\"declare -p BASH_COMMAND ref\"\n",
    "stderr": "declare: ref: not found\n",
    "status": 1
  },
  {
    "source": "f() { local -I BASH_COMMAND; printf \"<%s>\" \"$BASH_COMMAND\"; }; f",
    "stdout": "<printf \"<%s>\" \"$BASH_COMMAND\">",
    "stderr": "",
    "status": 0
  },
  {
    "source": "BASH_COMMAND=prefix printf \"<%s>\" \"$BASH_COMMAND\"",
    "stdout": "<BASH_COMMAND=prefix printf \"<%s>\" \"$BASH_COMMAND\">",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT; : # comment",
    "stdout": "<:>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG;   printf   '%s' \"text\" ",
    "stdout": "text",
    "stderr": "C:<printf '%s' \"text\">\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; x=hello  : arg",
    "stdout": "",
    "stderr": "C:<x=hello : arg>\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; ! : arg",
    "stdout": "",
    "stderr": "C:<: arg>\n",
    "status": 1
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; printf '%s' \\\nhello",
    "stdout": "hello",
    "stderr": "C:<printf '%s' hello>\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; printf '%s' $'a\\nb' ",
    "stdout": "a\nb",
    "stderr": "C:<printf '%s' 'a\nb'>\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; printf '%s' \"$(printf x)\"",
    "stdout": "x",
    "stderr": "C:<printf '%s' \"$(printf x)\">\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; printf '%s' `printf x`",
    "stdout": "x",
    "stderr": "C:<printf '%s' `printf x`>\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; : > /dev/null",
    "stdout": "",
    "stderr": "C:<: > /dev/null>\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; : 2>&1",
    "stdout": "",
    "stderr": "C:<: 2>&1>\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; : <<'EOF'\nhello\nEOF",
    "stdout": "",
    "stderr": "C:<: <<'EOF'\nhello\nEOF\n>\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; for x in \"a b\" c; do :; done",
    "stdout": "",
    "stderr": "C:<for x in \"a b\" c>\nC:<:>\nC:<for x in \"a b\" c>\nC:<:>\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; for x; do :; done",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; for (( i = 0 ; i < 1 ; i++ )); do :; done",
    "stdout": "",
    "stderr": "C:<((i = 0 ))>\nC:<((i < 1 ))>\nC:<:>\nC:<((i++ ))>\nC:<((i < 1 ))>\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; case \"$x\" in *) :;; esac",
    "stdout": "",
    "stderr": "C:<case \"$x\" in >\nC:<:>\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; [[ x == x ]]",
    "stdout": "",
    "stderr": "C:<[[ x == x ]]>\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; (( 1 + 2 ))",
    "stdout": "",
    "stderr": "C:<(( 1 + 2 ))>\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"C:<%s>\\n\" \"$BASH_COMMAND\" >&2' DEBUG; f() { :; }; f arg",
    "stdout": "",
    "stderr": "C:<f arg>\n",
    "status": 0
  },
  {
    "source": "f() { local BASH_COMMAND=inner; declare -gp BASH_COMMAND; declare -g BASH_COMMAND=changed; declare -gp BASH_COMMAND; declare -p BASH_COMMAND; }; f; declare -p BASH_COMMAND",
    "stdout": "declare -- BASH_COMMAND=\"inner\"\ndeclare -- BASH_COMMAND=\"inner\"\ndeclare -- BASH_COMMAND=\"inner\"\ndeclare -- BASH_COMMAND=\"declare -p BASH_COMMAND\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { local BASH_COMMAND=inner; declare -ga BASH_COMMAND; declare -gp BASH_COMMAND; }; f; declare -p BASH_COMMAND",
    "stdout": "declare -- BASH_COMMAND=\"inner\"\ndeclare -a BASH_COMMAND=([0]=\"declare -ga BASH_COMMAND\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { local -I BASH_COMMAND; unset BASH_COMMAND; declare -p BASH_COMMAND; }; f; declare -p BASH_COMMAND",
    "stdout": "declare -- BASH_COMMAND\ndeclare -- BASH_COMMAND=\"declare -p BASH_COMMAND\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_inherit; f() { local BASH_COMMAND; declare -p BASH_COMMAND; }; f",
    "stdout": "declare -- BASH_COMMAND=\"declare -p BASH_COMMAND\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { local BASH_COMMAND; declare -p BASH_COMMAND; }; f",
    "stdout": "declare -- BASH_COMMAND\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "BASH_COMMAND+=(one two); declare -p BASH_COMMAND",
    "stdout": "declare -a BASH_COMMAND=([0]=\"BASH_COMMAND+=(one two)\" [1]=\"one\" [2]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "BASH_COMMAND[2]=two; : after; declare -p BASH_COMMAND",
    "stdout": "declare -a BASH_COMMAND=([0]=\"BASH_COMMAND[2]=two\" [2]=\"two\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A BASH_COMMAND; : after; declare -p BASH_COMMAND",
    "stdout": "declare -A BASH_COMMAND=([0]=\"declare -A BASH_COMMAND\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "unset BASH_COMMAND; declare BASH_COMMAND=plain; : after; declare -p BASH_COMMAND",
    "stdout": "declare -- BASH_COMMAND=\"plain\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; printenv BASH_COMMAND; : after; printenv BASH_COMMAND",
    "stdout": "export BASH_COMMAND\nexport BASH_COMMAND\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; : after; printf \"%s\\n\" \"$BASH_COMMAND\"; printenv BASH_COMMAND",
    "stdout": "printf \"%s\\n\" \"$BASH_COMMAND\"\nprintf \"%s\\n\" \"$BASH_COMMAND\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "BASH_COMMAND=temp printenv BASH_COMMAND; declare -p BASH_COMMAND",
    "stdout": "temp\ndeclare -- BASH_COMMAND=\"declare -p BASH_COMMAND\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; f() { local BASH_COMMAND=inner; printenv BASH_COMMAND; }; f; printenv BASH_COMMAND",
    "stdout": "inner\nlocal BASH_COMMAND=inner\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf \"<%s>\" \"$(printf \"%s\" \"$BASH_COMMAND\")\"' DEBUG; : body",
    "stdout": "<: body>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"<%s>\" \"$(printf \"%s\" \"$BASH_COMMAND\")\"' ERR; false",
    "stdout": "<false>",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf \"<%s>\" \"$(printf \"%s\" \"$BASH_COMMAND\")\"' EXIT; : body",
    "stdout": "<: body>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf \"<%s>\" \"$(printf \"%s\" \"$BASH_COMMAND\")\"' RETURN; f() { : body; }; f",
    "stdout": "<: body>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "eval 'printf \"<%s>\" \"$BASH_COMMAND\"'",
    "stdout": "<printf \"<%s>\" \"$BASH_COMMAND\">",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=$(printf \"%s\" \"$BASH_COMMAND\"); trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT; ( : child )",
    "stdout": "<trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s lastpipe; : first | read -r x; trap 'printf \"<%s>\" \"$BASH_COMMAND\"' EXIT; : last | : tail",
    "stdout": "<: tail>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf \"<%s>\" \"$BASH_COMMAND\"' DEBUG; : first | : tail",
    "stdout": "<: first><: tail>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"%s\" \"$BASH_COMMAND\" < <(printf value)",
    "stdout": "printf \"%s\" \"$BASH_COMMAND\" < <(printf value)",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -- arg; trap 'printf \"<%s>\" \"$BASH_COMMAND\"' DEBUG; for x; do :; done",
    "stdout": "<for x in \"$@\"><:>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"%s\" \"$(for x in a b; do printf \"%s\" \"$x\"; done)\" \"$BASH_COMMAND\"",
    "stdout": "abprintf \"%s\" \"$(for x in a b;\ndo\n    printf \"%s\" \"$x\";\ndone)\" \"$BASH_COMMAND\"",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"%s\" \"$(case a in a) printf x;; esac)\" \"$BASH_COMMAND\"",
    "stdout": "xprintf \"%s\" \"$(case a in \n    a)\n        printf x\n    ;;\nesac)\" \"$BASH_COMMAND\"",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; declare -p BASH_COMMAND; printenv BASH_COMMAND",
    "stdout": "declare -x BASH_COMMAND=\"declare -p BASH_COMMAND\"\ndeclare -p BASH_COMMAND\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; f() { local BASH_COMMAND; }; f; printenv BASH_COMMAND",
    "stdout": "local BASH_COMMAND\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; BASH_COMMAND=ignored; printenv BASH_COMMAND",
    "stdout": "ignored\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; printf \"%s\" \"${BASH_COMMAND@Q}\"; printenv BASH_COMMAND",
    "stdout": "'printf \"%s\" \"${BASH_COMMAND@Q}\"'printf \"%s\" \"${BASH_COMMAND@Q}\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; printf \"%s\" \"${BASH_COMMAND[@]}\"; printenv BASH_COMMAND",
    "stdout": "printf \"%s\" \"${BASH_COMMAND[@]}\"printf \"%s\" \"${BASH_COMMAND[@]}\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; printf \"%s\" \"${#BASH_COMMAND}\"; printenv BASH_COMMAND",
    "stdout": "30printf \"%s\" \"${#BASH_COMMAND}\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; : \"${BASH_COMMAND+x}\"; printenv BASH_COMMAND",
    "stdout": ": \"${BASH_COMMAND+x}\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; f() { local BASH_COMMAND=inner; declare -g BASH_COMMAND=other; }; f; printenv BASH_COMMAND",
    "stdout": "other\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; f() { local -I BASH_COMMAND; : body; }; f; printenv BASH_COMMAND",
    "stdout": "local -I BASH_COMMAND\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; BASH_COMMAND=temp :; printenv BASH_COMMAND",
    "stdout": "BASH_COMMAND=temp :\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export BASH_COMMAND; : hello; export BASH_COMMAND; printenv BASH_COMMAND",
    "stdout": "export BASH_COMMAND\n",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`BASH_COMMAND ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(),
    { name: 'printenv', execute: async context => { const value = context.env.BASH_COMMAND; if (value !== undefined) await context.stdout.write(new TextEncoder().encode(value + '\n')); return { exitCode: value === undefined ? 1 : 0 }; } },
    { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'true', execute: () => ({ exitCode: 0 }) }]);
  try {
    await mkdirFusePath(fs, '/dev');
    await writeFuseFile(fs, '/dev/null', new Uint8Array());
    let execution = new DurableExecution(fixture.source, { fs, commands, stdin: '' });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout, fixture.source);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`BASH_COMMAND retains raw source bytes, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const prefix = new TextEncoder().encode("printf '<%s>' '"), suffix = new TextEncoder().encode("' \"$BASH_COMMAND\"");
  const source = Uint8Array.from([...prefix, 255, ...suffix]);
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.deepEqual([...execution.result.stdout], [60, 255, 62, 60, ...source, 62]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('BASH_COMMAND snapshots validate command bytes and binding ownership before effects', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { assert.fail('Invalid snapshot ran a command'); } }]);
  const source = 'effect "$BASH_COMMAND"';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    while ((await execution.step()).kind !== 'before-dispatch') { /* Capture the expanded command. */ }
    const snapshot = execution.snapshot();
    for (const change of ['version', 'command', 'binding', 'current', 'owner', 'extra']) {
      const state = JSON.parse(snapshot);
      if (change === 'version') state.version = 200;
      if (change === 'command') state.currentCommand = [256];
      if (change === 'binding') state.variables.BASH_COMMAND.value = [0];
      if (change === 'current') delete state.variables.BASH_COMMAND.current;
      if (change === 'owner') state.variables.other = state.variables.BASH_COMMAND;
      if (change === 'extra') state.variables.BASH_COMMAND.extra = true;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, change);
    }
  } finally { await fs.destroy(); }
});

test('command spelling work is bounded before invocation and retains the ceiling on restore', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { assert.fail('Command spelling exceeded its budget'); } }]);
  const source = 'effect long-command-spelling';
  try {
    const execution = new DurableExecution(source, { fs, commands, limits: { maxPatternSteps: 8 } });
    const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxPatternSteps: 1000 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.equal(JSON.parse(restored.snapshot()).limits.maxPatternSteps, 8);
    await assert.rejects(restored.run(), /Pattern work limit/);
    await assert.rejects(restored.run(), /Pattern work limit/);
  } finally { await fs.destroy(); }
});
