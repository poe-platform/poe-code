import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results; native reference commands are not run in tests.
const cases = [
  {
    "source": "readonly PWD=before; cd /; printf '<%s><%s><%s>' \"$?\" \"$PWD\" \"$OLDPWD\"",
    "output": "<1><before><before>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "PWD=before; readonly OLDPWD=old; cd /; printf '<%s><%s><%s>' \"$?\" \"$PWD\" \"$OLDPWD\"",
    "output": "<1></><old>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly REPLY=old; read <<< new; printf '<%s><%s>' \"$?\" \"$REPLY\"",
    "output": "<1><old>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "a=(one two); readonly a; read -a a <<< 'new values'; printf '<%s><%s>' \"$?\" \"${a[*]}\"",
    "output": "<1><one two>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "a=(one two); readonly a; read 'a[i++]' <<< new; printf '<%s><%s><%s>' \"$?\" \"${i-unset}\" \"${a[*]}\"",
    "output": "<1><1><one two>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "a=(one two); readonly a; unset 'a[i++]'; printf '<%s><%s><%s>' \"$?\" \"${i-unset}\" \"${a[*]}\"",
    "output": "<1><unset><one two>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "a=(one two); readonly a; trap 'printf \"<%s><%s>\" \"${i-unset}\" \"${a[*]}\"' EXIT; a=([i++]=$(printf effect >&2))",
    "output": "<unset><one two>",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "a=(one two); readonly a; a=($(printf effect >&2)); printf after",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "a=(one two); readonly a; declare -a a=($(printf effect >&2)); printf '<%s><%s>' \"$?\" \"${a[*]}\"",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": true
  },
  {
    "source": "a=(one two); readonly a; declare -a a[i++]=$(printf effect >&2); printf '<%s><%s><%s>' \"$?\" \"${i-unset}\" \"${a[*]}\"",
    "output": "<1><unset><one two>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": true
  },
  {
    "source": "a=(one two); readonly a; readonly -a a=($(printf effect >&2)); printf '<%s><%s>' \"$?\" \"${a[*]}\"",
    "output": "",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": true
  },
  {
    "source": "readonly x; trap 'printf \"<%s>\" \"${x-unset}\"' EXIT; : \"${x:=$(printf effect >&2)}\"",
    "output": "<unset>",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": true
  },
  {
    "source": "readonly fd=10; : {fd}<&0; printf '<%s><%s>' \"$?\" \"$fd\"",
    "output": "<1><10>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly fd=10; exec {fd}<&0; printf '<%s><%s>' \"$?\" \"$fd\"",
    "output": "<1><10>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly child=old; : & wait -p child; printf '<%s><%s>' \"$?\" \"$child\"",
    "output": "<1><old>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly child=old; : & wait -p child \"$!\"; printf '<%s><%s>' \"$?\" \"$child\"",
    "output": "<1><old>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly BASH_REMATCH=(old); [[ abc =~ '(b)' ]]; printf '<%s><%s>' \"$?\" \"${BASH_REMATCH[*]}\"",
    "output": "<1><>",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly BASH_REMATCH=(old); [[ abc =~ (b) ]]; printf '<%s><%s>' \"$?\" \"${BASH_REMATCH[*]}\"",
    "output": "<0><b b>",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "a=(old); readonly a; mapfile -O 1 a <<< new; printf '<%s><%s>' \"$?\" \"${a[*]}\"",
    "output": "<1><old>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "f(){ readonly a; }; mapfile -c 1 -C f a <<< new; printf '<%s><%s>' \"$?\" \"${a[*]}\"",
    "output": "<0><new\n>",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "f(){ unset a; readonly a; }; mapfile -c 1 -C f a <<< new; printf '<%s><%s>' \"$?\" \"${a[*]}\"",
    "output": "<0><>",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "declare -ri x=1; i=0; trap 'printf \"<%s>\" \"$i\"' EXIT; x=i++",
    "output": "<0>",
    "status": 1,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "declare -ri x=1; i=0; x=i++ :; printf '<%s><%s>' \"$?\" \"$i\"",
    "output": "<0><0>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "declare -ri x=1; i=0; trap 'printf \"<%s>\" \"$i\"' EXIT; ((x=i++)); printf '<%s>' \"$?\"",
    "output": "<1><1>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x=1; i=0; let 'x=i++'; printf '<%s><%s>' \"$?\" \"$i\"",
    "output": "<1><1>",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "x=outer; f(){ local x=inner; declare -gr x=global; x=changed; }; f; declare -p x",
    "output": "declare -r x=\"global\"\n",
    "status": 0,
    "diagnostic": "",
    "effect": false
  },
  {
    "source": "readonly x=outer; f(){ declare -g x=changed; printf '<%s>' \"$?\"; }; f; declare -p x",
    "output": "<1>declare -r x=\"outer\"\n",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x=outer; f(){ local -a x; printf '<%s>' \"$?\"; }; f; declare -p x",
    "output": "<1>declare -r x=\"outer\"\n",
    "status": 0,
    "diagnostic": "readonly variable",
    "effect": false
  },
  {
    "source": "readonly x=outer; f(){ local -A x; printf '<%s>' \"$?\"; }; f; declare -p x",
    "output": "<1>declare -r x=\"outer\"\n",
    "status": 0,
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
