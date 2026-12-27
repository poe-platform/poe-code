import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded native Bash outcomes; maintained tests do not start native processes.
const fixtures = [
  {
    "source": "f(){ local -; set -a; }; f; shopt -po allexport",
    "stdout": "set +o allexport\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "set -a; f(){ local -; set +a; }; f; shopt -po allexport",
    "stdout": "set -o allexport\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; set -a; local -; set -f; }; f; shopt -po allexport noglob",
    "stdout": "set -o allexport\nset +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ set -a; local -; set -f; }; f; shopt -po allexport noglob",
    "stdout": "set -o allexport\nset +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; set -a; g; shopt -po allexport noglob; }; g(){ local -; set +a -f; }; f; shopt -po allexport noglob",
    "stdout": "set -o allexport\nset +o noglob\nset +o allexport\nset +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; shopt -s nullglob; set -f; }; f; shopt -p nullglob; shopt -po noglob",
    "stdout": "shopt -s nullglob\nset +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; set -a; return 7; }; f; printf \"<%s>\\n\" \"$?\"; shopt -po allexport",
    "stdout": "<7>\nset +o allexport\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "local -; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<1>\n",
    "status": 0,
    "diagnostic": "can only be used in a function"
  },
  {
    "source": "f(){ local -- -; set -f; }; f; shopt -po noglob",
    "stdout": "set +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ declare -; set -f; }; f; shopt -po noglob",
    "stdout": "set -o noglob\n",
    "status": 0,
    "diagnostic": "not a valid identifier"
  },
  {
    "source": "f(){ typeset -; set -f; }; f; shopt -po noglob",
    "stdout": "set -o noglob\n",
    "status": 0,
    "diagnostic": "not a valid identifier"
  },
  {
    "source": "f(){ local -x -; set -f; }; f; shopt -po noglob",
    "stdout": "set +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local +x -; set -f; }; f; shopt -po noglob",
    "stdout": "set +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -a -; set -f; }; f; shopt -po noglob",
    "stdout": "set +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -A -; set -f; }; f; shopt -po noglob",
    "stdout": "set +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -p -; set -f; }; f; shopt -po noglob",
    "stdout": "set -o noglob\n",
    "status": 0,
    "diagnostic": "not found"
  },
  {
    "source": "f(){ local -; local -p -; local -p; local; }; f",
    "stdout": "declare -- -\nlocal -\nlocal -\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; local x=one; local -p; }; f",
    "stdout": "local -\ndeclare -- x=\"one\"\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ eval \"local -; set -f\"; shopt -po noglob; }; f; shopt -po noglob",
    "stdout": "set -o noglob\nset +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ (local -; set -f); set -a; }; f; shopt -po allexport noglob",
    "stdout": "set -o allexport\nset +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ v=$(local -; set -f); set -a; }; f; shopt -po allexport noglob",
    "stdout": "set -o allexport\nset +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; set -- changed; }; set -- original; f; printf \"<%s>\\n\" \"$1\"",
    "stdout": "<original>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; unset -v -- -; set -f; }; f; shopt -po noglob",
    "stdout": "set +o noglob\n",
    "status": 1,
    "diagnostic": "not a valid identifier"
  },
  {
    "source": "f(){ local -; local -; set -f; }; f; shopt -po noglob",
    "stdout": "set +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local - a=one; set -a; local -p a; }; f; shopt -po allexport",
    "stdout": "declare -- a=\"one\"\nset +o allexport\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local - -- a=one; set -f; }; f; shopt -po noglob",
    "stdout": "set +o noglob\n",
    "status": 1,
    "diagnostic": "not a valid identifier"
  },
  {
    "source": "local -x -; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<1>\n",
    "status": 0,
    "diagnostic": "can only be used in a function"
  },
  {
    "source": "f(){ local -; (local -p; set -f; local -; local -p); set -a; }; f; shopt -po allexport noglob",
    "stdout": "local -\nlocal -\nset +o allexport\nset +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; g; }; g(){ local -p; local -p -; }; f",
    "stdout": "",
    "status": 1,
    "diagnostic": "not found"
  },
  {
    "source": "f(){ local -; local -x -; local -p -; local -p; declare -p -- -; }; f",
    "stdout": "declare -- -\nlocal -\ndeclare -- -\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ local -a -; local -p -; local -p; }; f",
    "stdout": "declare -- -\nlocal -\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; local -p -- -; declare -p -- -; typeset -p -- -; }; f",
    "stdout": "declare -- -\ndeclare -- -\ndeclare -- -\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; local +x; }; f",
    "stdout": "local -\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; local -x; }; f",
    "stdout": "local -\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; local -a; }; f",
    "stdout": "local -\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; set -f; g; }; g(){ local -; set +f; }; f; shopt -po noglob",
    "stdout": "set +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "trap 'shopt -po allexport noglob' EXIT; f(){ local -; set -af; exit 7; }; f",
    "stdout": "set -o allexport\nset -o noglob\n",
    "status": 7,
    "diagnostic": null
  },
  {
    "source": "trap 'shopt -po allexport noglob' EXIT; f(){ local -; set -aef; false; }; f",
    "stdout": "set -o allexport\nset -o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; set -e; return 7; }; f; printf \"survived\\n\"",
    "stdout": "survived\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -e; f(){ local -; set +e; return 7; }; f; printf \"survived\\n\"",
    "stdout": "",
    "status": 7,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; for a in one; do set -a; break; done; }; f; shopt -po allexport",
    "stdout": "set +o allexport\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; g; }; g(){ declare -p -- -; local -p -; }; f",
    "stdout": "declare -- -\n",
    "status": 1,
    "diagnostic": "not found"
  },
  {
    "source": "f(){ local -; declare -p | { IFS= read -r line; printf \"%s\\n\" \"$line\"; }; }; f",
    "stdout": "local -\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; declare -xp | { IFS= read -r line; case $line in *\" -- -\") printf \"BAD\\n\";; esac; }; }; f",
    "stdout": "",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; declare -- -; set -f; }; f; shopt -po noglob",
    "stdout": "set +o noglob\n",
    "status": 1,
    "diagnostic": "not a valid identifier"
  },
  {
    "source": "f(){ local -; local -- -=value; set -f; }; f; shopt -po noglob",
    "stdout": "set +o noglob\n",
    "status": 1,
    "diagnostic": "not a valid identifier"
  },
  {
    "source": "f(){ local -; g(){ local -; set -a; }; g; }; f; shopt -po allexport",
    "stdout": "set +o allexport\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; set -aCfuP -o pipefail; set +B; }; f; shopt -po allexport braceexpand noclobber noglob nounset physical pipefail",
    "stdout": "set +o allexport\nset -o braceexpand\nset +o noclobber\nset +o noglob\nset +o nounset\nset +o physical\nset +o pipefail\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "set -aCfuP -o pipefail; set +B; f(){ local -; set +aCfuP +o pipefail; set -B; }; f; shopt -po allexport braceexpand noclobber noglob nounset physical pipefail",
    "stdout": "set -o allexport\nset +o braceexpand\nset -o noclobber\nset -o noglob\nset -o nounset\nset -o physical\nset -o pipefail\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; (local -p; set -f); }; f; shopt -po noglob",
    "stdout": "local -\nset +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; local -p | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; }; f",
    "stdout": "local -\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; unset -- -; local -p -; set -f; }; f; shopt -po noglob",
    "stdout": "declare -- -\nset +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; unset -f -- -; local -p -; set -f; }; f; shopt -po noglob",
    "stdout": "declare -- -\nset +o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "f(){ local -; unset -v -- bad-name 1bad ''; printf '<%s>\\n' \"$?\"; set -f; }; f; shopt -po noglob",
    "stdout": "<1>\nset +o noglob\n",
    "status": 1,
    "diagnostic": "not a valid identifier"
  }
];

for (const fixture of fixtures) test('function-local option saves survive every checkpoint: ' + fixture.source, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    const commands = new CommandRegistry([{ name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'printf', execute: async context => {
      const format = context.args[0];
      assert.ok(format === '<%s>\\n' || format === '%s\\n' || format === 'survived\\n' || format === 'BAD\\n');
      const output = format === 'survived\\n' ? 'survived\n' : format === 'BAD\\n' ? 'BAD\n'
        : context.args.slice(1).map(value => format === '<%s>\\n' ? '<' + value + '>\n' : value + '\n').join('');
      await context.stdout.write(new TextEncoder().encode(output)); return { exitCode: 0 };
    } }]);
    let execution = new DurableExecution(fixture.source, { fs, commands });
    try {
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
      if (fixture.diagnostic) assert.ok(new TextDecoder().decode(execution.result.stderr).includes(fixture.diagnostic));
      else assert.equal(execution.result.stderr.length, 0);
    } finally { await fs.destroy(); }
  }
});
