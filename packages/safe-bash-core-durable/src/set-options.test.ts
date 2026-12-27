import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash outcomes; no native processes are invoked by these tests.
const fixtures = [
  {
    "source": "set -- a b; set -; record \"$?\" \"$#\" \"$@\"",
    "stdout": "<0><2><a><b>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -- a b; set +; record \"$?\" \"$#\" \"$@\"",
    "stdout": "<0><2><a><b>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -- a b; set - -u tail; record \"$?\" \"$#\" \"$@\"; shopt -po nounset",
    "stdout": "<0><2><-u><tail>\nset +o nounset\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "set -- a b; set + -u tail; record \"$?\" \"$#\" \"$@\"; shopt -po nounset",
    "stdout": "<0><1><tail>\nset -o nounset\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -fu; shopt -po noglob nounset; set +uf -- x; record \"$?\" \"$#\" \"$@\"",
    "stdout": "set -o noglob\nset -o nounset\n<0><1><x>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -o nounset -f; shopt -po nounset noglob",
    "stdout": "set -o nounset\nset -o noglob\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -of nounset; record \"$?\"; shopt -po nounset noglob",
    "stdout": "<0>\nset -o nounset\nset -o noglob\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -fuZ; record \"$?\"; shopt -po noglob nounset",
    "stdout": "<2>\nset +o noglob\nset +o nounset\n",
    "status": 1,
    "diagnostic": "invalid option"
  },
  {
    "source": "set -- old; set -f -o wrong -- new; record \"$?\" \"$@\"; shopt -po noglob",
    "stdout": "<2><old>\nset -o noglob\n",
    "status": 0,
    "diagnostic": "invalid option name"
  },
  {
    "source": "set -o pipefail -o wrong; record \"$?\"; shopt -po pipefail",
    "stdout": "<2>\nset -o pipefail\n",
    "status": 0,
    "diagnostic": "invalid option name"
  },
  {
    "source": "set +o nounset +Z; record \"$?\"; shopt -po nounset",
    "stdout": "<2>\nset +o nounset\n",
    "status": 1,
    "diagnostic": "invalid option"
  },
  {
    "source": "set -o >&-; record \"$?\"",
    "stdout": "<1>\n",
    "status": 0,
    "diagnostic": "write error"
  },
  {
    "source": "set -f -uZ; record \"$?\"; shopt -po noglob nounset",
    "stdout": "<2>\nset +o noglob\nset +o nounset\n",
    "status": 1,
    "diagnostic": "invalid option"
  },
  {
    "source": "set -f -Z; record \"$?\"; shopt -po noglob",
    "stdout": "<2>\nset +o noglob\n",
    "status": 1,
    "diagnostic": "invalid option"
  },
  {
    "source": "set -o pipefail -Z; record \"$?\"; shopt -po pipefail",
    "stdout": "<2>\nset +o pipefail\n",
    "status": 1,
    "diagnostic": "invalid option"
  },
  {
    "source": "set -f -o wrong -Z; record \"$?\"; shopt -po noglob",
    "stdout": "<2>\nset +o noglob\n",
    "status": 1,
    "diagnostic": "invalid option"
  },
  {
    "source": "set -f operand -Z; record \"$?\" \"$@\"; shopt -po noglob",
    "stdout": "<0><operand><-Z>\nset -o noglob\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -of wrong; record \"$?\"; shopt -po noglob",
    "stdout": "<2>\nset +o noglob\n",
    "status": 1,
    "diagnostic": "invalid option name"
  },
  {
    "source": "set -fo wrong; record \"$?\"; shopt -po noglob",
    "stdout": "<2>\nset -o noglob\n",
    "status": 0,
    "diagnostic": "invalid option name"
  },
  {
    "source": "set -- old; set + -- new; record \"$?\" \"$@\"",
    "stdout": "<0><new>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -Z -o wrong; record \"$?\"",
    "stdout": "<2>\n",
    "status": 0,
    "diagnostic": "invalid option"
  },
  {
    "source": "set -o wrong -Z; record \"$?\"",
    "stdout": "<2>\n",
    "status": 0,
    "diagnostic": "invalid option"
  },
  {
    "source": "set -f -o | while read name flag rest; do case $name in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\";; set) case $rest in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\" \"$rest\";; esac;; esac; done",
    "stdout": "<braceexpand><on>\n<errexit><off>\n<noclobber><off>\n<noglob><on>\n<nounset><off>\n<pipefail><off>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -f +o | while read name flag rest; do case $name in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\";; set) case $rest in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\" \"$rest\";; esac;; esac; done",
    "stdout": "<set><-o><braceexpand>\n<set><+o><errexit>\n<set><+o><noclobber>\n<set><-o><noglob>\n<set><+o><nounset>\n<set><+o><pipefail>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -o -f | while read name flag rest; do case $name in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\";; set) case $rest in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\" \"$rest\";; esac;; esac; done",
    "stdout": "<braceexpand><on>\n<errexit><off>\n<noclobber><off>\n<noglob><off>\n<nounset><off>\n<pipefail><off>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -ofoo nounset | while read name flag rest; do case $name in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\";; set) case $rest in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\" \"$rest\";; esac;; esac; done",
    "stdout": "<braceexpand><on>\n<errexit><off>\n<noclobber><off>\n<noglob><on>\n<nounset><on>\n<pipefail><off>\n<braceexpand><on>\n<errexit><off>\n<noclobber><off>\n<noglob><on>\n<nounset><on>\n<pipefail><off>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -- old; set +o -- new | while read name flag rest; do case $name in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\";; set) case $rest in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\" \"$rest\";; esac;; esac; done; record \"$@\"",
    "stdout": "<set><-o><braceexpand>\n<set><+o><errexit>\n<set><+o><noclobber>\n<set><+o><noglob>\n<set><+o><nounset>\n<set><+o><pipefail>\n<old>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -o \"\" | while read name flag rest; do case $name in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\";; set) case $rest in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\" \"$rest\";; esac;; esac; done",
    "stdout": "<braceexpand><on>\n<errexit><off>\n<noclobber><off>\n<noglob><off>\n<nounset><off>\n<pipefail><off>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -o -Z; record \"$?\"",
    "stdout": "<2>\n",
    "status": 0,
    "diagnostic": "invalid option"
  },
  {
    "source": "set -o -f >&-; record \"$?\"; shopt -po noglob",
    "stdout": "<0>\nset -o noglob\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set +o >&-; record \"$?\"",
    "stdout": "<1>\n",
    "status": 0,
    "diagnostic": "write error"
  },
  {
    "source": "set -o wrong -Z; record \"$?\"",
    "stdout": "<2>\n",
    "status": 0,
    "diagnostic": "invalid option"
  },
  {
    "source": "set -- old; set +o \"\" new | while read name flag rest; do case $name in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\";; set) case $rest in braceexpand|errexit|noclobber|noglob|nounset|pipefail) record \"$name\" \"$flag\" \"$rest\";; esac;; esac; done; record \"$@\"",
    "stdout": "<set><-o><braceexpand>\n<set><+o><errexit>\n<set><+o><noclobber>\n<set><+o><noglob>\n<set><+o><nounset>\n<set><+o><pipefail>\n<old>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -o -- a >&-; record \"$?\" \"$@\"",
    "stdout": "<0><a>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -o -- >&-; record \"$?\"",
    "stdout": "<0>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -o + >&-; record \"$?\"",
    "stdout": "<0>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -o - >&-; record \"$?\"",
    "stdout": "<0>\n",
    "status": 0,
    "diagnostic": null
  },
  {
    "source": "set -o -f -o >&-; record \"$?\"",
    "stdout": "<1>\n",
    "status": 0,
    "diagnostic": "write error"
  },
  {
    "source": "set -o wrong -f; record \"$?\"; shopt -po noglob",
    "stdout": "<2>\nset +o noglob\n",
    "status": 1,
    "diagnostic": "invalid option name"
  },
  {
    "source": "set -fo nounset +u >&-; record \"$?\"; shopt -po nounset noglob",
    "stdout": "<0>\nset +o nounset\nset -o noglob\n",
    "status": 1,
    "diagnostic": null
  },
  {
    "source": "set -- old; set -o \"\" new >&-; record \"$?\" \"$@\"",
    "stdout": "<0><><new>\n",
    "status": 0,
    "diagnostic": null
  }
];

for (const fixture of fixtures) test('set keeps native option and positional ordering across every checkpoint: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'record', execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args.map(arg => '<' + arg + '>').join('') + '\n'));
    return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    if (fixture.diagnostic) assert.ok(new TextDecoder().decode(execution.result.stderr).includes(fixture.diagnostic));
    else assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('set pauses before every option and before replacing positional arguments', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'set -fu +f -- first second';
  let execution = new DurableExecution(source, { fs, commands });
  const events: unknown[] = [];
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      const saved = JSON.parse(execution.snapshot());
      if (event.kind === 'before-shell-option') events.push([event.name, event.action, saved.noglob, saved.nounset]);
      if ((event.kind as string) === 'before-positional-assignment') events.push(['positional', saved.positional]);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.deepEqual(events, [['noglob', 'set', false, false], ['nounset', 'set', true, false], ['noglob', 'unset', true, true], ['positional', []]]);
    assert.deepEqual(JSON.parse(execution.snapshot()).positional, ['first', 'second']);
  } finally { await fs.destroy(); }
});
