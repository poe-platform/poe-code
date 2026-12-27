import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; native Bash is not invoked by this suite.
const cases = [
  {
    "source": "declare -n c=b; declare -n b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(declare -p b >&2; printf -- 0)]\"\n",
    "stderr": "warning: b: circular name reference\ndeclare -n b=\"c\"\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b; declare -n b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- -1)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[\\$(declare -p b >&2; printf -- -1)]\"\n",
    "stderr": "warning: b: circular name reference\ndeclare -n b=\"c\"\nb[$(declare -p b >&2; printf -- -1)]: bad array subscript\n"
  },
  {
    "source": "declare -n c=b; declare -n b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- @)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "warning: b: circular name reference\ndeclare -n b=\"c\"\n@: syntax error: operand expected (error token is \"@\")\n"
  },
  {
    "source": "declare -n c=b; declare -nr b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(declare -p b >&2; printf -- 0)]\"\n",
    "stderr": "warning: b: circular name reference\ndeclare -nr b=\"c\"\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b; declare -nr b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- -1)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -nr b=\"c\"\ndeclare -n ref=\"b[\\$(declare -p b >&2; printf -- -1)]\"\n",
    "stderr": "warning: b: circular name reference\ndeclare -nr b=\"c\"\nb[$(declare -p b >&2; printf -- -1)]: bad array subscript\n"
  },
  {
    "source": "declare -n c=b; declare -nr b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- @)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "warning: b: circular name reference\ndeclare -nr b=\"c\"\n@: syntax error: operand expected (error token is \"@\")\n"
  },
  {
    "source": "declare -n c=b; declare -nx b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(declare -p b >&2; printf -- 0)]\"\n",
    "stderr": "warning: b: circular name reference\ndeclare -nx b=\"c\"\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b; declare -nx b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- -1)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -nx b=\"c\"\ndeclare -n ref=\"b[\\$(declare -p b >&2; printf -- -1)]\"\n",
    "stderr": "warning: b: circular name reference\ndeclare -nx b=\"c\"\nb[$(declare -p b >&2; printf -- -1)]: bad array subscript\n"
  },
  {
    "source": "declare -n c=b; declare -nx b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- @)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "warning: b: circular name reference\ndeclare -nx b=\"c\"\n@: syntax error: operand expected (error token is \"@\")\n"
  },
  {
    "source": "declare -n c=b; declare -nl b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(declare -p b >&2; printf -- 0)]\"\n",
    "stderr": "warning: b: circular name reference\ndeclare -nl b=\"c\"\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b; declare -nl b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- -1)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -nl b=\"c\"\ndeclare -n ref=\"b[\\$(declare -p b >&2; printf -- -1)]\"\n",
    "stderr": "warning: b: circular name reference\ndeclare -nl b=\"c\"\nb[$(declare -p b >&2; printf -- -1)]: bad array subscript\n"
  },
  {
    "source": "declare -n c=b; declare -nl b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- @)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "warning: b: circular name reference\ndeclare -nl b=\"c\"\n@: syntax error: operand expected (error token is \"@\")\n"
  },
  {
    "source": "declare -n c=b; declare -ni b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(declare -p b >&2; printf -- 0)]\"\n",
    "stderr": "declare: b: not found\n"
  },
  {
    "source": "declare -n c=b; declare -ni b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- -1)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 1,
    "stdout": "status=0\ndeclare -n ref=\"b[\\$(declare -p b >&2; printf -- -1)]\"\n",
    "stderr": "declare: b: not found\nb[$(declare -p b >&2; printf -- -1)]: bad array subscript\ndeclare: b: not found\n"
  },
  {
    "source": "declare -n c=b; declare -ni b=c; f(){ local -n ref='b[$(declare -p b >&2; printf -- @)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "declare: b: not found\n@: syntax error: operand expected (error token is \"@\")\n"
  },
  {
    "source": "declare -n c=b b=c; d=(5 6); trap 'unset -n b; b=(9 8)' USR1; f(){ local -n ref='b[$(kill -USR1 $$; printf 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b d; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"9\" [1]=\"8\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b b=c; d=(5 6); trap 'unset -n b; declare -n b=d' USR1; f(){ local -n ref='b[$(kill -USR1 $$; printf 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b d; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"d\"\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b b=c; d=(5 6); trap 'unset -n b; declare -ar b=(9 8)' USR1; f(){ local -n ref='b[$(kill -USR1 $$; printf 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b d; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -ar b=([0]=\"9\" [1]=\"8\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b b=c; d=(5 6); trap 'declare +n b' USR1; f(){ local -n ref='b[$(kill -USR1 $$; printf 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b d; }; f; declare -p b",
    "status": 0,
    "stdout": "status=0\ndeclare -- b\ndeclare -a d=([0]=\"5\" [1]=\"6\")\ndeclare -a b=([0]=\"7\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b b=c; d=(5 6); trap 'declare -n b=d' USR1; f(){ local -n ref='b[$(kill -USR1 $$; printf 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b d; }; f; declare -p b",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"d\"\ndeclare -a d=([0]=\"5\" [1]=\"6\")\ndeclare -a b=([0]=\"7\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b b=c; d=(5 6); trap 'unset -n b; declare -n b=c' USR1; f(){ local -n ref='b[$(kill -USR1 $$; printf 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b d; }; f; declare -p b",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -a d=([0]=\"5\" [1]=\"6\")\ndeclare -a b=([0]=\"7\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b b=c; d=(5 6); trap 'unset -n b; declare -n b=c; :' USR1; f(){ local -n ref='b[$(kill -USR1 $$; printf 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b d; }; f; declare -p b",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -a d=([0]=\"5\" [1]=\"6\")\ndeclare -a b=([0]=\"7\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b b=c; d=(5 6); trap 'local b=changed' USR1; f(){ local -n ref='b[$(kill -USR1 $$; printf 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b d; }; f; declare -p b",
    "status": 0,
    "stdout": "status=0\ndeclare -- b=\"changed\"\ndeclare -a d=([0]=\"5\" [1]=\"6\")\ndeclare -a b=([0]=\"7\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b b=c; f(){ local -n ref='b[0]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b b=c; f(){ local -n ref='b[0]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nwarning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=d d=c b=c; f(){ local -n ref='b[0]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n c=d d=c b=c; f(){ local -n ref='b[0]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n b; f(){ local -n ref='b[0]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -n b\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "((: `': not a valid identifier\n"
  },
  {
    "source": "declare -n b; f(){ local -n ref='b[0]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -n b\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "((: `': not a valid identifier\n"
  },
  {
    "source": "declare -nr c=b b=c; f(){ local -n ref='b[0]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -nr c=b b=c; f(){ local -n ref='b[0]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nwarning: b: circular name reference\nwarning: b: circular name reference\n"
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`global circular root: ${fixture.source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' } });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

for (const cancel of [null, 'TERM', 'KILL'] as const) test(`global root conversion retains its selected scope and subscript: ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'index', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('0')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `declare -n b=c c=b; f(){ local -n ref='b[$(index)]'; ((ref=7)); }; f; record "${'${b[@]}'}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      if ((await execution.step()).kind === 'substitution-enter') { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 0);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    const index = saved.frames.findIndex((frame: { initializeRoot?: true }) => frame.initializeRoot === true);
    assert.ok(index >= 0); assert.equal(saved.frames[index].name, 'b');
    for (const initializeRoot of [false, null, 7, 'b']) {
      const invalid = JSON.parse(snapshot); invalid.frames[index].initializeRoot = initializeRoot;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const invalid = JSON.parse(snapshot); invalid.frames[0].initializeRoot = true;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (cancel) execution.deliverSignal(cancel, '0');
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, cancel ? 0 : 1);
    assert.equal(execution.result.exitCode, cancel === 'KILL' ? 137 : cancel === 'TERM' ? 143 : 0);
    assert.deepEqual(rows, cancel ? [] : [['7']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'warning: b: circular name reference\n'.repeat(cancel ? 1 : 2));
  } finally { await fs.destroy(); }
});
