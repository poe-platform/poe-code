import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results; native reference commands are not run in tests.
const cases = [
  {
    "source": "readonly -a a; declare -p a",
    "output": "declare -r a\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly -A a; declare -p a",
    "output": "declare -r a\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "x=one; readonly -a x; declare -p x",
    "output": "declare -r x=\"one\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "x=one; readonly -A x; declare -p x",
    "output": "declare -r x=\"one\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly -a x=one; declare -p x",
    "output": "declare -ar x=([0]=\"one\")\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly -A x=one; declare -p x",
    "output": "declare -Ar x=([0]=\"one\" )\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly x=old; readonly -p x; declare -p x",
    "output": "declare -r x=\"old\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "x=old; readonly -p x; x=new; printf after",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly -x x; printf '<%s>' \"$?\"; declare -p x",
    "output": "<2>",
    "status": 1,
    "diagnostic": "invalid option",
    "effect": false
  },
  {
    "source": "readonly -i x; printf '<%s>' \"$?\"; declare -p x",
    "output": "<2>",
    "status": 1,
    "diagnostic": "invalid option",
    "effect": false
  },
  {
    "source": "readonly -n x; printf '<%s>' \"$?\"; declare -p x",
    "output": "<0>",
    "status": 1,
    "diagnostic": "not found",
    "effect": false
  },
  {
    "source": "readonly -r x; printf '<%s>' \"$?\"; declare -p x",
    "output": "<2>",
    "status": 1,
    "diagnostic": "invalid option",
    "effect": false
  },
  {
    "source": "readonly -f missing; printf '<%s>' \"$?\"",
    "output": "<1>",
    "status": 0,
    "diagnostic": "not a function",
    "effect": false
  },
  {
    "source": "f(){ :; }; readonly -af f; declare -Fp f",
    "output": "declare -fr f\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "f(){ :; }; readonly -pf f; declare -Fp f",
    "output": "declare -fr f\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly x=one; declare -xi x=two; printf '<%s>' \"$?\"; declare -p x",
    "output": "<1>declare -r x=\"one\"\n",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x=one; declare -a x=two; printf '<%s>' \"$?\"; declare -p x",
    "output": "<1>declare -r x=\"one\"\n",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x=one; declare +r -x x; printf '<%s>' \"$?\"; declare -p x",
    "output": "<1>declare -r x=\"one\"\n",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "declare -ir a=(1 2); i=0; trap 'printf \"<%s>\" \"$i\"' EXIT; a[0]=i++",
    "output": "<0>",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x=one; trap 'printf \"<%s>\" \"${y-unset}\"' EXIT; y=two x=bad",
    "output": "<two>",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x=one; trap 'printf \"<%s>\" \"${y-unset}\"' EXIT; y=two : \"${x:=bad}\"; printf '<%s>' \"${y-unset}\"",
    "output": "<unset><unset>",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "a=(old); readonly a; : {a[i++]}<&0; printf '<%s><%s><%s>' \"$?\" \"${i-unset}\" \"${a[*]}\"",
    "output": "<1><1><old>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "a=(old); readonly a; : & wait -p 'a[i++]' \"$!\"; printf '<%s><%s><%s>' \"$?\" \"${i-unset}\" \"${a[*]}\"",
    "output": "<0><1><old>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "a=(old); readonly a; : & wait -p 'a[i++]'; printf '<%s><%s><%s>' \"$?\" \"${i-unset}\" \"${a[*]}\"",
    "output": "<0><unset><old>",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly OPTARG=old; getopts :a x -q; printf '<%s><%s>' \"$?\" \"$OPTARG\"",
    "output": "<0><old>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x=old; getopts :a x -q; printf '<%s><%s><%s>' \"$?\" \"$x\" \"$OPTARG\"",
    "output": "<2><old><q>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x=old; getopts a: x -a; printf '<%s><%s><%s>' \"$?\" \"$x\" \"${OPTARG-unset}\"",
    "output": "<2><old><unset>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "x=outer; f(){ local -r x=inner; (x=bad); printf '<%s><%s>' \"$?\" \"$x\"; }; f; x=changed; declare -p x",
    "output": "<1><inner>declare -- x=\"changed\"\n",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "x=outer; f(){ local x=inner; readonly x; g; }; g(){ local x=bad; printf '<%s><%s>' \"$?\" \"$x\"; }; f; declare -p x",
    "output": "<0><bad>declare -- x=\"outer\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "f(){ readonly -a a=(one two); }; f; declare -p a",
    "output": "declare -ar a=([0]=\"one\" [1]=\"two\")\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "f(){ readonly x=one; }; f; declare -p x",
    "output": "declare -r x=\"one\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly x=one; (declare +r x); printf '<%s>' \"$?\"; declare -p x",
    "output": "<1>declare -r x=\"one\"\n",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "x=one; (readonly x); x=two; declare -p x",
    "output": "declare -- x=\"two\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "x=one; value=$(readonly x); x=two; declare -p x",
    "output": "declare -- x=\"two\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "declare -A a=([key]=value); readonly a; printf '%s\\n' \"${a[@]@A}\"",
    "output": "declare\n-Ar\na=([key]=\"value\" )\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "declare -air a=(1 2); printf '%s\\n' \"${a[@]@A}\"",
    "output": "declare\n-air\na=([0]=\"1\" [1]=\"2\")\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "declare -A a=([key]=value); readonly a; unset 'a[$(printf effect >&2)]'; printf '<%s>' \"$?\"",
    "output": "<1>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x; read 'a[${x:=one}]' <<< value; printf unreachable",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x; value=$((a[${x:=one}])); printf unreachable",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly OPTARG=old; getopts a x; printf \"<%s><%s>\" \"$?\" \"${OPTARG-unset}\"; OPTARG=new; declare -p OPTARG",
    "output": "<1><unset>declare -- OPTARG=\"new\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly OPTARG=old; getopts a x -a; printf \"<%s><%s>\" \"$?\" \"${OPTARG-unset}\"",
    "output": "<0><old>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x=old; getopts a x -a; getopts a x; printf \"<%s><%s>\" \"$?\" \"$x\"",
    "output": "<1><old>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly BASH_REMATCH=(old); [[ abc =~ (b) ]]; declare -p BASH_REMATCH; BASH_REMATCH[0]=new; declare -p BASH_REMATCH",
    "output": "declare -a BASH_REMATCH=([0]=\"b\" [1]=\"b\")\ndeclare -a BASH_REMATCH=([0]=\"new\" [1]=\"b\")\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly BASH_REMATCH=(old); [[ abc =~ nomatch ]]; declare -p BASH_REMATCH",
    "output": "declare -a BASH_REMATCH=()\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly -n x=foo; declare -p x",
    "output": "declare -- x=\"foo\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "x=old; readonly -n x=new; declare -p x",
    "output": "declare -- x=\"new\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly x=old; readonly -n x; x=new; printf after",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "f(){ :; }; readonly -nf f; declare -Fp f",
    "output": "declare -f f\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "f(){ :; }; readonly -f f; readonly -nf f; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<0>declare -fr f\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly -n bad-name; printf \"<%s>\" \"$?\"",
    "output": "<1>",
    "status": 0,
    "diagnostic": "not a valid identifier",
    "effect": false
  },
  {
    "source": "readonly -n -p x; printf \"<%s>\" \"$?\"",
    "output": "<0>",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly -na a=(one two); declare -p a",
    "output": "declare -a a=([0]=\"one\" [1]=\"two\")\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "f(){ :; }; readonly -f f=bad; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -f f\n",
    "status": 0,
    "diagnostic": "not a function",
    "effect": false
  },
  {
    "source": "readonly x=one; readonly -p | while IFS= read -r line; do case $line in *' x='*) printf '%s\\n' \"$line\";; esac; done",
    "output": "declare -r x=\"one\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly -A a=([key]=value); readonly -A",
    "output": "declare -Ar a=([key]=\"value\" )\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly x=one; declare -rp x; declare +r -p x",
    "output": "declare -r x=\"one\"\ndeclare -r x=\"one\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly x=one; f(){ local x=bad; }; f || :; declare -p x",
    "output": "declare -r x=\"one\"\n",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "x=outer; f(){ local -r x=inner; local x=bad; printf '<%s>' \"$?\"; }; f; declare -p x",
    "output": "<1>declare -- x=\"outer\"\n",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "x=outer; f(){ local -r x=inner; g; declare -p x; }; g(){ local x=bad; printf '<%s>' \"$?\"; }; f; declare -p x",
    "output": "<0>declare -r x=\"inner\"\ndeclare -- x=\"outer\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly -a a=(old); f(){ local a=(new); printf \"local:%s\" \"$?\"; }; f; printf outer; declare -p a",
    "output": "local:1outerdeclare -ar a=([0]=\"old\")\n",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "f(){ local -r a=(old); g; declare -p a; }; g(){ local a=(new); declare -p a; }; f",
    "output": "declare -a a=([0]=\"new\")\ndeclare -ar a=([0]=\"old\")\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly -a a=(old); f(){ local a[0]=new; printf \"local:%s\" \"$?\"; }; f; declare -p a",
    "output": "local:1declare -ar a=([0]=\"old\")\n",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "f(){ local -r a=(old); g; declare -p a; }; g(){ local a[0]=new; declare -p a; }; f",
    "output": "declare -a a=([0]=\"new\")\ndeclare -ar a=([0]=\"old\")\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly x; for y in \"${x:=new}\"; do :; done; printf unreachable",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x; case \"${x:=new}\" in *) :;; esac; printf unreachable",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x; [[ ${x:=new} == new ]]; printf unreachable",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x; if : \"${x:=new}\"; then :; fi; printf unreachable",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x; declare -A a; read 'a[${x:=new}]' <<< value; printf unreachable",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x; declare -A a; key='a[${x:=new}]'; printf \"%s\" \"${!key}\"; printf unreachable",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x; : {a[${x:=new}]}<&0; printf unreachable",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  }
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
    assert.equal(diagnostic.includes('effect'), entry.effect, diagnostic);
    if (entry.diagnostic) assert.ok(diagnostic.includes(entry.diagnostic), diagnostic);
    else assert.equal(diagnostic, '');
  } finally { await fs.destroy(); }
});
