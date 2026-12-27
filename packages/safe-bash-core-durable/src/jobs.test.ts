import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Native Bash formatting with public logical job IDs replacing host PIDs.
const fixtures = [
  { source: 'jobs', output: '', diagnostic: '', status: 0 },
  { source: 'jobs -x', output: '', diagnostic: '', status: 0 },
  { source: 'gate & jobs -x printf %1; release; wait', output: "3\n", diagnostic: '', status: 0 },
  { source: 'gate & jobs -xp printf %1; release; wait', output: "3\n", diagnostic: '', status: 0 },
  { source: 'gate & jobs -rx printf %1; release; wait', output: "3\n", diagnostic: '', status: 0 },
  { source: 'jobs -px printf %1', output: '', diagnostic: "jobs: no other options allowed with `-x'\n", status: 1 },
  { source: 'gate & jobs -x printf %missing literal; release; wait', output: '%missing:literal\n', diagnostic: '', status: 0 },
  { source: 'gate & gate & jobs -x printf %gate; release; wait', output: '%gate\n', diagnostic: 'jobs: gate: ambiguous job spec\n', status: 0 },
  { source: 'f() { printf "$1"; return 9; }; gate & jobs -x f %1; printf "$?"; release; wait', output: "3\n9\n", diagnostic: '', status: 0 },

  { source: 'jobs -z', output: '', diagnostic: 'jobs: -z: invalid option\nusage: jobs [-lnprs] [jobspec ...] or jobs -x command [args]\n', status: 2 },
  { source: 'jobs %1', output: '', diagnostic: 'jobs: %1: no such job\n', status: 1 },
  { source: 'gate & jobs ""; release; wait', output: '', diagnostic: 'jobs: : no such job\n', status: 0 },
  { source: 'gate & jobs; release; wait', output: '[1]+  Running                 gate &\n', diagnostic: '', status: 0 },
  { source: '! gate & jobs; release; wait', output: '[1]+  Running                 gate &\n', diagnostic: '', status: 0 },
  { source: '! gate | gate & jobs; release; wait', output: '[1]+  Running                 gate | gate &\n', diagnostic: '', status: 0 },
  { source: '! gate && gate & jobs; release; wait', output: '[1]+  Running                 ! gate && gate &\n', diagnostic: '', status: 0 },
  { source: 'gate && ! gate & jobs; release; wait', output: '[1]+  Running                 gate && ! gate &\n', diagnostic: '', status: 0 },
  { source: '{ ! gate; } & jobs; release; wait', output: '[1]+  Running                 { ! gate; } &\n', diagnostic: '', status: 0 },
  { source: '! gate & jobs %gate; release; wait', output: '[1]+  Running                 gate &\n', diagnostic: '', status: 0 },
  { source: '! gate & jobs %!gate; release; wait', output: '', diagnostic: 'jobs: %!gate: no such job\n', status: 0 },
  { source: 'gate & jobs -l; release; wait', output: "[1]+ 3 Running                 gate &\n", diagnostic: '', status: 0 },
  { source: 'gate & jobs -p; release; wait', output: "3\n", diagnostic: '', status: 0 },
  { source: 'gate & jobs -n; jobs -n; release; wait', output: '[1]+  Running                 gate &\n', diagnostic: '', status: 0 },
  { source: 'gate & jobs -np; jobs -n; release; wait', output: "3\n[1]+  Running                 gate &\n", diagnostic: '', status: 0 },
  { source: 'gate & jobs -pn; jobs -n; release; wait', output: '[1]+  Running                 gate &\n', diagnostic: '', status: 0 },
  { source: 'gate & jobs -s; jobs -r; release; wait', output: '[1]+  Running                 gate &\n', diagnostic: '', status: 0 },
  { source: 'gate & jobs -s %1; release; wait', output: '[1]+  Running                 gate &\n', diagnostic: '', status: 0 },
  { source: 'gate & jobs 1; jobs gate; jobs %gate; release; wait', output: '[1]+  Running                 gate &\n'.repeat(3), diagnostic: '', status: 0 },
  { source: 'gate & gate & jobs -l %1 %2; release; wait', output: "[1]- 3 Running                 gate &\n[2]+ 4 Running                 gate &\n", diagnostic: '', status: 0 },
  { source: 'gate & gate & jobs %gate; release; wait', output: '', diagnostic: 'jobs: gate: ambiguous job spec\njobs: %gate: no such job\n', status: 0 },
  { source: 'gate & jobs -n >&-; jobs -n; release; wait', output: '', diagnostic: '', status: 0 },
  { source: 'finish & settle; jobs; jobs; wait "$!"', output: '[1]+  Exit 7                  finish\n', diagnostic: '', status: 7 },
  { source: 'finish & settle; jobs -p; jobs -p; wait "$!"', output: "3\n3\n", diagnostic: '', status: 7 },
  { source: 'finish & wait "$!"; jobs; wait "$!"', output: '', diagnostic: '', status: 7 },
];
for (const fixture of fixtures) test('jobs listings retain progress: ' + fixture.source, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    const released = Promise.withResolvers<void>(), settled = Promise.withResolvers<void>();
    const commands = new CommandRegistry([
      { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 }; } },
      { name: 'gate', execute: async () => { await released.promise; return { exitCode: 0 }; } },
      { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
      { name: 'finish', execute: () => ({ exitCode: 7 }) },
      { name: 'settle', execute: async () => { await settled.promise; return { exitCode: 0 }; } },
    ]);
    let execution = new DurableExecution(fixture.source, { commands, fs });
    try {
      for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (event.kind === 'background-leave') settled.resolve();
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output);
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.diagnostic);
    } finally { released.resolve(); settled.resolve(); await fs.destroy(); }
  }
});
