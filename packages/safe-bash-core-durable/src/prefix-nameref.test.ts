import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results for command environments and the following shell state.
const cases = [
  {
    "source": "declare -rn ref=target; ref=override env; record \"$?\" \"${ref-unset}\" \"${target-unset}\"",
    "status": 0,
    "stdout": [
      "target=override",
      "<0><unset><unset>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=target; readonly target=locked; ref=override env; record \"$?\" \"$ref\" \"$target\"",
    "status": 0,
    "stdout": [
      "<0><locked><locked>"
    ],
    "errors": 1
  },
  {
    "source": "declare -n ref=link link=target; readonly target=locked; ref=override env; record \"$?\" \"$ref\" \"$target\"",
    "status": 0,
    "stdout": [
      "<0><locked><locked>"
    ],
    "errors": 1
  },
  {
    "source": "declare -n ref=target; ref=override env; record \"$?\" \"${ref-unset}\" \"${target-unset}\"",
    "status": 0,
    "stdout": [
      "target=override",
      "<0><unset><unset>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref; ref=override env; record \"$?\" \"${ref-unset}\"",
    "status": 0,
    "stdout": [
      "ref=override",
      "<0><unset>"
    ],
    "errors": 0
  },
  {
    "source": "declare -rn ref; ref=override env; record \"$?\" \"${ref-unset}\"",
    "status": 0,
    "stdout": [
      "<0><unset>"
    ],
    "errors": 1
  },
  {
    "source": "declare -n ref=link link=ref; ref=override env; record \"$?\" \"${ref-unset}\"",
    "status": 0,
    "stdout": [
      "ref=override",
      "<0><unset>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=\"target[1]\"; readonly -a target=(a b); ref=override env; record \"$?\" \"$ref\" \"${target[@]}\"",
    "status": 0,
    "stdout": [
      "ref=override",
      "<0><b><a><b>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=\"target[1]\"; target=(a b); ref=override env; record \"$?\" \"$ref\" \"${target[@]}\"",
    "status": 0,
    "stdout": [
      "ref=override",
      "<0><b><a><b>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=target; readonly target=locked; ref=$(record expansion >&2) env; record \"$?\"",
    "status": 0,
    "stdout": [
      "<0>"
    ],
    "errors": 1
  },
  {
    "source": "declare -rn ref=target; ref=override :; record \"$?\" \"${ref-unset}\" \"${target-unset}\"",
    "status": 0,
    "stdout": [
      "<0><unset><unset>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=target; readonly target=locked; ref=override :; record \"$?\" \"$ref\" \"$target\"",
    "status": 0,
    "stdout": [
      "<0><locked><locked>"
    ],
    "errors": 1
  },
  {
    "source": "declare -n ref=target; readonly target=locked; target=bad ref=other env; record \"$?\"",
    "status": 0,
    "stdout": [
      "<0>"
    ],
    "errors": 2
  },
  {
    "source": "declare -n ref=target; target=old; ref+=more env; record \"$?\" \"$ref\" \"$target\"",
    "status": 0,
    "stdout": [
      "target=oldmore",
      "<0><old><old>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=target; target=other ref=changed env; record \"$?\" \"${target-unset}\"",
    "status": 0,
    "stdout": [
      "target=changed",
      "<0><unset>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=link link=target; link=other ref=changed env; record \"$?\" \"${target-unset}\"",
    "status": 0,
    "stdout": [
      "target=changed",
      "<0><unset>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=target; ref+=more env; record \"$?\" \"${target-unset}\"",
    "status": 0,
    "stdout": [
      "target=more",
      "<0><unset>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=target; target=other ref+=more env; record \"$?\" \"${target-unset}\"",
    "status": 0,
    "stdout": [
      "target=othermore",
      "<0><unset>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=target; target=old; f() { record \"$ref\" \"$target\"; }; ref=changed f; record \"$ref\" \"$target\"",
    "status": 0,
    "stdout": [
      "<changed><changed>",
      "<old><old>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=target; target=old; ref=changed eval 'record \"$ref\" \"$target\"'; record \"$ref\" \"$target\"",
    "status": 0,
    "stdout": [
      "<changed><changed>",
      "<old><old>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=target; target=old; ref=changed command env; record \"$ref\" \"$target\"",
    "status": 0,
    "stdout": [
      "target=changed",
      "<old><old>"
    ],
    "errors": 0
  },
  {
    "source": "declare -n ref=target; readonly target=locked; ref=changed command env; record \"$ref\" \"$target\"",
    "status": 0,
    "stdout": [
      "<locked><locked>"
    ],
    "errors": 1
  },
  {
    "source": "target=outer; f() { local -n target=target ref=target; ref+=more env; }; f; record \"$target\"",
    "status": 0,
    "stdout": [
      "target=outermore",
      "<outer>"
    ],
    "errors": 0
  },
  {
    "source": "target=outer; f() { local -n target=target ref=target; ref=changed env; }; f; record \"$target\"",
    "status": 0,
    "stdout": [
      "target=changed",
      "<outer>"
    ],
    "errors": 0
  },
  {
    "source": "target=1; declare -n ref=target; ref=2 export ref; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -- target=\"1\""
    ],
    "errors": 0
  },
  {
    "source": "target=1; declare -n ref=target; ref=2 readonly ref; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -- target=\"1\""
    ],
    "errors": 0
  },
  {
    "source": "target=1; declare -n ref=target; ref=2 export ref=next target; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -x target=\"next\""
    ],
    "errors": 0
  },
  {
    "source": "target=1; declare -n ref=target; ref=2 readonly ref=next target; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -rx target=\"next\""
    ],
    "errors": 0
  },
  {
    "source": "target=1; declare -n ref=target; ref=2 export ref+=next target; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -x target=\"2next\""
    ],
    "errors": 0
  },
  {
    "source": "target=1; declare -n ref=target; ref=2 readonly ref+=next target; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -rx target=\"2next\""
    ],
    "errors": 0
  },
  {
    "source": "target=1; declare -n ref=target; ref=2 declare -x ref; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -x target=\"2\""
    ],
    "errors": 0
  },
  {
    "source": "target=1; declare -n ref=target; ref=2 declare ref=next; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -- target=\"1\""
    ],
    "errors": 0
  },
  {
    "source": "target=1; declare -n ref=target; ref=2 declare -i ref; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -- target=\"1\""
    ],
    "errors": 0
  },
  {
    "source": "target=1; declare -n ref=target; ref=2 declare -ir ref; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -irx target=\"2\""
    ],
    "errors": 0
  },
  {
    "source": "target=1; declare -n ref=target; ref=2 declare -u ref; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -- target=\"1\""
    ],
    "errors": 0
  },
  {
    "source": "target=1; declare -n ref=target; ref=2 export -n ref; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -- target=\"1\""
    ],
    "errors": 0
  },
  {
    "source": "target=Old; declare -n ref=target; ref=MiXeD declare -ux ref; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -xu target=\"MIXED\""
    ],
    "errors": 0
  },
  {
    "source": "target=Old; declare -n ref=target; ref=MiXeD declare -lx ref; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -xl target=\"mixed\""
    ],
    "errors": 0
  },
  {
    "source": "target=Old; declare -n ref=target; ref=MiXeD declare -ur ref; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -rxu target=\"MIXED\""
    ],
    "errors": 0
  },
  {
    "source": "target=Old; target=MiXeD declare -ux target; declare -p target",
    "status": 0,
    "stdout": [
      "declare -xu target=\"MIXED\""
    ],
    "errors": 0
  },
  {
    "source": "target=1; target=2 declare -ir target; declare -p target",
    "status": 0,
    "stdout": [
      "declare -irx target=\"2\""
    ],
    "errors": 0
  },
  {
    "source": "declare -i target=2; declare -n ref=target; ref=3 declare -x +i ref+=4; declare -p target ref",
    "status": 0,
    "stdout": [
      "declare -ix target=\"34\"",
      "declare -n ref=\"target\""
    ],
    "errors": 0
  },
  {
    "source": "declare -u target=OLD; target=low declare -x +u target+=Mix; declare -p target",
    "status": 0,
    "stdout": [
      "declare -xu target=\"LOWMIX\""
    ],
    "errors": 0
  },
  {
    "source": "declare -u target=OLD; target=low declare -lx target; declare -p target; target=MiX; declare -p target",
    "status": 0,
    "stdout": [
      "declare -xlu target=\"LOW\"",
      "declare -xlu target=\"MIX\""
    ],
    "errors": 0
  },
  {
    "source": "declare -c target=Old; target=low declare -lx target; declare -p target; target=MiX; declare -p target",
    "status": 0,
    "stdout": [
      "declare -xcl target=\"Low\"",
      "declare -xcl target=\"Mix\""
    ],
    "errors": 0
  },
  {
    "source": "declare -u target=Old; target=low declare -cx target; declare -p target; target=MiX; declare -p target",
    "status": 0,
    "stdout": [
      "declare -xcu target=\"Low\"",
      "declare -xcu target=\"Mix\""
    ],
    "errors": 0
  },
  {
    "source": "declare -u target=Old; target=low declare -lx target; declare +u target; declare -p target; target=MiX; declare -p target",
    "status": 0,
    "stdout": [
      "declare -xl target=\"LOW\"",
      "declare -xl target=\"mix\""
    ],
    "errors": 0
  },
  {
    "source": "declare -u target=Old; declare -n ref=target; ref=low declare -lx ref; declare -p ref target",
    "status": 0,
    "stdout": [
      "declare -n ref=\"target\"",
      "declare -xlu target=\"LOW\""
    ],
    "errors": 0
  },
  {
    "source": "declare -u target=Old; target=low declare -lx target; f() { local target=MiX; declare -p target; }; f; declare -p target",
    "status": 0,
    "stdout": [
      "declare -x target=\"MiX\"",
      "declare -xlu target=\"LOW\""
    ],
    "errors": 0
  },
  {
    "source": "declare -u target=Old; target=low declare -lx target; f() { local target=local; declare -g +u target; }; f; declare -p target; target=MiX; declare -p target",
    "status": 0,
    "stdout": [
      "declare -xl target=\"LOW\"",
      "declare -xl target=\"mix\""
    ],
    "errors": 0
  },
  {
    "source": "declare -u target=Old; target=low declare -lx target; (target=MiX; declare -p target); declare -p target",
    "status": 0,
    "stdout": [
      "declare -xlu target=\"MIX\"",
      "declare -xlu target=\"LOW\""
    ],
    "errors": 0
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`temporary nameref binding: ${fixture.source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([
    { name: 'env', async execute(context) {
      await context.stdout.write(new TextEncoder().encode(Object.entries(context.env).map(([name, value]) => name + '=' + value).join('\n') + '\n')); return { exitCode: 0 };
    } },
    { name: 'record', async execute(context) {
      await context.stdout.write(new TextEncoder().encode(context.args.map(arg => '<' + arg + '>').join('') + '\n')); return { exitCode: 0 };
    } },
  ]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    const stdout = new TextDecoder().decode(execution.result.stdout).split('\n').filter(line => line.startsWith('ref=') || line.startsWith('target=') || line.startsWith('link=') || line.startsWith('declare ') || line.startsWith('<'));
    assert.deepEqual(stdout, fixture.stdout);
    const stderr = new TextDecoder().decode(execution.result.stderr);
    assert.equal(stderr.split('\n').filter(line => line.includes('readonly variable')).length, fixture.errors);
    if (fixture.source.includes('record expansion')) assert.ok(!stderr.includes('<expansion>'));
  } finally { await fs.destroy(); }
});
