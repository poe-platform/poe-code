import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results; no native processes are launched by this suite.
const cases = [
  {"source": "a=(zero one two); ref=\"a[1]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "<one>\n", "status": 0, "error": false},
  {"source": "a=(zero one two); ref=\"a[-1]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "<two>\n", "status": 0, "error": false},
  {"source": "a=(zero one two); i=0; ref=\"a[i++]\"; printf \"<%s><%s>\\n\" \"${!ref}\" \"$i\"", "output": "<zero><1>\n", "status": 0, "error": false},
  {"source": "a=(zero one two); i=0; ref=\"a[i++]\"; printf \"<%s><%s>\\n\" \"${!ref:-fallback}\" \"$i\"", "output": "<zero><1>\n", "status": 0, "error": false},
  {"source": "declare -ai a=(1 2); ref=\"a[0]\"; printf \"<%s><%s>\\n\" \"${!ref@a}\" \"${!ref@A}\"", "output": "<ai><declare -ai a='1'>\n", "status": 0, "error": false},
  {"source": "declare -Ai a=([key]=7); ref=\"a[key]\"; printf \"<%s><%s><%s>\\n\" \"${!ref}\" \"${!ref@a}\" \"${!ref@A}\"", "output": "<7><Ai><declare -Ai a='7'>\n", "status": 0, "error": false},
  {"source": "declare -A a=([x]=one [\"two words\"]=second); k=\"two words\"; ref='a[$k]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<second>\n", "status": 0, "error": false},
  {"source": "a=(zero one two); ref='a[$(printf 1)]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<one>\n", "status": 0, "error": false},
  {"source": "a=(); ref=\"a[2]\"; printf \"<%s>\\n\" \"${!ref:=2+3}\"; declare -p a", "output": "", "status": 1, "error": true},
  {"source": "declare -ai a; ref=\"a[2]\"; printf \"<%s>\\n\" \"${!ref:=2+3}\"; declare -p a", "output": "", "status": 1, "error": true},
  {"source": "a=(); i=0; ref=\"a[i++]\"; printf \"<%s><%s>\\n\" \"${!ref:=assigned}\" \"$i\"; declare -p a", "output": "", "status": 1, "error": true},
  {"source": "a=(one); ref=\"a[4]\"; printf \"<%s>\\n\" \"${!ref-fallback}\" \"${!ref+set}\"", "output": "<fallback>\n<>\n", "status": 0, "error": false},
  {"source": "a=(one); ref=\"a[4]\"; set -u; printf \"<%s>\\n\" \"${!ref}\"", "output": "", "status": 127, "error": true},
  {"source": "declare -A a=([x]=one); ref=\"a[]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "", "status": 1, "error": true},
  {"source": "a=(abc); ref=\"a[0]\"; printf \"<%s>\\n\" \"${!ref:1:1}\" \"${!ref#?}\" \"${!ref^^}\"", "output": "<b>\n<bc>\n<ABC>\n", "status": 0, "error": false},
  {"source": "a=(one); ref=\"a[1/0]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "", "status": 1, "error": true},
  {"source": "ref=\"a[0]; printf wrong\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "", "status": 1, "error": true},
  {"source": "ref=\"a[0]=wrong\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "", "status": 1, "error": true},
  {"source": "ref=\"a[0]tail\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "", "status": 1, "error": true},
  {"source": "a=scalar; ref=\"a[0]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "<scalar>\n", "status": 0, "error": false},
  {"source": "a=scalar; ref=\"a[1]\"; printf \"<%s>\\n\" \"${!ref:-missing}\"", "output": "<missing>\n", "status": 0, "error": false},
  {"source": "a=(zero one two); ref=\"a[-4]\"; printf \"<%s>\\n\" \"${!ref}\"; printf \"status:%s\\n\" \"$?\"", "output": "<>\nstatus:0\n", "status": 0, "error": true},
  {"source": "a=scalar; ref=\"a[-1]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "<>\n", "status": 0, "error": true},
  {"source": "unset a; ref=\"a[0]\"; printf \"<%s>\\n\" \"${!ref}\" \"${!ref:-fallback}\"", "output": "<>\n<fallback>\n", "status": 0, "error": false},
  {"source": "a=(zero one); ref=\"a[1+0]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "<one>\n", "status": 0, "error": false},
  {"source": "a=(zero one); i=0; ref=\"a[i++]\"; printf \"<%s><%s>\\n\" \"${!ref:+set}\" \"$i\"", "output": "<set><1>\n", "status": 0, "error": false},
  {"source": "a=(zero); i=3; ref=\"a[i++]\"; trap 'printf \"i:%s\\n\" \"$i\"' EXIT; printf \"<%s>\\n\" \"${!ref:=assigned}\"", "output": "i:4\n", "status": 1, "error": true},
  {"source": "a=(zero); i=3; ref=\"a[i++]\"; trap 'printf \"i:%s\\n\" \"$i\"' EXIT; printf \"<%s>\\n\" \"${!ref:?missing}\"", "output": "i:4\n", "status": 127, "error": true},
  {"source": "a=(zero); i=0; ref=\"a[i++]\"; printf \"<%s><%s>\\n\" \"${!ref:1:2}\" \"$i\"", "output": "<><2>\n", "status": 0, "error": false},
  {"source": "a=(zero); i=0; ref=\"a[i++]\"; printf \"<%s><%s>\\n\" \"${!ref@A}\" \"$i\"", "output": "<declare -a a><2>\n", "status": 0, "error": false},
  {"source": "a=(zero); i=0; ref=\"a[i++]\"; printf \"<%s><%s>\\n\" \"${!ref@a}\" \"$i\"", "output": "<a><2>\n", "status": 0, "error": false},
  {"source": "a=(zero); i=0; ref=\"a[i++]\"; printf \"<%s><%s>\\n\" \"${!ref#?}\" \"$i\"", "output": "<><2>\n", "status": 0, "error": false},
  {"source": "a=(zero one two); j=1; ref='a[$j]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<one>\n", "status": 0, "error": false},
  {"source": "a=(zero one two); b=(1); ref=\"a[b[0]]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "<one>\n", "status": 0, "error": false},
  {"source": "a=(zero one two); ref='a[$((1+1))]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<two>\n", "status": 0, "error": false},
  {"source": "a=(zero one two); i=0; ref='a[$((i++))]'; printf \"<%s><%s>\\n\" \"${!ref}\" \"$i\"", "output": "<zero><1>\n", "status": 0, "error": false},
  {"source": "a=(zero one two); ref='a[`printf 1`]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<one>\n", "status": 0, "error": false},
  {"source": "a=(zero one two); ref='a[$(printf 1)]'; printf \"<%s>\\n\" \"${!ref:-fallback}\"", "output": "<one>\n", "status": 0, "error": false},
  {"source": "a=(zero one); ref='a[\"1\"]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<one>\n", "status": 0, "error": false},
  {"source": "declare -A a=([x]=value); ref='a[\"x\"]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<value>\n", "status": 0, "error": false},
  {"source": "declare -A a=([\"two words\"]=value); key=\"two words\"; ref='a[\"$key\"]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<value>\n", "status": 0, "error": false},
  {"source": "declare -A a=([\"x]y\"]=value); ref='a[\"x]y\"]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<value>\n", "status": 0, "error": false},
  {"source": "declare -A a=([\"x=y\"]=value); ref='a[x=y]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<value>\n", "status": 0, "error": false},
  {"source": "declare -A a=([x]=value); ref='a[$(printf x)]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<value>\n", "status": 0, "error": false},
  {"source": "declare -A a=([x]=value); ref='a[\"\"]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<>\n", "status": 0, "error": true},
  {"source": "declare -A a=([x]=value); ref='a[$missing]'; printf \"<%s>\\n\" \"${!ref:-fallback}\"", "output": "<fallback>\n", "status": 0, "error": true},
  {"source": "a=(zero); ref=\"a[missing]\"; set -u; printf \"<%s>\\n\" \"${!ref}\"", "output": "", "status": 127, "error": true},
  {"source": "a=(zero); ref=\"a[2]\"; set -u; printf \"<%s>\\n\" \"${!ref@a}\"", "output": "", "status": 127, "error": true},
  {"source": "a=(zero); ref=\"a[2]\"; set -u; printf \"<%s>\\n\" \"${!ref:-fallback}\"", "output": "<fallback>\n", "status": 0, "error": false},
  {"source": "declare -a a; ref=\"a[2]\"; printf \"<%s>\\n\" \"${!ref@a}\" \"${!ref@A}\"", "output": "<a>\n<declare -a a>\n", "status": 0, "error": false},
  {"source": "declare -ai a; ref=\"a[2]\"; printf \"<%s>\\n\" \"${!ref@a}\" \"${!ref@A}\"", "output": "<ai>\n<declare -ai a>\n", "status": 0, "error": false},
  {"source": "a=(zero one); refs=(\"a[1]\"); printf \"<%s>\\n\" \"${!refs[0]}\"", "output": "<one>\n", "status": 0, "error": false},
  {"source": "a=(zero one); refs=(\"a[1]\"); printf \"<%s>\\n\" \"${!refs[0]@A}\"", "output": "<declare -a a='one'>\n", "status": 0, "error": false},
  {"source": "a=(zero one); ref=\"a[1]\"; a=changed copy=${!ref:-missing}; printf \"<%s>\\n\" \"$copy\"", "output": "<one>\n", "status": 0, "error": false},
  {"source": "a=(zero one); ref=\"a[1]\"; f(){ local -a a=(local inner); printf \"<%s>\\n\" \"${!ref}\"; }; f; printf \"<%s>\\n\" \"${!ref}\"", "output": "<inner>\n<one>\n", "status": 0, "error": false},
  {"source": "a=(zero one); ref=\"a[1]\"; printf \"<%s>\\n\" \"${!ref#$(printf o)}\"", "output": "<ne>\n", "status": 0, "error": false},
  {"source": "a=(zero one); ref=\"a[1]\"; printf \"<%s>\\n\" \"${!ref:=$(printf wrong)}\"", "output": "<one>\n", "status": 0, "error": false},
  {"source": "a=(zero); ref=\"a[2]\"; printf \"<%s>\\n\" \"${!ref:-$(printf fallback)}\"", "output": "<fallback>\n", "status": 0, "error": false},
  {"source": "ref='a[$(printf 0)]; printf wrong'; printf \"<%s>\\n\" \"${!ref}\"", "output": "", "status": 1, "error": true},
  {"source": "ref='a[$(printf 0)]=wrong'; printf \"<%s>\\n\" \"${!ref}\"", "output": "", "status": 1, "error": true},
  {"source": "ref='a[0]tail[1]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "", "status": 1, "error": true},
  {"source": "ref='a[0]>file[1]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "", "status": 1, "error": true}
];
for (const entry of cases) test('indirect array elements restore at every event: ' + entry.source, async () => {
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
    assert.equal(execution.result.stderr.length > 0, entry.error, new TextDecoder().decode(execution.result.stderr));
  } finally { await fs.destroy(); }
});
