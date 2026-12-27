import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {"source": "{fd}<<< text; printf 'fd:%s|' \"${fd-unset}\"; [[ -e /dev/fd/10 ]]; printf 'open:%s|' \"$?\"", "stdout": "fd:unset|open:1|", "stderr": "", "status": 0},
  {"source": "declare -n r=x; {r}<<< text; printf 'r:%s,x:%s|' \"${r-unset}\" \"${x-unset}\"; [[ -e /dev/fd/10 ]]; printf 'open:%s|' \"$?\"", "stdout": "r:unset,x:unset|open:1|", "stderr": "", "status": 0},
  {"source": "declare -n r='arr[-1]'; {r}<<< text; printf 'status:%s|' \"$?\"; declare -p arr", "stdout": "status:1|", "stderr": "arr[-1]: bad array subscript\nr: cannot assign fd to variable\ndeclare: arr: not found\n", "status": 1},
  {"source": "i=0; {arr[i++]}<<< text; declare -p i arr", "stdout": "declare -- i=\"0\"\n", "stderr": "declare: arr: not found\n", "status": 1},
  {"source": "x=initial; x=assigned {fd}<<< text; declare -p x fd", "stdout": "declare -- x=\"assigned\"\n", "stderr": "declare: fd: not found\n", "status": 1},
  {"source": "x=initial; declare -n r='arr[-1]'; x=assigned {r}<<< text; printf 'status:%s|' \"$?\"; declare -p x arr", "stdout": "status:1|declare -- x=\"assigned\"\n", "stderr": "arr[-1]: bad array subscript\nr: cannot assign fd to variable\ndeclare: arr: not found\n", "status": 1},
  {"source": "x=initial; declare -n r='arr[$((x=4))]'; {r}<<< text; declare -p x arr", "stdout": "declare -- x=\"initial\"\n", "stderr": "declare: arr: not found\n", "status": 1},
  {"source": "x=initial; x=assigned {arr[2]}<<< text; declare -p x arr", "stdout": "declare -- x=\"assigned\"\n", "stderr": "declare: arr: not found\n", "status": 1},
  {"source": "readonly x=old; declare -n r=x; {r}<<< text; printf 'status:%s|' \"$?\"; declare -p x", "stdout": "status:1|declare -r x=\"old\"\n", "stderr": "x: readonly variable\nr: cannot assign fd to variable\n", "status": 0},
  {"source": "x=old; x=new {fd}<<< \"$(printf %s \"$x\" >&2)\"; declare -p x fd", "stdout": "declare -- x=\"new\"\n", "stderr": "newdeclare: fd: not found\n", "status": 1},
  {"source": "x=old; x=new {arr[x=4]}<<< text; declare -p x arr", "stdout": "declare -- x=\"new\"\n", "stderr": "declare: arr: not found\n", "status": 1},
  {"source": "x=old; x=new {arr[$(printf %s \"$x\" >&2; printf 2)]}<<< text; declare -p x arr", "stdout": "declare -- x=\"new\"\n", "stderr": "newdeclare: arr: not found\n", "status": 1},
  {"source": "declare -n r=x; {r}<<< text <&\"$r\"; printf 'status:%s|' \"$?\"; declare -p x", "stdout": "status:0|", "stderr": "declare: x: not found\n", "status": 1},
  {"source": "{fd}<<< text <&\"$fd\"; printf 'status:%s|' \"$?\"; declare -p fd", "stdout": "status:0|", "stderr": "declare: fd: not found\n", "status": 1},
  {"source": "declare -n r='arr[$(printf %s \"$BASH_SUBSHELL\" >&2; printf 2)]'; {r}<<< text; declare -p arr", "stdout": "", "stderr": "1declare: arr: not found\n", "status": 1},
  {"source": "f() { local x=old; declare -n r=x; {r}<<< text; declare -p x r; }; f; declare -p x", "stdout": "declare -- x=\"old\"\ndeclare -n r=\"x\"\n", "stderr": "declare: x: not found\n", "status": 1},
  {"source": "f() { local x=old; declare -n r=x; x=new {r}<<< text; declare -p x r; }; f; declare -p x", "stdout": "declare -- x=\"new\"\ndeclare -n r=\"x\"\n", "stderr": "declare: x: not found\n", "status": 1},
  {"source": "set -a; x=initial; x=assigned {fd}<<< text; declare -p x fd", "stdout": "declare -x x=\"assigned\"\n", "stderr": "declare: fd: not found\n", "status": 1},
  {"source": "i=0; i=$((i+1)) {arr[i++]}<<< text; declare -p i arr", "stdout": "declare -- i=\"1\"\n", "stderr": "declare: arr: not found\n", "status": 1},
  {"source": "declare -n r='arr[-1]'; x=one {r}<<< text && printf wrong; printf 'status:%s|' \"$?\"; declare -p x", "stdout": "status:1|declare -- x=\"one\"\n", "stderr": "arr[-1]: bad array subscript\nr: cannot assign fd to variable\n", "status": 0},
  {"source": "x=old; readonly x; x=new {fd}<<< text; printf wrong", "stdout": "", "stderr": "x: readonly variable\n", "status": 1},
  {"source": "declare -n r='arr[-1]'; {fd}<<< text; printf 'status:%s|' \"$?\"; declare -p fd arr", "stdout": "status:0|", "stderr": "declare: fd: not found\ndeclare: arr: not found\n", "status": 1},
  {"source": "declare -n r='arr[-1]'; {r}<<< text; printf 'status:%s|' \"$?\"; declare -p fd arr", "stdout": "status:1|", "stderr": "arr[-1]: bad array subscript\nr: cannot assign fd to variable\ndeclare: fd: not found\ndeclare: arr: not found\n", "status": 1},
  {"source": "declare -n r='arr[-1]'; ! {fd}<<< text; printf 'status:%s|' \"$?\"; declare -p fd arr", "stdout": "status:1|", "stderr": "declare: fd: not found\ndeclare: arr: not found\n", "status": 1},
  {"source": "declare -n r='arr[-1]'; ! {r}<<< text; printf 'status:%s|' \"$?\"; declare -p fd arr", "stdout": "status:0|", "stderr": "arr[-1]: bad array subscript\nr: cannot assign fd to variable\ndeclare: fd: not found\ndeclare: arr: not found\n", "status": 1},
  {"source": "declare -n r='arr[-1]'; set -e; {fd}<<< text; printf 'status:%s|' \"$?\"; declare -p fd arr", "stdout": "status:0|", "stderr": "declare: fd: not found\ndeclare: arr: not found\n", "status": 1},
  {"source": "declare -n r='arr[-1]'; set -e; {r}<<< text; printf 'status:%s|' \"$?\"; declare -p fd arr", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "declare -n r='arr[-1]'; trap 'printf \"ERR:%s|\" \"$?\"' ERR; {fd}<<< text; printf 'status:%s|' \"$?\"; declare -p fd arr", "stdout": "status:0|ERR:1|", "stderr": "declare: fd: not found\ndeclare: arr: not found\n", "status": 1},
  {"source": "declare -n r='arr[-1]'; trap 'printf \"ERR:%s|\" \"$?\"' ERR; {r}<<< text; printf 'status:%s|' \"$?\"; declare -p fd arr", "stdout": "ERR:1|status:1|ERR:1|", "stderr": "arr[-1]: bad array subscript\nr: cannot assign fd to variable\ndeclare: fd: not found\ndeclare: arr: not found\n", "status": 1},
  {"source": "declare -n r='arr[-1]'; set -E; trap 'printf \"ERR:%s|\" \"$?\"' ERR; {fd}<<< text; printf 'status:%s|' \"$?\"; declare -p fd arr", "stdout": "status:0|ERR:1|", "stderr": "declare: fd: not found\ndeclare: arr: not found\n", "status": 1},
  {"source": "declare -n r='arr[-1]'; set -E; trap 'printf \"ERR:%s|\" \"$?\"' ERR; {r}<<< text; printf 'status:%s|' \"$?\"; declare -p fd arr", "stdout": "ERR:1|status:1|ERR:1|", "stderr": "arr[-1]: bad array subscript\nr: cannot assign fd to variable\ndeclare: fd: not found\ndeclare: arr: not found\n", "status": 1},
  {"source": "x=$(exit 7) {fd}<<< text; printf 'status:%s|' \"$?\"; declare -p x fd", "stdout": "status:0|declare -- x=\"\"\n", "stderr": "declare: fd: not found\n", "status": 1},
  {"source": "{fd}<<< \"$(exit 7)\"; printf 'status:%s|' \"$?\"; declare -p fd", "stdout": "status:0|", "stderr": "declare: fd: not found\n", "status": 1},
  {"source": "trap 'printf EXIT' EXIT; {fd}<<< text; printf done", "stdout": "doneEXIT", "stderr": "", "status": 0},
  {"source": "i=0; {arr[i++]}<<< text | :; printf 'status:%s|' \"$?\"; declare -p i arr", "stdout": "status:0|declare -- i=\"0\"\n", "stderr": "declare: arr: not found\n", "status": 1},
  {"source": "i=0; {arr[i++]}<<< text & wait \"$!\"; printf 'status:%s|' \"$?\"; declare -p i arr", "stdout": "status:0|declare -- i=\"0\"\n", "stderr": "declare: arr: not found\n", "status": 1},
  {"source": "declare -n r='arr[$(printf %s \"$BASH_SUBSHELL\" >&2; printf 2)]'; {r}<<< text | :; printf \"%s\" \"${arr-unset}\"", "stdout": "unset", "stderr": "1", "status": 0},
  {"source": "declare -n r='arr[$(printf %s \"$BASH_SUBSHELL\" >&2; printf 2)]'; {r}<<< text & wait \"$!\"; printf \"%s\" \"${arr-unset}\"", "stdout": "unset", "stderr": "2", "status": 0},
  {"source": "set -e; declare -n r='arr[-1]'; {r}<<< text; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -e; declare -n r='arr[-1]'; ! {r}<<< text; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\n", "status": 0},
  {"source": "set -e; declare -n r='arr[-1]'; {r}<<< text && printf wrong; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\n", "status": 0},
  {"source": "set -e; declare -n r='arr[-1]'; if {r}<<< text; then printf wrong; fi; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\n", "status": 0},
  {"source": "set -e; trap 'printf ERR' ERR; declare -n r='arr[-1]'; {r}<<< text; printf after", "stdout": "ERR", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -e; trap 'printf ERR' ERR; declare -n r='arr[-1]'; ! {r}<<< text; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\n", "status": 0},
  {"source": "set -e; trap 'printf ERR' ERR; declare -n r='arr[-1]'; {r}<<< text && printf wrong; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\n", "status": 0},
  {"source": "set -e; trap 'printf ERR' ERR; declare -n r='arr[-1]'; if {r}<<< text; then printf wrong; fi; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\n", "status": 0},
  {"source": "set -eE; trap 'printf ERR' ERR; declare -n r='arr[-1]'; {r}<<< text; printf after", "stdout": "ERR", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -eE; trap 'printf ERR' ERR; declare -n r='arr[-1]'; ! {r}<<< text; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\n", "status": 0},
  {"source": "set -eE; trap 'printf ERR' ERR; declare -n r='arr[-1]'; {r}<<< text && printf wrong; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\n", "status": 0},
  {"source": "set -eE; trap 'printf ERR' ERR; declare -n r='arr[-1]'; if {r}<<< text; then printf wrong; fi; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\n", "status": 0},
  {"source": "set -e; declare -n r='arr[-1]'; : {r}<<< text; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -e; declare -n r='arr[-1]'; ! : {r}<<< text; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -e; declare -n r='arr[-1]'; if : {r}<<< text; then :; fi; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -eE; trap 'printf ERR' ERR; declare -n r='arr[-1]'; : {r}<<< text; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -eE; trap 'printf ERR' ERR; declare -n r='arr[-1]'; ! : {r}<<< text; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -eE; trap 'printf ERR' ERR; declare -n r='arr[-1]'; if : {r}<<< text; then :; fi; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "i=0; <<< \"$((i++))\"; declare -p i", "stdout": "declare -- i=\"1\"\n", "stderr": "", "status": 0},
  {"source": "x=old; x=new <<< \"$(printf %s \"$x\" >&2)\"; declare -p x", "stdout": "declare -- x=\"new\"\n", "stderr": "new", "status": 0},
  {"source": "empty=; $empty {fd}<<< text; printf '%s' \"${fd-unset}\"", "stdout": "unset", "stderr": "", "status": 0},
  {"source": "x=old; x=new > \"$((x=4))\"; declare -p x", "stdout": "declare -- x=\"4\"\n", "stderr": "", "status": 0},
  {"source": "{fd}<<< text <&\"$fd\"; printf '%s' \"${fd-unset}\"", "stdout": "unset", "stderr": "", "status": 0},
  {"source": "trap 'printf CHLD' CHLD; > output; printf after", "stdout": "after", "stderr": "", "status": 0},
  {"source": "f() { local i=0; <<< \"$((i++))\"; declare -p i; }; f", "stdout": "declare -- i=\"1\"\n", "stderr": "", "status": 0},
  {"source": "x=old; x=new > output; read -r x < output; declare -p x", "stdout": "declare -- x=\"\"\n", "stderr": "", "status": 0},
  {"source": "set -e; ! > missing/output; printf after", "stdout": "after", "stderr": "missing/output: No such file or directory\n", "status": 0},
  {"source": "x=old; x=new > missing/output; printf '%s|' \"$?\"; declare -p x", "stdout": "1|declare -- x=\"new\"\n", "stderr": "missing/output: No such file or directory\n", "status": 0},
  {"source": "a=old; a=new b=$a <<< \"$b\"; declare -p a b", "stdout": "declare -- a=\"new\"\ndeclare -- b=\"new\"\n", "stderr": "", "status": 0},
  {"source": "BASH_SUBSHELL=7; <<< \"$(printf %s \"$BASH_SUBSHELL\" >&2)\"; printf '%s' \"$BASH_SUBSHELL\"", "stdout": "7", "stderr": "8", "status": 0},
  {"source": "x=$(exit 7) > output; printf '%s' \"$?\"", "stdout": "7", "stderr": "", "status": 0},
  {"source": "> \"$(printf output; exit 7)\"; printf '%s' \"$?\"", "stdout": "7", "stderr": "", "status": 0},
  {"source": "<<< \"$(exit 7)\"; printf '%s' \"$?\"", "stdout": "7", "stderr": "", "status": 0},
  {"source": "x=$(exit 7) > output | :; printf '%s,' \"${PIPESTATUS[@]}\"", "stdout": "7,0,", "stderr": "", "status": 0},
  {"source": "x=$(exit 7) > output & wait \"$!\"; printf '%s' \"$?\"", "stdout": "7", "stderr": "", "status": 0},
  {"source": "x=$(exit 7) | :; printf '%s,' \"${PIPESTATUS[@]}\"", "stdout": "7,0,", "stderr": "", "status": 0},
  {"source": "x=$(exit 7) & wait \"$!\"; printf '%s' \"$?\"", "stdout": "7", "stderr": "", "status": 0},
  {"source": "i=0; <<< \"$((i++))\" | :; declare -p i", "stdout": "declare -- i=\"0\"\n", "stderr": "", "status": 0},
  {"source": "i=0; <<< \"$((i++))\" & wait \"$!\"; declare -p i", "stdout": "declare -- i=\"0\"\n", "stderr": "", "status": 0},
  {"source": "set -e; <<< \"$(exit 7)\"; printf after", "stdout": "", "stderr": "", "status": 7},
  {"source": "! <<< \"$(exit 7)\"; printf '%s' \"$?\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "trap 'printf CHLD' CHLD; {fd}> output; printf after", "stdout": "CHLDafter", "stderr": "", "status": 0},
  {"source": "x=old; x=new {fd}> \"${x}.out\"; printf '%s' \"$x\"", "stdout": "new", "stderr": "", "status": 0},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`redirection-only isolation ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' }, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(typeof fixture.stdout === 'string' ? new TextDecoder().decode(execution.result.stdout) : Array.from(execution.result.stdout), fixture.stdout, fixture.source);
    assert.deepEqual(typeof fixture.stderr === 'string' ? new TextDecoder().decode(execution.result.stderr) : Array.from(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});
