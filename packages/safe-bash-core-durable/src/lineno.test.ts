import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results. The signal command delivers USR1 through the host.
const cases = [
  {
    "source": "shopt -s expand_aliases\nalias a='printf \"%s\\n\" \"$LINENO\"; printf \"%s\\n\" \"$LINENO\"'\na\nprintf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "3\n3\n4\n",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases\nalias a='printf \"%s\\n\" \"$LINENO\"\nprintf \"%s\\n\" \"$LINENO\"'\na\nprintf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "4\n4\n5\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf \"%s\\n\" \"$LINENO\"; }; g(){ f <<EOF\nx\nEOF\n};\ng",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf \"%s\\n\" \"$LINENO\"; }; g(){ f \\\narg; };\ng",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf \"%s\\n\" \"${BASH_LINENO[@]}\"; }; g(){ f <<EOF\nx\nEOF\n};\ng",
    "status": 0,
    "stdout": "1\n5\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$LINENO\" \\\n\"$LINENO\"",
    "status": 0,
    "stdout": "1\n1\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$(\nprintf \"%s\" \"$LINENO\"\n)\" \"$LINENO\"",
    "status": 0,
    "stdout": "1\n1\n",
    "stderr": ""
  },
  {
    "source": "\n\neval 'printf \"%s\\n\" \"$LINENO\"\nprintf \"%s\\n\" \"$LINENO\"'",
    "status": 0,
    "stdout": "4\n5\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$LINENO\"; eval 'printf \"%s\\n\" \"$LINENO\"'; printf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "1\n1\n1\n",
    "stderr": ""
  },
  {
    "source": "f(){ eval 'g(){ printf \"%s\\n\" \"$LINENO\"; };'; };\n\nf\ng",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){\n eval 'g(){\n printf \"%s\\n\" \"$LINENO\";\n };';\n};\nf\ng",
    "status": 0,
    "stdout": "5\n",
    "stderr": ""
  },
  {
    "source": "\n\ntrap 'printf \"%s\\n\" \"$LINENO\"' EXIT\n\nprintf end",
    "status": 0,
    "stdout": "end1\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$LINENO\"\nprintf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "1\n2\n",
    "stderr": ""
  },
  {
    "source": "\n\n\nprintf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "4\n",
    "stderr": ""
  },
  {
    "source": "f(){\n printf \"%s\\n\" \"$LINENO\";\n};\nf\nprintf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "2\n5\n",
    "stderr": ""
  },
  {
    "source": "for a in x y; do\n printf \"%s\\n\" \"$LINENO\";\ndone\nprintf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "2\n2\n4\n",
    "stderr": ""
  },
  {
    "source": "i=0\nwhile ((i++<2)); do\n printf \"%s\\n\" \"$LINENO\";\ndone",
    "status": 0,
    "stdout": "3\n3\n",
    "stderr": ""
  },
  {
    "source": "if :; then\n printf \"%s\\n\" \"$LINENO\";\nfi",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \\\n\"$LINENO\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "\n\nx=$LINENO\nprintf \"%s:%s\\n\" \"$x\" \"$LINENO\"",
    "status": 0,
    "stdout": "3:4\n",
    "stderr": ""
  },
  {
    "source": "\n\nprintf \"%s\\n\" \"$((LINENO))\"",
    "status": 0,
    "stdout": "3\n",
    "stderr": ""
  },
  {
    "source": "\n\n((x=LINENO)); printf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "3\n",
    "stderr": ""
  },
  {
    "source": "\n\nlet x=LINENO; printf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "3\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$(\nprintf \"%s\\n\" \"$LINENO\"\nprintf \"%s\\n\" \"$LINENO\"\n)\"",
    "status": 0,
    "stdout": "1\n2\n",
    "stderr": ""
  },
  {
    "source": "\n\nprintf \"%s\\n\" \"$(\nprintf \"%s\\n\" \"$LINENO\"\nprintf \"%s\\n\" \"$LINENO\"\n)\"",
    "status": 0,
    "stdout": "3\n4\n",
    "stderr": ""
  },
  {
    "source": "x=$(\nprintf \"%s\\n\" \"$LINENO\"\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "4\n5\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" `\nprintf \"%s\\n\" \"$LINENO\"\n`",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "\n\n(printf \"%s\\n\" \"$LINENO\"\nprintf \"%s\\n\" \"$LINENO\")",
    "status": 0,
    "stdout": "3\n4\n",
    "stderr": ""
  },
  {
    "source": "printf a |\n{ read -r x; printf \"%s\\n\" \"$LINENO\"; }",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "\n\ntrap 'printf \"%s\\n\" \"$LINENO\"' EXIT\n\n:",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){\n local LINENO=abc\n printf \"%s\\n\" \"$LINENO\"\n}\nf\nprintf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "abc\n6\n",
    "stderr": ""
  },
  {
    "source": "f(){\n local LINENO=abc\n declare -g LINENO=xyz\n printf \"%s\\n\" \"$LINENO\"\n}\nf\nprintf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "abc\n7\n",
    "stderr": ""
  },
  {
    "source": "\n\nreadonly LINENO\nprintf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "4\n",
    "stderr": ""
  },
  {
    "source": "\n\ndeclare -i LINENO\n((LINENO++))\nprintf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "5\n",
    "stderr": ""
  },
  {
    "source": "\n\nLINENO+=(x y)\ndeclare -p LINENO",
    "status": 0,
    "stdout": "declare -a LINENO=([0]=\"3\" [1]=\"x\" [2]=\"y\")\n",
    "stderr": ""
  },
  {
    "source": "\n\nf(){ declare -p LINENO; }\nLINENO=x f\nprintf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "declare -x LINENO=\"x\"\n5\n",
    "stderr": ""
  },
  {
    "source": "export x=$(\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s\\n\" \"${x-unset}\"",
    "status": 0,
    "stdout": "3\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare x=$(\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s\\n\" \"${x-unset}\"; }; f",
    "status": 0,
    "stdout": "3\n",
    "stderr": ""
  },
  {
    "source": "f(){ typeset x=$(\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s\\n\" \"${x-unset}\"; }; f",
    "status": 0,
    "stdout": "3\n",
    "stderr": ""
  },
  {
    "source": "readonly x=$(\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s\\n\" \"${x-unset}\"",
    "status": 0,
    "stdout": "3\n",
    "stderr": ""
  },
  {
    "source": "command export x=$(\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s\\n\" \"${x-unset}\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "builtin export x=$(\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s\\n\" \"${x-unset}\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" x=$(\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s\\n\" \"${x-unset}\"",
    "status": 0,
    "stdout": "x=1\nunset\n",
    "stderr": ""
  },
  {
    "source": "f(){ :; }; f x=$(\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s\\n\" \"${x-unset}\"",
    "status": 0,
    "stdout": "unset\n",
    "stderr": ""
  },
  {
    "source": "cmd=export; $cmd x=$(\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s\\n\" \"${x-unset}\"",
    "status": 0,
    "stdout": "3\n",
    "stderr": ""
  },
  {
    "source": "x=$(\nprintf \"%s\\n\" \"$LINENO\"\n) y=$(\nprintf \"%s\\n\" \"$LINENO\"\n)\nprintf \"%s/%s\\n\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "3/3\n",
    "stderr": ""
  },
  {
    "source": "a=( $(\nprintf \"%s\\n\" \"$LINENO\"\n) )\nprintf \"%s\\n\" \"${a[@]}\"",
    "status": 0,
    "stdout": "3\n",
    "stderr": ""
  },
  {
    "source": "x=`\nprintf \"%s\\n\" \"$LINENO\"\n`\nprintf \"%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "4\n",
    "stderr": ""
  },
  {
    "source": "pri\\\nntf \"%s\\n\" \"$LINENO\"",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "x=$LINENO \\\ny=$LINENO\nprintf \"%s/%s\\n\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "1/1\n",
    "stderr": ""
  },
  {
    "source": "f(){\nlocal LINENO=old\ndeclare -g -a LINENO\ndeclare -p LINENO\n}\nf\ndeclare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO=\"old\"\ndeclare -a LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){\nlocal LINENO=old\ndeclare -g -A LINENO\ndeclare -p LINENO\n}\nf\ndeclare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO=\"old\"\ndeclare -A LINENO=([0]=\"3\" )\n",
    "stderr": ""
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`LINENO source line ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let execution: DurableExecution;
  const commands = new CommandRegistry([createPrintfCommand(), {
    name: 'signal', execute: () => { execution.deliverSignal('USR1'); return { exitCode: 0 }; },
  }]);
  execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

test('LINENO snapshot validation covers active and saved local bindings', async () => {
  const source = 'f(){ local LINENO=local; :; }; f', fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let checkpoint: string | undefined;
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const state = JSON.parse(execution.snapshot());
      if (state.frames.some((frame: { locals?: { LINENO?: { value?: { kind?: string } } } }) => frame.locals?.LINENO?.value?.kind === 'line')) {
        checkpoint = execution.snapshot(); break;
      }
    }
    assert.ok(checkpoint);
    for (const mutation of ['decimal', 'negative', 'overflow', 'extra', 'name', 'version']) {
      const state = JSON.parse(checkpoint), saved = state.frames.find((frame: { locals?: { LINENO?: unknown } }) => frame.locals?.LINENO).locals.LINENO;
      if (mutation === 'decimal') saved.value.value = '1.5';
      if (mutation === 'negative') saved.value.value = '-1';
      if (mutation === 'overflow') saved.value.value = '9007199254740992';
      if (mutation === 'extra') saved.value.extra = true;
      if (mutation === 'name') state.variables.ordinary = saved.value;
      if (mutation === 'version') state.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    await DurableExecution.restore(source, checkpoint, { fs, commands }).run();
  } finally { await fs.destroy(); }
});

test('a selected LINENO expansion survives a signal that replaces the dynamic binding', async () => {
  const source = 'trap \'unset LINENO; LINENO=replaced\' USR1\n\nprintf "%s\\n" "${LINENO:-missing}"\nprintf "%s\\n" "$LINENO"';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), sent = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'parameter-leave' && event.name === 'LINENO' && !sent) { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(sent); assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '3\nreplaced\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
