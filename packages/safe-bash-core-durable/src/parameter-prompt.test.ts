import { mkdirFusePath } from 'safe-bash-contracts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
// Recorded Bash outputs retain raw bytes; invocation-specific diagnostic prefixes are omitted.
const cases = [
  {"source": "i=0; x='${a[i++]:=v}'; printf '%s' \"${x@P}\"; declare -p a i", "stdout": [118, 100, 101, 99, 108, 97, 114, 101, 32, 45, 97, 32, 97, 61, 40, 91, 49, 93, 61, 34, 118, 34, 41, 10, 100, 101, 99, 108, 97, 114, 101, 32, 45, 45, 32, 105, 61, 34, 50, 34, 10], "stderr": "", "status": 0},
  {"source": "x='${a[$(printf effect >&2; printf 3)]:=v}'; printf '%s' \"${x@P}\"; declare -p a", "stdout": [118, 100, 101, 99, 108, 97, 114, 101, 32, 45, 97, 32, 97, 61, 40, 91, 51, 93, 61, 34, 118, 34, 41, 10], "stderr": "effecteffect", "status": 0},
  {"source": "declare -A a; x='${a[$(printf effect >&2; printf key)]:=v}'; printf '%s' \"${x@P}\"; declare -p a", "stdout": [118, 100, 101, 99, 108, 97, 114, 101, 32, 45, 65, 32, 97, 61, 40, 91, 107, 101, 121, 93, 61, 34, 118, 34, 32, 41, 10], "stderr": "effecteffect", "status": 0},

  {"source": "x='${a[1/0]}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 62, 97, 102, 116, 101, 114], "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 0},
  {"source": "x='${a[1/0]:-fallback}'; printf '<%s>' \"${x@P}\"", "stdout": [60, 102, 97, 108, 108, 98, 97, 99, 107, 62], "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 0},
  {"source": "a=(hi); x='${a[1/0]}'; printf '<%s>' \"${x@P}\"", "stdout": [60, 104, 105, 62], "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 0},
  {"source": "set -u; x='$((missing))'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [], "stderr": "missing: unbound variable\n", "status": 127},
  {"source": "readonly a=1; x='$((a++))'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 36, 40, 40, 97, 43, 43, 41, 41, 62, 97, 102, 116, 101, 114], "stderr": "a: readonly variable\n", "status": 0},
  {"source": "x='pre${a[1/0]}post'; printf '<%s>' \"${x@P}\"", "stdout": [60, 112, 114, 101, 112, 111, 115, 116, 62], "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 0},
  {"source": "x='${a[1/0]:=new}'; printf '<%s>' \"${x@P}\"; declare -p a", "stdout": [60, 110, 101, 119, 62, 100, 101, 99, 108, 97, 114, 101, 32, 45, 97, 32, 97, 61, 40, 91, 48, 93, 61, 34, 110, 101, 119, 34, 41, 10], "stderr": "1/0: division by 0 (error token is \"0\")\n1/0: division by 0 (error token is \"0\")\n", "status": 0},

  {"source": "readonly r; x='${r:=value}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [], "stderr": "r: readonly variable\n", "status": 1},
  {"source": "declare -i n; x='${n:=1/0}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [], "stderr": "x: 1/0: division by 0 (error token is \"0\")\n", "status": 1},
  {"source": "set -u; x='${a[missing]}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [], "stderr": "missing: unbound variable\n", "status": 127},
  {"source": "x='${!bad}'; bad='not a name'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 36, 123, 33, 98, 97, 100, 125, 62, 97, 102, 116, 101, 114], "stderr": "not a name: invalid variable name\n", "status": 0},
  {"source": "x='pre${bad@X}post'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 112, 114, 101, 112, 111, 115, 116, 62, 97, 102, 116, 101, 114], "stderr": "", "status": 0},
  {"source": "x='pre${bad!op}post'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 112, 114, 101, 36, 123, 98, 97, 100, 33, 111, 112, 125, 112, 111, 115, 116, 62, 97, 102, 116, 101, 114], "stderr": "pre${bad!op}post: bad substitution\n", "status": 0},
  {"source": "x='${v:=ok}$(printf side >&2; printf result)${missing?err}'; printf '<%s>:%s' \"${x@P}\" \"$v\"", "stdout": [60, 36, 123, 118, 58, 61, 111, 107, 125, 36, 40, 112, 114, 105, 110, 116, 102, 32, 115, 105, 100, 101, 32, 62, 38, 50, 59, 32, 112, 114, 105, 110, 116, 102, 32, 114, 101, 115, 117, 108, 116, 41, 36, 123, 109, 105, 115, 115, 105, 110, 103, 63, 101, 114, 114, 125, 62, 58, 111, 107], "stderr": "sidemissing: err\n", "status": 0},
  {"source": "x='$(printf side >&2; printf result)${missing?err}'; printf '<%s>' \"${x@P}\"", "stdout": [60, 36, 40, 112, 114, 105, 110, 116, 102, 32, 115, 105, 100, 101, 32, 62, 38, 50, 59, 32, 112, 114, 105, 110, 116, 102, 32, 114, 101, 115, 117, 108, 116, 41, 36, 123, 109, 105, 115, 115, 105, 110, 103, 63, 101, 114, 114, 125, 62], "stderr": "sidemissing: err\n", "status": 0},
  {"source": "x='$(exit 4)'; y=before; y=${x@P}; printf '<%s>:%s' \"$y\" \"$?\"", "stdout": [60, 62, 58, 48], "stderr": "", "status": 0},
  {"source": "set -- 'a b' c; IFS=:; x='$@|$*'; printf '<%s>' \"${x@P}\"", "stdout": [60, 97, 32, 98, 32, 99, 124, 97, 32, 98, 58, 99, 62], "stderr": "", "status": 0},
  {"source": "x='${v:=a b}'; IFS=:; printf '<%s>' ${x@P}", "stdout": [60, 97, 32, 98, 62], "stderr": "", "status": 0},
  {"source": "x=('a b' 'c d'); IFS=:; printf '<%s>' ${x[@]@P}", "stdout": [60, 97, 32, 98, 62, 60, 99, 32, 100, 62], "stderr": "", "status": 0},
  {"source": "x='~/x'; HOME=/home; printf '<%s>' \"${x@P}\"", "stdout": [60, 126, 47, 120, 62], "stderr": "", "status": 0},
  {"source": "x='{a,b}'; printf '<%s>' \"${x@P}\"", "stdout": [60, 123, 97, 44, 98, 125, 62], "stderr": "", "status": 0},
  {"source": "x=$'a\\xffb'; printf '<%s>' \"${x@P}\"", "stdout": [60, 97, 255, 98, 62], "stderr": "", "status": 0},
  {"source": "x='\\D{literal}'; printf '<%s>' \"${x@P}\"", "stdout": [60, 108, 105, 116, 101, 114, 97, 108, 62], "stderr": "", "status": 0},
  {"source": "x='$(printf ok | printf sink)'; printf '<%s>' \"${x@P}\"", "stdout": [60, 115, 105, 110, 107, 62], "stderr": "", "status": 0},
  {"source": "x='${y@P}'; y='${missing?err}'; printf '<%s>' \"${x@P}\"", "stdout": [60, 36, 123, 109, 105, 115, 115, 105, 110, 103, 63, 101, 114, 114, 125, 62], "stderr": "missing: err\n", "status": 0},
  {"source": "x='\\[\\001\\]\\[\\002\\]'; printf '%s' \"${x@P}\"", "stdout": [1, 2], "stderr": "", "status": 0},

  {"source": "x='last\\'; printf '<%s>' \"${x@P}\"", "stdout": [60, 108, 97, 115, 116, 92, 62], "stderr": "", "status": 0},
  {"source": "x='a\\000b'; printf '<%s>' \"${x@P}\"", "stdout": [60, 97, 98, 62], "stderr": "", "status": 0},
  {"source": "x='\\0x|\\00x|\\000x|\\01x|\\001x|\\378|\\777'; printf '%s' \"${x@P}\"", "stdout": [92, 48, 120, 124, 92, 48, 48, 120, 124, 120, 124, 92, 48, 49, 120, 124, 1, 120, 124, 92, 51, 55, 56, 124, 255], "stderr": "", "status": 0},
  {"source": "x='\\001X\\002Y\\177Z'; printf '%s' \"${x@P}\"", "stdout": [1, 88, 2, 89, 127, 90], "stderr": "", "status": 0},
  {"source": "x='${bad'; printf before; printf '<%s>' \"${x@P}\"; printf after", "stdout": [98, 101, 102, 111, 114, 101, 60, 36, 123, 98, 97, 100, 62, 97, 102, 116, 101, 114], "stderr": "${bad: bad substitution\n", "status": 0},
  {"source": "x='$(printf missing'; printf before; printf '<%s>' \"${x@P}\"; printf after", "stdout": [98, 101, 102, 111, 114, 101, 60, 109, 105, 115, 115, 105, 110, 62, 97, 102, 116, 101, 114], "stderr": "command substitution: unexpected EOF while looking for matching `)'\n", "status": 0},
  {"source": "x='`printf missing'; printf before; printf '<%s>' \"${x@P}\"; printf after", "stdout": [98, 101, 102, 111, 114, 101, 60, 96, 112, 114, 105, 110, 116, 102, 32, 109, 105, 115, 115, 105, 110, 103, 62, 97, 102, 116, 101, 114], "stderr": "bad substitution: no closing \"`\" in `printf missing\n", "status": 0},
  {"source": "x='\\n${bad!op}'; printf '<%s>' \"${x@P}\"", "stdout": [60, 10, 36, 123, 98, 97, 100, 33, 111, 112, 125, 62], "stderr": "\n${bad!op}: bad substitution\n", "status": 0},
  {"source": "x='\\\\${bad!op}'; printf '<%s>' \"${x@P}\"", "stdout": [60, 36, 123, 98, 97, 100, 33, 111, 112, 125, 62], "stderr": "", "status": 0},
  {"source": "x='${v:=ok}${missing?bad}'; printf '<%s>:%s' \"${x@P}\" \"$v\"", "stdout": [60, 36, 123, 118, 58, 61, 111, 107, 125, 36, 123, 109, 105, 115, 115, 105, 110, 103, 63, 98, 97, 100, 125, 62, 58, 111, 107], "stderr": "missing: bad\n", "status": 0},
  {"source": "trap 'printf EXIT' EXIT; x='${missing?bad}'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 36, 123, 109, 105, 115, 115, 105, 110, 103, 63, 98, 97, 100, 125, 62, 97, 102, 116, 101, 114, 69, 88, 73, 84], "stderr": "missing: bad\n", "status": 0},
  {"source": "x='$(printf pre; printf %s \"${missing?bad}\"; printf skipped)post'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 112, 114, 101, 112, 111, 115, 116, 62, 97, 102, 116, 101, 114], "stderr": "missing: bad\n", "status": 0},
  {"source": "trap 'printf EXIT' EXIT; x='$(printf pre; printf %s \"${missing?bad}\")post'; printf '<%s>' \"${x@P}\"; printf after", "stdout": [60, 112, 114, 101, 112, 111, 115, 116, 62, 97, 102, 116, 101, 114, 69, 88, 73, 84], "stderr": "missing: bad\n", "status": 0},
  {"source": "set -e; x='$(exit 3)'; y=\"${x@P}\"; printf '<%s>:%s' \"$y\" \"$?\"", "stdout": [60, 62, 58, 48], "stderr": "", "status": 0},
  {"source": "false; x='$(false)'; printf '%s:%s' \"${x@P}\" \"$?\"", "stdout": [58, 48], "stderr": "", "status": 0},
  {"source": "x='${v:=ok}'; v=prefix printf '%s|%s' \"${x@P}\" \"$v\"; printf '|%s' \"$v\"", "stdout": [111, 107, 124, 111, 107, 124, 111, 107], "stderr": "", "status": 0},
  {"source": "x='\"$@\"'; set -- a b; printf '<%s>' \"${x@P}\"", "stdout": [60, 34, 97, 32, 98, 34, 62], "stderr": "", "status": 0},
  {"source": "x=\"'$USER'\"; USER=alice; printf '<%s>' \"${x@P}\"", "stdout": [60, 39, 102, 105, 120, 101, 100, 39, 62], "stderr": "", "status": 0},
  {"source": "x='a\\\nb'; printf '<%s>' \"${x@P}\"", "stdout": [60, 97, 98, 62], "stderr": "", "status": 0},
  {"source": "x='${y@P}'; y='value $z'; z=ok; printf '<%s>' \"${x@P}\"", "stdout": [60, 118, 97, 108, 117, 101, 32, 111, 107, 62], "stderr": "", "status": 0},
  {"source": "x=('${v:=one}' '$v'); printf '<%s>' \"${x[@]@P}\"", "stdout": [60, 111, 110, 101, 62, 60, 111, 110, 101, 62], "stderr": "", "status": 0},
  {"source": "x='\\101\\044USER'; USER=alice; printf '<%s>' \"${x@P}\"", "stdout": [60, 65, 97, 108, 105, 99, 101, 62], "stderr": "", "status": 0},
  {"source": "PROMPT_DIRTRIM=1; HOME=/home; cd /usr/local/bin; x='\\w|\\W'; printf '%s' \"${x@P}\"", "stdout": [46, 46, 46, 47, 98, 105, 110, 124, 98, 105, 110], "stderr": "", "status": 0},
  {"source": "PROMPT_DIRTRIM=2; HOME=/usr; cd /usr/local/bin; x='\\w|\\W'; printf '%s' \"${x@P}\"", "stdout": [126, 47, 108, 111, 99, 97, 108, 47, 98, 105, 110, 124, 98, 105, 110], "stderr": "", "status": 0},
  {"source": "HOME=/; cd /usr; x='\\w|\\W'; printf '%s' \"${x@P}\"", "stdout": [47, 117, 115, 114, 124, 117, 115, 114], "stderr": "", "status": 0},
  {"source": "HOME=/usr; cd /usr; x='\\w|\\W'; printf '%s' \"${x@P}\"", "stdout": [126, 124, 126], "stderr": "", "status": 0},

  {"source": "x=plain; printf '<%s>' \"${x@P}\"", "stdout": [60, 112, 108, 97, 105, 110, 62], "stderr": "", "status": 0},
  {"source": "unset x; printf '<%s>' \"${x@P}\"", "stdout": [60, 62], "stderr": "", "status": 0},
  {"source": "set -u; printf '<%s>' \"${x@P}\"", "stdout": [], "stderr": "x: unbound variable\n", "status": 127},
  {"source": "x='hello $USER'; USER=alice; printf '<%s>' \"${x@P}\"", "stdout": [60, 104, 101, 108, 108, 111, 32, 97, 108, 105, 99, 101, 62], "stderr": "", "status": 0},
  {"source": "x='\\n\\r\\e\\a\\\\'; printf '%s' \"${x@P}\"", "stdout": [10, 13, 27, 7, 92], "stderr": "", "status": 0},
  {"source": "x='\\001\\012\\033\\777\\x41'; printf '%s' \"${x@P}\"", "stdout": [1, 10, 27, 255, 92, 120, 52, 49], "stderr": "", "status": 0},
  {"source": "x='\\[hello\\]'; printf '%s' \"${x@P}\"", "stdout": [104, 101, 108, 108, 111], "stderr": "", "status": 0},
  {"source": "x='\\s|\\#|\\!|\\j'; printf '%s' \"${x@P}\"", "stdout": [98, 97, 115, 104, 124, 48, 124, 49, 124, 48], "stderr": "", "status": 0},
  {"source": "cd /; x='\\w|\\W'; printf '%s' \"${x@P}\"", "stdout": [47, 124, 47], "stderr": "", "status": 0},
  {"source": "x='$(printf effect >&2; printf text)'; printf before; printf '<%s>' \"${x@P}\"; printf after", "stdout": [98, 101, 102, 111, 114, 101, 60, 116, 101, 120, 116, 62, 97, 102, 116, 101, 114], "stderr": "effect", "status": 0},
  {"source": "shopt -u promptvars; x='$(printf effect >&2; printf text)'; printf '<%s>' \"${x@P}\"", "stdout": [60, 36, 40, 112, 114, 105, 110, 116, 102, 32, 101, 102, 102, 101, 99, 116, 32, 62, 38, 50, 59, 32, 112, 114, 105, 110, 116, 102, 32, 116, 101, 120, 116, 41, 62], "stderr": "", "status": 0},
  {"source": "shopt -u promptvars; x='\\n$USER'; USER=alice; printf '<%s>' \"${x@P}\"", "stdout": [60, 10, 36, 85, 83, 69, 82, 62], "stderr": "", "status": 0},
  {"source": "x='${y:-fallback}'; printf '<%s>' \"${x@P}\"", "stdout": [60, 102, 97, 108, 108, 98, 97, 99, 107, 62], "stderr": "", "status": 0},
  {"source": "x=('one $y' 'two $y'); y=value; printf '<%s>' \"${x[@]@P}\"", "stdout": [60, 111, 110, 101, 32, 118, 97, 108, 117, 101, 62, 60, 116, 119, 111, 32, 118, 97, 108, 117, 101, 62], "stderr": "", "status": 0},
  {"source": "x=('one $y' 'two $y'); y=value; IFS=:; printf '<%s>' \"${x[*]@P}\"", "stdout": [60, 111, 110, 101, 32, 118, 97, 108, 117, 101, 58, 116, 119, 111, 32, 118, 97, 108, 117, 101, 62], "stderr": "", "status": 0},
  {"source": "declare -A x=([key]='hi $y'); y=value; printf '<%s>' \"${x[key]@P}\"", "stdout": [60, 104, 105, 32, 118, 97, 108, 117, 101, 62], "stderr": "", "status": 0},
  {"source": "x='hi $y'; declare -n r=x; y=value; printf '<%s>' \"${r@P}\"", "stdout": [60, 104, 105, 32, 118, 97, 108, 117, 101, 62], "stderr": "", "status": 0},
  {"source": "x='$(printf partial; exit 3)'; printf '<%s>:%s' \"${x@P}\" \"$?\"", "stdout": [60, 112, 97, 114, 116, 105, 97, 108, 62, 58, 48], "stderr": "", "status": 0},
  {"source": "x='$((i++))'; i=2; printf '<%s>:%s' \"${x@P}\" \"$i\"", "stdout": [60, 50, 62, 58, 51], "stderr": "", "status": 0},
  {"source": "x='${y:=created}'; printf '<%s>:%s' \"${x@P}\" \"$y\"", "stdout": [60, 99, 114, 101, 97, 116, 101, 100, 62, 58, 99, 114, 101, 97, 116, 101, 100], "stderr": "", "status": 0},
  {"source": "x='${missing?fatal}'; printf before; printf '%s' \"${x@P}\"; printf after", "stdout": [98, 101, 102, 111, 114, 101, 36, 123, 109, 105, 115, 115, 105, 110, 103, 63, 102, 97, 116, 97, 108, 125, 97, 102, 116, 101, 114], "stderr": "missing: fatal\n", "status": 0},
  {"source": "x='$((1/0))'; printf before; printf '%s' \"${x@P}\"; printf after", "stdout": [98, 101, 102, 111, 114, 101, 36, 40, 40, 49, 47, 48, 41, 41, 97, 102, 116, 101, 114], "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 0},
  {"source": "x='${bad!op}'; printf before; printf '%s' \"${x@P}\"; printf after", "stdout": [98, 101, 102, 111, 114, 101, 36, 123, 98, 97, 100, 33, 111, 112, 125, 97, 102, 116, 101, 114], "stderr": "${bad!op}: bad substitution\n", "status": 0},
  {"source": "set -u; x='$missing'; printf before; printf '%s' \"${x@P}\"; printf after", "stdout": [98, 101, 102, 111, 114, 101, 36, 109, 105, 115, 115, 105, 110, 103, 97, 102, 116, 101, 114], "stderr": "missing: unbound variable\n", "status": 0},
  {"source": "x='\\$USER'; USER=alice; printf '<%s>' \"${x@P}\"", "stdout": [60, 36, 85, 83, 69, 82, 62], "stderr": "", "status": 0},
  {"source": "x='\"$USER\"'; USER=alice; printf '<%s>' \"${x@P}\"", "stdout": [60, 34, 97, 108, 105, 99, 101, 34, 62], "stderr": "", "status": 0},
  {"source": "x='`printf value`'; printf '<%s>' \"${x@P}\"", "stdout": [60, 118, 97, 108, 117, 101, 62], "stderr": "", "status": 0},
  {"source": "x='a b no-match-*'; printf '<%s>' ${x@P}", "stdout": [60, 97, 62, 60, 98, 62, 60, 110, 111, 45, 109, 97, 116, 99, 104, 45, 42, 62], "stderr": "", "status": 0},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`prompt transform ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'false', async execute() { return { exitCode: 1 }; } }]);
  try {
    await mkdirFusePath(fs, '/usr/local/bin', { recursive: true });
    let execution = new DurableExecution(fixture.source, { fs, commands, argv0: 'bash', env: { USER: 'fixed' } });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(Array.from(execution.result.stdout), fixture.stdout);
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`prompt time escapes use the virtual timezone, restore=${restore}`, async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2024, 0, 2, 15, 4, 5) });
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = String.raw`x='\d|\t|\T|\@|\A|\D{%Y-%m-%d %H:%M:%S}|\D{}'; printf '%s' "${'${x@P}'}"`;
  try {
    let execution = new DurableExecution(source, { fs, commands, env: { TZ: 'UTC', LC_ALL: 'C' } });
    while (execution.executionState !== 'finished') {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'Tue Jan 02|15:04:05|03:04:05|03:04 PM|15:04|2024-01-02 15:04:05|15:04:05');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`prompt identity comes from virtual passwd and hostname, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "printf 'user:x:101:101::/:/bin/sh\\n' > /etc/passwd; printf 'node.example\\n' > /etc/hostname; x='\\u|\\h|\\H|\\$|\\l'; printf '%s' \"${x@P}\"";
  try {
    await mkdirFusePath(fs, '/etc');
    let execution = new DurableExecution(source, { fs, commands, env: { USER: 'wrong', HOSTNAME: 'wrong', TTY: '/dev/pts/3' }, predicateIdentity: { effectiveUid: 101 } });
    while (execution.executionState !== 'finished') {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, predicateIdentity: { effectiveUid: 101 } });
    }
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'user|node|node.example|$|3');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`recursive prompts retain their depth budget, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "x='${x@P}'; printf '%s' \"${x@P}\"";
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxSyntaxDepth: 8 } });
    await assert.rejects(async () => {
      for (let count = 0; count < 100; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
    }, /Prompt expansion depth limit exceeded/);
    assert.equal(execution.result.stdout.length, 0);
  } finally { await fs.destroy(); }
});

test('prompt substitution outcomes and operand selection survive signals', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, delivered = false;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'effect', async execute(context) {
    calls++; await context.stdout.write(new TextEncoder().encode('done')); return { exitCode: 0 };
  } }]);
  const source = "trap 'x=changed; printf signal' USR1; x='$(effect)'; printf '<%s>' \"${x@P}\"; printf '|%s' \"$x\"";
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'prompt-leave') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(delivered); assert.equal(calls, 1); assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'signal<done>|changed');
  } finally { await fs.destroy(); }
});

test('completed prompt identity reads and timestamps survive signals and clock changes', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2024, 0, 2, 15, 4, 5) });
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "printf 'before.example\\n' > /etc/hostname; trap 'printf changed > /etc/hostname' USR1; x='\\t|\\h|\\H|\\t'; printf '%s' \"${x@P}\"";
  try {
    await mkdirFusePath(fs, '/etc');
    let execution = new DurableExecution(source, { fs, commands }), reads = 0;
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'after-prompt-read') { reads++; execution.deliverSignal('USR1'); context.mock.timers.setTime(Date.UTC(2030, 0, 1)); }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(reads, 1); assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '15:04:05|before|before.example|15:04:05');
  } finally { await fs.destroy(); }
});

test('prompt checkpoints reject mismatched sources, cursors, owners and identity reads', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "x='\\h $(printf value)'; printf '%s' \"${x@P}\"";
  try {
    const execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind !== 'before-prompt-read' && event.kind !== 'substitution-enter') continue;
      const snapshot = execution.snapshot();
      const mutations = event.kind === 'before-prompt-read' ? ['path', 'read-cursor', 'read-kind'] : ['reference', 'source-mode', 'source', 'owner', 'cursor', 'values', 'clock', 'identity'];
      for (const mutation of mutations) {
        const state = JSON.parse(snapshot), prompt = state.frames.findLast((frame: { kind: string }) => frame.kind === 'prompt');
        if (mutation === 'path') prompt.reading = '/private';
        if (mutation === 'read-cursor') prompt.cursor++;
        if (mutation === 'read-kind') prompt.reading = '/etc/passwd';
        if (mutation === 'reference') prompt.reference = 0;
        if (mutation === 'source-mode') delete state.sources.find((entry: { script: number }) => entry.script === prompt.reference).prompt;
        if (mutation === 'source') prompt.source = 'injected';
        if (mutation === 'owner') state.frames[state.frames.indexOf(prompt) - 1].phase = 'removed';
        if (mutation === 'cursor') prompt.cursor++;
        if (mutation === 'values') prompt.values.push('injected');
        if (mutation === 'clock') prompt.now = -1;
        if (mutation === 'identity') prompt.identity.private = 'injected';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
      }
      if (event.kind === 'substitution-enter') return;
    }
    assert.fail('Missing prompt checkpoint');
  } finally { await fs.destroy(); }
});

test('a live prompt pause precedes substitution commands and resumes once', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, paused = false;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'effect', async execute(context) {
    calls++; await context.stdout.write(new TextEncoder().encode('done')); return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution("x='$(effect)'; printf '%s' \"${x@P}\"", { fs, commands });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => { if (!paused && event.kind === 'prompt-enter') { paused = true; reached.resolve(); return 'pause'; } } });
  try {
    await reached.promise; await execution.pause(); assert.equal(calls, 0);
    execution.resume(); await running;
    assert.equal(calls, 1); assert.equal(new TextDecoder().decode(execution.result.stdout), 'done');
  } finally { if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

test('prompt identity reads retain cumulative input limits on restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "printf host > /etc/hostname; x='\\h'; printf '%s' \"${x@P}\" \"${x@P}\"";
  try {
    await mkdirFusePath(fs, '/etc');
    let execution = new DurableExecution(source, { fs, commands, limits: { maxInputBytes: 4 } }), inputBytes = 0;
    await assert.rejects(async () => {
      for (let count = 0; count < 100; count++) {
        await execution.step();
        const snapshot = execution.snapshot(); inputBytes = JSON.parse(snapshot).inputBytes;
        execution = DurableExecution.restore(source, snapshot, { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, limits: { maxInputBytes: 1000 } });
      }
    }, /limit|maxBytes|large|exceed/i);
    assert.equal(inputBytes, 4);
  } finally { await fs.destroy(); }
});

test('virtual version and login shell escapes omit invocation and build suffixes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "x='\\s|\\v|\\V|\\$'; printf '%s' \"${x@P}\"";
  try {
    let execution = new DurableExecution(source, { fs, commands, argv0: '/bin/-bash', env: { BASH_VERSION: '5.2.37(1)-release', EUID: '0' } });
    while (execution.executionState !== 'finished') {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'bash|5.2|5.2.37|#');
  } finally { await fs.destroy(); }
});

test('malformed backtick prompt diagnostics preserve raw bytes through restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "x=$'`printf \\xff'; printf '%s' \"${x@P}\"";
  try {
    let execution = new DurableExecution(source, { fs, commands });
    while (execution.executionState !== 'finished') {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.deepEqual(Array.from(execution.result.stdout), [...new TextEncoder().encode('`printf '), 255]);
    assert.deepEqual(Array.from(execution.result.stderr), [...new TextEncoder().encode('bad substitution: no closing "`" in `printf '), 255, 10]);
  } finally { await fs.destroy(); }
});
