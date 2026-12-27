import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 outcomes; native commands are not run by these tests.
const fixtures = [
  {
    "source": "f(){ : old; }; declare -fr f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -rf f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -Fr f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -f -r f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -r -f f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -fr +r f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare +r -fr f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -fr +i f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -fr +f f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -fr +x f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -frx f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -frx f\ndeclare -frx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; typeset -fr f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; typeset -rf f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; typeset -Fr f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; typeset -f -r f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; typeset -r -f f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; typeset -fr +r f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; typeset +r -fr f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; typeset -fr +i f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; typeset -fr +f f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; typeset -fr +x f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; typeset -frx f; printf \"<%s>\" \"$?\"; declare -fp f; declare -Fp f",
    "output": "<0>f () \n{ \n    : old\n}\ndeclare -frx f\ndeclare -frx f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -fr f; f(){ : new; }; printf \"<%s>\" \"$?\"; declare -fp f",
    "output": "<1>f () \n{ \n    : old\n}\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ : old; }; declare -fr f; unset -f f; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -fr f\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ : old; }; declare -fr f; unset f; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -fr f\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ : old; }; declare -fr f; f=value; unset f; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<0>declare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -fr f; declare +r -f f; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -fr f\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ : old; }; declare -fr f; declare -fx +r f; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -fr f\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ : old; }; declare -fr f; declare -fx f; export -pf; export -nf f; declare -Fp f",
    "output": "f () \n{ \n    : old\n}\ndeclare -frx f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -fr f; declare -fr f; printf \"<%s>\" \"$?\"",
    "output": "<0>",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -fr f; declare -fr missing f other; printf \"<%s>\" \"$?\"; declare -F",
    "output": "<1>declare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -fr f; declare +r -fp f; printf \"<%s>\" \"$?\"",
    "output": "f () \n{ \n    : old\n}\ndeclare -fr f\n<0>",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -fr f; declare -frp f; declare -fr; declare -Fr",
    "output": "f () \n{ \n    : old\n}\ndeclare -fr f\nf () \n{ \n    : old\n}\ndeclare -fr f\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ : old; }; declare -fr f; declare -fri f; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -fr f\n",
    "status": 0,
    "diagnostic": "invalid option"
  },
  {
    "source": "f(){ : old; }; declare -fr f; declare -fr -- f=bad; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -fr f\n",
    "status": 0,
    "diagnostic": "make functions"
  },
  {
    "source": "f(){ : old; }; declare -fr f; (f(){ : child; }; printf \"<%s>\" \"$?\"); declare -Fp f",
    "output": "<1>declare -fr f\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ : old; }; declare -fr f; value=$(f(){ : child; }; printf '<%s>' \"$?\"); printf '<%s>' \"$value\"; declare -Fp f",
    "output": "<<1>>declare -fr f\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ : old; }; declare -fr f; eval 'f(){ : new; }'; printf '<%s>' \"$?\"; declare -Fp f",
    "output": "<1>declare -fr f\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ : old; }; declare -fr f; g(){ declare +r -f f; }; g; printf '<%s>' \"$?\"; declare -Fp f",
    "output": "<1>declare -fr f\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ : old; }; declare -fr f; set -e; f(){ : new; }; printf unreachable",
    "output": "",
    "status": 1,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ : old; }; declare -fr f; set -e; f(){ : new; } || printf caught; declare -Fp f",
    "output": "caughtdeclare -fr f\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; declare -fx g; declare -fr; declare -Fr; declare -Frx; declare +r -F",
    "output": "f () \n{ \n    :\n}\ndeclare -fr f\ndeclare -fr f\ndeclare -fr f\ndeclare -fx g\ndeclare -fr f\ndeclare -fx g\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; (declare -fr f); f(){ : new; }; declare -Fp f",
    "output": "declare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; value=$(declare -fr f); f(){ : new; }; declare -Fp f",
    "output": "declare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare -frp f; f(){ : new; }; declare -Fp f",
    "output": "f () \n{ \n    :\n}\ndeclare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare -Frp f; f(){ : new; }; declare -Fp f",
    "output": "declare -f f\ndeclare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "g(){ f(){ :; }; declare -fr f; }; g; f(){ : new; }; declare -Fp f",
    "output": "declare -fr f\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; unset -f f g; printf \"<%s>\" \"$?\"; declare -F",
    "output": "<1>declare -fr f\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; declare -f +r f g; printf \"<%s>\" \"$?\"; declare -F",
    "output": "<1>declare -fr f\ndeclare -f g\n",
    "status": 0,
    "diagnostic": "readonly function"
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; declare -fx g; declare -Frxi",
    "output": "declare -fr f\ndeclare -fx g\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; declare -fx g; declare -fxr",
    "output": "f () \n{ \n    :\n}\ndeclare -fr f\ng () \n{ \n    :\n}\ndeclare -fx g\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; declare -fx g; declare -Fr +x",
    "output": "declare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; declare -fx g; declare -Fx +r",
    "output": "declare -fx g\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; declare -fx g; declare -fi",
    "output": "",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; declare -fx g; declare -fix",
    "output": "g () \n{ \n    :\n}\ndeclare -fx g\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; declare -fx g; declare -fir",
    "output": "f () \n{ \n    :\n}\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; declare -fx g; declare -f +i -x",
    "output": "g () \n{ \n    :\n}\ndeclare -fx g\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; declare -fx g; declare -fr +i +r",
    "output": "f () \n{ \n    :\n}\ndeclare -fr f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; g(){ :; }; declare -fr f; declare -fx g; declare -f +i +x",
    "output": "f () \n{ \n    :\n}\ndeclare -fr f\ng () \n{ \n    :\n}\ndeclare -fx g\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare +i -f missing; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare +i -f f=bad; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -f f\n",
    "status": 0,
    "diagnostic": "make functions"
  },
  {
    "source": "f(){ :; }; declare +i -f -x missing; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare +i -f +x f; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<0>declare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare -f +f missing; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare -f +f f=bad; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -f f\n",
    "status": 0,
    "diagnostic": "make functions"
  },
  {
    "source": "f(){ :; }; declare -f -i +i missing; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -f f\n",
    "status": 0,
    "diagnostic": "invalid option"
  },
  {
    "source": "f(){ :; }; declare -f -ir +i missing; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -f f\n",
    "status": 0,
    "diagnostic": "invalid option"
  },
  {
    "source": "f(){ :; }; declare -f -ir +i f; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -f f\n",
    "status": 0,
    "diagnostic": "invalid option"
  },
  {
    "source": "f(){ :; }; declare -f -ir +i -p f; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "f () \n{ \n    :\n}\n<0>declare -f f\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ :; }; declare -f +f +r missing; printf \"<%s>\" \"$?\"; declare -Fp f",
    "output": "<1>declare -f f\n",
    "status": 0,
    "diagnostic": null
  }
];
for (const fixture of fixtures) test('readonly functions restore at every boundary: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output);
    const diagnostic = new TextDecoder().decode(execution.result.stderr);
    if (fixture.diagnostic) assert.ok(diagnostic.includes(fixture.diagnostic), diagnostic);
    else assert.equal(diagnostic, '');
  } finally { await fs.destroy(); }
});
