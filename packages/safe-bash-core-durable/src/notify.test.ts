import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded noninteractive Bash stdin results with hashall disabled. Flag fixtures
// remove the invocation-only s flag; diagnostics omit Bash's source-line prefix.
const cases = [
  {
    "source": "shopt -po notify; printf \"status=%s\\n\" \"$?\"",
    "stdout": "set +o notify\nstatus=1\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -b; printf \"%s\\n\" \"${-//s/}\"; shopt -po notify; set +b; printf \"%s\\n\" \"${-//s/}\"",
    "stdout": "bB\nset -o notify\nB\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -o notify; shopt -qo notify; printf \"%s\\n\" \"$?\"; set +o notify; shopt -qo notify; printf \"%s\\n\" \"$?\"",
    "stdout": "0\n1\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -so notify; printf \"%s\\n\" \"${-//s/}\"; shopt -uo notify; printf \"%s\\n\" \"${-//s/}\"",
    "stdout": "bB\nB\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -b; (shopt -po notify; set +b; shopt -po notify); shopt -po notify",
    "stdout": "set -o notify\nset +o notify\nset -o notify\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -b; value=$(shopt -po notify; set +b; shopt -po notify); printf \"%s\\n\" \"$value\"; shopt -po notify",
    "stdout": "set -o notify\nset +o notify\nset -o notify\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -b; f(){ local -; set +b; shopt -po notify; }; f; shopt -po notify",
    "stdout": "set +o notify\nset -o notify\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ local -; set -b; shopt -po notify; }; f; shopt -po notify",
    "stdout": "set -o notify\nset +o notify\n",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -b; shopt -po notify | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; shopt -po notify",
    "stdout": "set -o notify\nset -o notify\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -b; shopt -po notify & wait; shopt -po notify",
    "stdout": "set -o notify\nset -o notify\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -bm; (exit 7) & wait \"$!\"; printf \"status=%s\\n\" \"$?\"; jobs %1",
    "stdout": "status=7\n[1]+  Exit 7                  ( exit 7 )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -b; (exit 7) & wait \"$!\"; printf \"status=%s\\n\" \"$?\"; jobs %1",
    "stdout": "status=7\n[1]+  Exit 7                  ( exit 7 )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -bm; (exit 7) & wait \"$!\"\njobs %1",
    "stdout": "",
    "stderr": "jobs: %1: no such job\n",
    "status": 1
  },
  {
    "source": "set -b; : & wait\nprintf done",
    "stdout": "done",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -abefmuBCP; printf \"%s\\n\" \"${-//s/}\"; set +abefmuBCP; printf \"%s\\n\" \"${-//s/}\"",
    "stdout": "abefmuBCP\n\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -b; eval \"set +b\"; shopt -po notify",
    "stdout": "set +o notify\n",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -b; trap \"shopt -po notify\" EXIT; :",
    "stdout": "set -o notify\n",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`notify option ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

test('notify changes at its own boundary without replaying an earlier option after a signal', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "trap 'set +b' USR1; set -bu; shopt -po notify nounset";
  let execution = new DurableExecution(source, { fs, commands }), sent = false;
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'before-shell-option' && event.name === 'nounset') { sent = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(sent);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'set +o notify\nset -o nounset\n');
  } finally { await fs.destroy(); }
});

test('notify snapshot validation covers current, saved, task and local option environments', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    for (const body of [':', '(:)', 'value=$(:)', ': | :', 'f(){ local -; :; }; f']) {
      const source = 'set -b; ' + body;
      const execution = new DurableExecution(source, { fs, commands }); let snapshot = '';
      for (let count = 0; count < 100; count++) {
        const event = await execution.step(), state = JSON.parse(execution.snapshot());
        if (body.startsWith('f()') ? state.frames.some((frame: { localOptions?: unknown }) => frame.localOptions)
          : body.includes('|') ? Object.keys(state.tasks).length > 0 : body === '(:)' ? event.kind === 'subshell-enter'
          : body.includes('$(') ? event.kind === 'substitution-enter' : event.kind === 'after-command') { snapshot = execution.snapshot(); break; }
      }
      assert.ok(snapshot);
      for (const value of ['true', 1, null, undefined]) {
        const state = JSON.parse(snapshot); state.notify = value;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
      }
      const state = JSON.parse(snapshot), frame = state.frames.find((frame: { saved?: unknown; localOptions?: unknown }) => frame.saved || frame.localOptions);
      if (body.includes('|')) (Object.values(state.tasks)[0] as { notify: unknown }).notify = 'true';
      else if (frame?.localOptions) delete frame.localOptions.notify;
      else if (frame?.saved) frame.saved.notify = null;
      else state.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
      assert.equal((await DurableExecution.restore(source, snapshot, { fs, commands }).run()).exitCode, 0);
    }
  } finally { await fs.destroy(); }
});
