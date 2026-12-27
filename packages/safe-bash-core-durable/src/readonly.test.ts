import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results; native reference commands are not run in tests.
const cases = [
  {"source": "readonly x=one; declare -p x; printf '%s\\n' \"${x@a}\" \"${x@A}\"", "output": "declare -r x=\"one\"\nr\ndeclare -r x='one'\n", "status": 0, "diagnostic": ""},
  {"source": "readonly x; declare -p x; printf '<%s>\\n' \"${x-default}\" \"${x@a}\"", "output": "declare -r x\n<default>\n<r>\n", "status": 0, "diagnostic": ""},
  {"source": "readonly x=one; x=two; printf unreachable", "output": "", "status": 1, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; x+=two; printf unreachable", "output": "", "status": 1, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; export x=two; printf 'status:%s:%s' \"$?\" \"$x\"", "output": "status:1:one", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; declare x=two; printf 'status:%s:%s' \"$?\" \"$x\"", "output": "status:1:one", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; unset x; printf 'status:%s:%s' \"$?\" \"$x\"", "output": "status:1:one", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; declare +r x; printf 'status:%s:%s' \"$?\" \"$x\"", "output": "status:1:one", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; declare -i x; declare -p x", "output": "declare -ir x=\"one\"\n", "status": 0, "diagnostic": ""},
  {"source": "declare -ri x=2+3; declare -p x", "output": "declare -ir x=\"5\"\n", "status": 0, "diagnostic": ""},
  {"source": "readonly x=one; f(){ local x=two; printf 'local:%s:%s\\n' \"$x\" \"$?\"; }; f; declare -p x", "output": "local:one:1\ndeclare -r x=\"one\"\n", "status": 0, "diagnostic": "readonly variable"},
  {"source": "x=outer; f(){ local -r x=inner; declare -p x; }; f; declare -p x", "output": "declare -r x=\"inner\"\ndeclare -- x=\"outer\"\n", "status": 0, "diagnostic": ""},
  {"source": "x=outer; f(){ local x=inner; declare -gr x=global; declare -p x; }; f; declare -p x", "output": "declare -- x=\"inner\"\ndeclare -r x=\"global\"\n", "status": 0, "diagnostic": ""},
  {"source": "readonly -a a=(one two); declare -p a; printf '%s' \"${a[@]@a}\"", "output": "declare -ar a=([0]=\"one\" [1]=\"two\")\narar", "status": 0, "diagnostic": ""},
  {"source": "a=(one two); readonly a; a[0]=changed; printf unreachable", "output": "", "status": 1, "diagnostic": "readonly variable"},
  {"source": "a=(one two); readonly a; unset 'a[0]'; printf '%s:%s' \"$?\" \"${a[0]}\"", "output": "1:one", "status": 0, "diagnostic": "readonly variable"},
  {"source": "a=(one two); readonly a; i=0; a[i++]=changed; printf unreachable", "output": "", "status": 1, "diagnostic": "readonly variable"},
  {"source": "i=0; readonly x=one; x=$(printf changed); printf unreachable", "output": "", "status": 1, "diagnostic": "readonly variable"},
  {"source": "readonly x=1; ((x++)); printf '%s:%s' \"$?\" \"$x\"", "output": "1:1", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=1; let x++; printf '%s:%s' \"$?\" \"$x\"", "output": "1:1", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=1; value=$((x++)); printf unreachable", "output": "", "status": 1, "diagnostic": "readonly variable"},
  {"source": "readonly x; printf '%s' \"${x:=changed}\"; printf unreachable", "output": "", "status": 1, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; read x <<< two; printf '%s:%s' \"$?\" \"$x\"", "output": "1:one", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly a=one; mapfile a <<< two; printf '%s:%s' \"$?\" \"$a\"", "output": "1:one", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; for x in two; do printf body; done; printf after", "output": "after", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly OPTIND; getopts a x -a; printf '%s:%s:%s' \"$?\" \"$OPTIND\" \"$x\"", "output": "0:1:a", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly OPTARG; getopts a: x -a arg; printf '%s:%s:%s' \"$?\" \"$OPTARG\" \"$x\"", "output": "0::a", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; x=two :; printf '%s:%s' \"$?\" \"$x\"", "output": "0:one", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; x=two printf ran; printf '%s:%s' \"$?\" \"$x\"", "output": "ran0:one", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; x=two declare -p x; printf '%s:%s' \"$?\" \"$x\"", "output": "declare -r x=\"one\"\n0:one", "status": 0, "diagnostic": "readonly variable"},
  {"source": "f(){ printf original; }; readonly -f f; f(){ printf changed; }; f", "output": "original", "status": 0, "diagnostic": "readonly function"},
  {"source": "f(){ printf original; }; readonly -f f; unset -f f; printf '%s:' \"$?\"; f", "output": "1:original", "status": 0, "diagnostic": "readonly function"},
  {"source": "readonly x=one y=two; readonly x=changed z=three; declare -p x y z", "output": "declare -r x=\"one\"\ndeclare -r y=\"two\"\ndeclare -r z=\"three\"\n", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; export -n x; declare -p x", "output": "declare -r x=\"one\"\n", "status": 0, "diagnostic": ""},
  {"source": "readonly x; unset x; declare -p x", "output": "declare -r x\n", "status": 0, "diagnostic": "readonly variable"},
  {"source": "i=0; a=(one); readonly a; trap 'printf \"i:%s\\n\" \"$i\"' EXIT; a[i++]=changed", "output": "i:1\n", "status": 1, "diagnostic": "readonly variable"},
  {"source": "i=0; a=(one); readonly a; trap 'printf \"i:%s\\n\" \"$i\"' EXIT; a[i++]=$(printf effect >&2)", "output": "i:1\n", "status": 1, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; x=$(printf effect >&2); printf after", "output": "", "status": 1, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; export x=$(printf effect >&2); printf after", "output": "after", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; x=$(printf effect >&2) printf command; printf after", "output": "commandafter", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; f(){ local x; printf '%s:%s' \"$?\" \"$x\"; }; f", "output": "1:one", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; f(){ declare x; printf '%s:%s' \"$?\" \"$x\"; }; f", "output": "1:one", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; readonly x; printf '%s:%s' \"$?\" \"$x\"", "output": "0:one", "status": 0, "diagnostic": ""},
  {"source": "declare -ri x=1; i=0; export x=i++; printf '%s:%s' \"$?\" \"$i\"", "output": "1:0", "status": 0, "diagnostic": "readonly variable"},
  {"source": "declare -ri x=1; i=0; declare x=i++; printf '%s:%s' \"$?\" \"$i\"", "output": "1:0", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; readonly +r x; printf '%s:%s' \"$?\" \"$x\"", "output": "1:one", "status": 0, "diagnostic": "not a valid identifier"},
  {"source": "readonly x=one; read x y <<< 'two three'; printf '%s:%s:%s' \"$?\" \"$x\" \"$y\"", "output": "1:one:", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=one; read y x <<< 'two three'; printf '%s:%s:%s' \"$?\" \"$x\" \"$y\"", "output": "1:one:two", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly OPTIND; getopts ab x -ab; printf '%s:%s:%s\\n' \"$?\" \"$OPTIND\" \"$x\"; getopts ab x -ab; printf '%s:%s:%s' \"$?\" \"$OPTIND\" \"$x\"", "output": "0:1:a\n0:1:b", "status": 0, "diagnostic": "readonly variable"},
  {"source": "readonly x=old; getopts a x -a; printf '%s:%s:%s' \"$?\" \"$OPTIND\" \"$x\"", "output": "2:2:old", "status": 0, "diagnostic": "readonly variable"},
  {"source": "a=(one two); readonly a; declare -a a; printf '%s:' \"$?\"; declare -p a", "output": "0:declare -ar a=([0]=\"one\" [1]=\"two\")\n", "status": 0, "diagnostic": ""},
  {"source": "readonly x=one; declare -a x; printf '%s:' \"$?\"; declare -p x", "output": "0:declare -ar x=([0]=\"one\")\n", "status": 0, "diagnostic": ""},
  {"source": "readonly x=one; declare -A x; printf '%s:' \"$?\"; declare -p x", "output": "0:declare -Ar x=([0]=\"one\" )\n", "status": 0, "diagnostic": ""},
  {"source": "readonly x=one; declare +i x; printf '%s:' \"$?\"; declare -p x", "output": "0:declare -r x=\"one\"\n", "status": 0, "diagnostic": ""},
  {"source": "readonly x=one; export x; declare -p x", "output": "declare -rx x=\"one\"\n", "status": 0, "diagnostic": ""}
];
for (const entry of cases) test('readonly bindings retain their behavior at every boundary: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.output);
    const diagnostic = new TextDecoder().decode(execution.result.stderr);
    if (entry.diagnostic) assert.ok(diagnostic.includes(entry.diagnostic), diagnostic);
    else assert.equal(diagnostic, '');
  } finally { await fs.destroy(); }
});
