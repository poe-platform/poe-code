import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';
// Recorded Bash behavior, with invocation-specific diagnostic prefixes omitted.
const cases = [
  {"source": "x='$(printf side >&2)${a:-unclosed'; printf '<%s>' \"${x@P}\"", "stdout": [60, 36, 40, 112, 114, 105, 110, 116, 102, 32, 115, 105, 100, 101, 32, 62, 38, 50, 41, 36, 123, 97, 58, 45, 117, 110, 99, 108, 111, 115, 101, 100, 62], "stderr": "side$(printf side >&2)${a:-unclosed: bad substitution\n", "status": 0},
  {"source": "a=set; x='${a:-unclosed'; printf '<%s>' \"${x@P}\"", "stdout": [60, 36, 123, 97, 58, 45, 117, 110, 99, 108, 111, 115, 101, 100, 62], "stderr": "${a:-unclosed: bad substitution\n", "status": 0},
  {"source": "x='${a:=yes}${b:-unclosed'; printf '<%s>:%s' \"${x@P}\" \"$a\"", "stdout": [60, 36, 123, 97, 58, 61, 121, 101, 115, 125, 36, 123, 98, 58, 45, 117, 110, 99, 108, 111, 115, 101, 100, 62, 58, 121, 101, 115], "stderr": "${a:=yes}${b:-unclosed: bad substitution\n", "status": 0},
  {"source": "x='$(printf side >&2)$((1'; printf '<%s>' \"${x@P}\"", "stdout": [60, 62], "stderr": "side", "status": 0},
  {"source": "x='pre$((1'; printf '<%s>' \"${x@P}\"", "stdout": [60, 112, 114, 101, 62], "stderr": "", "status": 0},
  {"source": "x='$((1)'; printf '<%s>' \"${x@P}\"", "stdout": [60, 62], "stderr": "", "status": 0},
  {"source": "x='$((echo hi)'; printf '<%s>' \"${x@P}\"", "stdout": [60, 62], "stderr": "", "status": 0},
  {"source": "x='${a:-$(printf side >&2}'; printf '<%s>' \"${x@P}\"", "stdout": [60, 36, 123, 97, 58, 45, 36, 40, 112, 114, 105, 110, 116, 102, 32, 115, 105, 100, 101, 32, 62, 38, 50, 125, 62], "stderr": "command substitution: unexpected EOF while looking for matching `)'\n${a:-$(printf side >&2}: bad substitution\n", "status": 0},

  {"source": "x='$((1+))'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 36, 40, 40, 49, 43, 41, 41, 62, 97, 102, 116, 101, 114], "stderr": "1+: syntax error: operand expected (error token is \"+\")\n", "status": 0},
  {"source": "x='$((1'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 62, 97, 102, 116, 101, 114], "stderr": "", "status": 0},
  {"source": "x='${a:-$(printf x}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 36, 123, 97, 58, 45, 36, 40, 112, 114, 105, 110, 116, 102, 32, 120, 125, 62, 97, 102, 116, 101, 114], "stderr": "command substitution: unexpected EOF while looking for matching `)'\n${a:-$(printf x}: bad substitution\n", "status": 0},
  {"source": "x='${a:-unclosed'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 36, 123, 97, 58, 45, 117, 110, 99, 108, 111, 115, 101, 100, 62, 97, 102, 116, 101, 114], "stderr": "${a:-unclosed: bad substitution\n", "status": 0},
  {"source": "readonly -a a; x='${a[$(printf side >&2; printf 0)]:=v}'; printf '%s' \"${x@P}\"", "stdout": [], "stderr": "sidesidea: readonly variable\n", "status": 1},
  {"source": "declare -A a; x='${a[\"\"]:-fallback}'; printf '%s' \"${x@P}\"", "stdout": [102, 97, 108, 108, 98, 97, 99, 107], "stderr": "a: bad array subscript\n", "status": 0},
  {"source": "x='$((a[1/0]))'; printf '%s' \"${x@P}\"", "stdout": [36, 40, 40, 97, 91, 49, 47, 48, 93, 41, 41], "stderr": "1/0: division by 0 (error token is \"0\")\n: recursion stack underflow (error token is \"\")\n", "status": 0},
  {"source": "declare -A a;printf '<%s>' \"${a[\"\"]}\"; printf after", "stdout": [60, 62, 97, 102, 116, 101, 114], "stderr": "a: bad array subscript\n", "status": 0},
  {"source": "declare -A a;x='${a[\"\"]}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 62, 97, 102, 116, 101, 114], "stderr": "a: bad array subscript\n", "status": 0},
  {"source": "declare -A a;printf '<%s>' \"${a[\"\"]:-fallback}\"; printf after", "stdout": [60, 102, 97, 108, 108, 98, 97, 99, 107, 62, 97, 102, 116, 101, 114], "stderr": "a: bad array subscript\n", "status": 0},
  {"source": "declare -A a;x='${a[\"\"]:-fallback}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 102, 97, 108, 108, 98, 97, 99, 107, 62, 97, 102, 116, 101, 114], "stderr": "a: bad array subscript\n", "status": 0},
  {"source": "declare -A a;printf '<%s>' \"${#a[\"\"]}\"; printf after", "stdout": [60, 48, 62, 97, 102, 116, 101, 114], "stderr": "", "status": 0},
  {"source": "declare -A a;x='${#a[\"\"]}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 48, 62, 97, 102, 116, 101, 114], "stderr": "", "status": 0},
  {"source": "declare -A a;printf '<%s>' \"${a[\"\"]+set}\"; printf after", "stdout": [60, 62, 97, 102, 116, 101, 114], "stderr": "a: bad array subscript\n", "status": 0},
  {"source": "declare -A a;x='${a[\"\"]+set}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 62, 97, 102, 116, 101, 114], "stderr": "a: bad array subscript\n", "status": 0},
  {"source": "printf '<%s>' \"$((a[1/0]))\"; printf after", "stdout": [], "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 1},
  {"source": "x='$((a[1/0]))'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 36, 40, 40, 97, 91, 49, 47, 48, 93, 41, 41, 62, 97, 102, 116, 101, 114], "stderr": "1/0: division by 0 (error token is \"0\")\n: recursion stack underflow (error token is \"\")\n", "status": 0},
  {"source": "printf '<%s>' \"$((a[1/0]=2))\"; printf after", "stdout": [], "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 1},
  {"source": "x='$((a[1/0]=2))'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 36, 40, 40, 97, 91, 49, 47, 48, 93, 61, 50, 41, 41, 62, 97, 102, 116, 101, 114], "stderr": "1/0: division by 0 (error token is \"0\")\n: recursion stack underflow (error token is \"\")\n", "status": 0},
  {"source": "printf '<%s>' \"$((a[1/0]++))\"; printf after", "stdout": [], "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 1},
  {"source": "x='$((a[1/0]++))'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 36, 40, 40, 97, 91, 49, 47, 48, 93, 43, 43, 41, 41, 62, 97, 102, 116, 101, 114], "stderr": "1/0: division by 0 (error token is \"0\")\n: recursion stack underflow (error token is \"\")\n", "status": 0},
  {"source": "set -u; declare -A a;printf '<%s>' \"${a[\"\"]}\"; printf after", "stdout": [], "stderr": "a: bad array subscript\na[\"\"]: unbound variable\n", "status": 127},
  {"source": "set -u; declare -A a;x='${a[\"\"]}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 36, 123, 97, 91, 34, 34, 93, 125, 62, 97, 102, 116, 101, 114], "stderr": "a: bad array subscript\na[\"\"]: unbound variable\n", "status": 0},
  {"source": "set -u; declare -A a;printf '<%s>' \"${a[\"\"]:-fallback}\"; printf after", "stdout": [60, 102, 97, 108, 108, 98, 97, 99, 107, 62, 97, 102, 116, 101, 114], "stderr": "a: bad array subscript\n", "status": 0},
  {"source": "set -u; declare -A a;x='${a[\"\"]:-fallback}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 102, 97, 108, 108, 98, 97, 99, 107, 62, 97, 102, 116, 101, 114], "stderr": "a: bad array subscript\n", "status": 0},
  {"source": "declare -A a;printf '<%s>' \"${a[\"\"]:=v}\"; printf after", "stdout": [], "stderr": "a: bad array subscript\na[\"\"]: bad array subscript\n", "status": 1},
  {"source": "declare -A a;x='${a[\"\"]:=v}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [], "stderr": "a: bad array subscript\na[\"\"]: bad array subscript\n", "status": 1},
  {"source": "set -u; declare -A a;printf '<%s>' \"${a[\"\"]:=v}\"; printf after", "stdout": [], "stderr": "a: bad array subscript\na[\"\"]: bad array subscript\n", "status": 1},
  {"source": "set -u; declare -A a;x='${a[\"\"]:=v}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [], "stderr": "a: bad array subscript\na[\"\"]: bad array subscript\n", "status": 1},
  {"source": "set -u; declare -A a;printf '<%s>' \"${#a[\"\"]}\"; printf after", "stdout": [], "stderr": "a: unbound variable\n", "status": 1},
  {"source": "set -u; declare -A a;x='${#a[\"\"]}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 36, 123, 35, 97, 91, 34, 34, 93, 125, 62, 97, 102, 116, 101, 114], "stderr": "a: unbound variable\n", "status": 0},
  {"source": "set -u; declare -A a;printf '<%s>' \"${a[\"\"]+set}\"; printf after", "stdout": [60, 62, 97, 102, 116, 101, 114], "stderr": "a: bad array subscript\n", "status": 0},
  {"source": "set -u; declare -A a;x='${a[\"\"]+set}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 62, 97, 102, 116, 101, 114], "stderr": "a: bad array subscript\n", "status": 0},
  {"source": "set -u; printf '<%s>' \"$((a[1/0]))\"; printf after", "stdout": [], "stderr": "a: unbound variable\n", "status": 127},
  {"source": "set -u; x='$((a[1/0]))'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [], "stderr": "a: unbound variable\n", "status": 127},
  {"source": "set -u; printf '<%s>' \"$((a[1/0]=2))\"; printf after", "stdout": [], "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 1},
  {"source": "set -u; x='$((a[1/0]=2))'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 36, 40, 40, 97, 91, 49, 47, 48, 93, 61, 50, 41, 41, 62, 97, 102, 116, 101, 114], "stderr": "1/0: division by 0 (error token is \"0\")\n: recursion stack underflow (error token is \"\")\n", "status": 0},
  {"source": "set -u; printf '<%s>' \"$((a[1/0]++))\"; printf after", "stdout": [], "stderr": "a: unbound variable\n", "status": 127},
  {"source": "set -u; x='$((a[1/0]++))'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [], "stderr": "a: unbound variable\n", "status": 127},
  {"source": "set -u;  printf \"%s\" \"${#a[0]}\"; printf after", "status": 1, "stdout": [], "stderr": "a: unbound variable\n"},
  {"source": ":;  printf \"%s\" \"${#a[0]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u;  printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 1, "stdout": [], "stderr": "a: unbound variable\n"},
  {"source": ":;  printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; a=(); printf \"%s\" \"${#a[0]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": ":; a=(); printf \"%s\" \"${#a[0]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; a=(); printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": ":; a=(); printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; declare -a a; printf \"%s\" \"${#a[0]}\"; printf after", "status": 1, "stdout": [], "stderr": "a: unbound variable\n"},
  {"source": ":; declare -a a; printf \"%s\" \"${#a[0]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; declare -a a; printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 1, "stdout": [], "stderr": "a: unbound variable\n"},
  {"source": ":; declare -a a; printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; declare -A a; printf \"%s\" \"${#a[0]}\"; printf after", "status": 1, "stdout": [], "stderr": "a: unbound variable\n"},
  {"source": ":; declare -A a; printf \"%s\" \"${#a[0]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; declare -A a; printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 1, "stdout": [], "stderr": "a: unbound variable\n"},
  {"source": ":; declare -A a; printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; declare -A a=(); printf \"%s\" \"${#a[0]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": ":; declare -A a=(); printf \"%s\" \"${#a[0]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; declare -A a=(); printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 1, "stdout": [], "stderr": "\"\"]: bad array subscript\n"},
  {"source": ":; declare -A a=(); printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 1, "stdout": [], "stderr": "\"\"]: bad array subscript\n"},
  {"source": "set -u; a=([3]=three); printf \"%s\" \"${#a[0]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": ":; a=([3]=three); printf \"%s\" \"${#a[0]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; a=([3]=three); printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": ":; a=([3]=three); printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; a=scalar; printf \"%s\" \"${#a[0]}\"; printf after", "status": 1, "stdout": [], "stderr": "a: unbound variable\n"},
  {"source": ":; a=scalar; printf \"%s\" \"${#a[0]}\"; printf after", "status": 0, "stdout": [54, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; a=scalar; printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 1, "stdout": [], "stderr": "a: unbound variable\n"},
  {"source": ":; a=scalar; printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 0, "stdout": [54, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; declare -A a=([k]=v); printf \"%s\" \"${#a[0]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": ":; declare -A a=([k]=v); printf \"%s\" \"${#a[0]}\"; printf after", "status": 0, "stdout": [48, 97, 102, 116, 101, 114], "stderr": ""},
  {"source": "set -u; declare -A a=([k]=v); printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 1, "stdout": [], "stderr": "\"\"]: bad array subscript\n"},
  {"source": ":; declare -A a=([k]=v); printf \"%s\" \"${#a[\"\"]}\"; printf after", "status": 1, "stdout": [], "stderr": "\"\"]: bad array subscript\n"},
  {"source": "declare -A a=(); x='${#a[\"\"]}'; printf '<%s>' \"${x@P}\"; printf after", "status": 0, "stdout": [60, 36, 123, 35, 97, 91, 34, 34, 93, 125, 62, 97, 102, 116, 101, 114], "stderr": "\"\"]: bad array subscript\n"},
  {"source": "declare -A a=(); x='${#a[$k]}'; printf '<%s>' \"${x@P}\"; printf after", "status": 0, "stdout": [60, 36, 123, 35, 97, 91, 36, 107, 93, 125, 62, 97, 102, 116, 101, 114], "stderr": "$k]: bad array subscript\n"},
  {"source": "set -u; declare -A a=(); printf '%s' \"${a[$(printf side >&2; printf key)]}\"", "status": 127, "stdout": [], "stderr": "sidea[$(printf side 1>&2; printf key)]: unbound variable\n"},
  {"source": "set -u; a=(); printf '%s' \"${a[$(printf side >&2; printf 1)]}\"", "status": 127, "stdout": [], "stderr": "sidea[$(printf side 1>&2; printf 1)]: unbound variable\n"},
  {"source": "declare -A a; x='${a[\"\"]:=$(printf side >&2; printf v)}'; printf '%s' \"${x@P}\"", "status": 1, "stdout": [], "stderr": "a: bad array subscript\nsidea[\"\"]: bad array subscript\n"},
  {"source": "a=(); x='${a[-1]:=v}'; printf '%s' \"${x@P}\"", "status": 1, "stdout": [], "stderr": "a: bad array subscript\na[-1]: bad array subscript\n"},
  {"source": "set -u; declare -A a=(); declare -n reference=a; printf \"%s\" \"${#reference[\"\"]}\"", "stdout": [], "stderr": "\"\"]: bad array subscript\n", "status": 1},
  {"source": "set -u; declare -A a=(); declare -n reference=a; printf \"%s\" \"${reference[\"\"]:=v}\"", "stdout": [], "stderr": "a: bad array subscript\nreference[\"\"]: bad array subscript\n", "status": 1},
  {"source": "set -u; declare -A a=(); declare -n reference=a; printf \"%s\" \"${reference[\"\"]}\"", "stdout": [], "stderr": "a: bad array subscript\nreference[\"\"]: unbound variable\n", "status": 127},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`prompt failure ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(Array.from(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

for (const source of [
  `declare -A a; printf '%s' "\${a[\"\"]:-fallback}"`,
  `a=(); printf '%s' "\${a[-1]:-fallback}"`,
]) test(`subscript warnings pause before output and validate continuation: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(source, { fs, commands });
    let paused = false;
    for (let count = 0; count < 200 && !paused; count++) {
      const event = await execution.step();
      paused = event?.kind === 'before-arithmetic-error' && event.message === 'a: bad array subscript';
    }
    assert.equal(paused, true);
    assert.equal(execution.result.stderr.length, 0);
    const snapshot = execution.snapshot();
    for (const mutate of [
      (frame: Record<string, unknown>) => { frame.key = 'injected'; },
      (frame: Record<string, unknown>) => { frame.destination = { value: 'injected', selected: false }; },
      (frame: Record<string, unknown>) => { frame.part = -1; },
    ]) {
      const state = JSON.parse(snapshot);
      mutate(state.frames.at(-1));
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'fallback');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'a: bad array subscript\n');
  } finally { await fs.destroy(); }
});
