import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results use explicit seeds so reference output is repeatable.
const cases = [
  {"source": "RANDOM=0; printf \"%s\\n\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\"", "stdout": "20814\n24386\n149\n25587\n", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s\\n\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\"", "stdout": "16807\n10791\n19566\n13983\n", "stderr": "", "status": 0},
  {"source": "RANDOM=2; printf \"%s\\n\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846\n21582\n6364\n27966\n", "stderr": "", "status": 0},
  {"source": "RANDOM=12345; printf \"%s\\n\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\"", "stdout": "25202\n15552\n10638\n12271\n", "stderr": "", "status": 0},
  {"source": "RANDOM=2147483646; printf \"%s\\n\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\"", "stdout": "16807\n10791\n19566\n13983\n", "stderr": "", "status": 0},
  {"source": "RANDOM=2147483647; printf \"%s\\n\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\"", "stdout": "20814\n24386\n149\n25587\n", "stderr": "", "status": 0},
  {"source": "RANDOM=4294967295; printf \"%s\\n\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\"", "stdout": "16807\n10791\n19566\n13983\n", "stderr": "", "status": 0},
  {"source": "RANDOM=-1; printf \"%s\\n\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\"", "stdout": "16807\n10791\n19566\n13983\n", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM:-missing}\" \"$RANDOM\"", "stdout": "16807|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM+present}\" \"$RANDOM\"", "stdout": "present|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM=missing}\" \"$RANDOM\"", "stdout": "16807|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${#RANDOM}\" \"$RANDOM\"", "stdout": "5|19566", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM@Q}\" \"$RANDOM\"", "stdout": "'16807'|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM:1:2}\" \"$RANDOM\"", "stdout": "68|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM/16/x}\" \"$RANDOM\"", "stdout": "x807|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM#16}\" \"$RANDOM\"", "stdout": "807|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM^^}\" \"$RANDOM\"", "stdout": "16807|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM@a}\" \"$RANDOM\"", "stdout": "i|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${!RAN@}\" \"$RANDOM\"", "stdout": "RANDOM|16807", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"$((RANDOM))\" \"$RANDOM\"", "stdout": "16807|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare -p RANDOM; printf \"%s\" \"$RANDOM\"", "stdout": "declare -i RANDOM=\"16807\"\n10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; readonly RANDOM; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "10791|19566", "stderr": "", "status": 0},
  {"source": "RANDOM=1; unset RANDOM; RANDOM=changed; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "changed|changed", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local RANDOM=2; printf \"%s|%s|\" \"$RANDOM\" \"$RANDOM\"; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "2|2|29619|18126", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local RANDOM; printf \"%s|%s|\" \"$RANDOM\" \"$RANDOM\"; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "||29619|18126", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM; printf \"%s|%s|\" \"$RANDOM\" \"$RANDOM\"; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "29619|18126|2269|24347", "stderr": "", "status": 0},
  {"source": "RANDOM=1; RANDOM+=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "17653|593", "stderr": "", "status": 0},
  {"source": "RANDOM=1+2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "17653|593", "stderr": "", "status": 0},
  {"source": "RANDOM=abc; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "20814|24386", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare -a RANDOM=(one two); printf \"%s|%s\" \"$RANDOM\" \"${RANDOM[*]}\"", "stdout": "0|0 0", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare -n ref=RANDOM; printf \"%s|%s\" \"$ref\" \"$RANDOM\"", "stdout": "16807|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare -n ref=RANDOM; ref=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582", "stderr": "", "status": 0},
  {"source": "RANDOM=1; read RANDOM <<< 2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf -v RANDOM 2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582", "stderr": "", "status": 0},
  {"source": "RANDOM=1; (RANDOM=2; printf \"%s|%s|\" \"$RANDOM\" \"$RANDOM\"); printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582|16807|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; x=$(RANDOM=2; printf \"%s|%s|\" \"$RANDOM\" \"$RANDOM\"); printf \"%s%s|%s\" \"$x\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582|16807|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; set -u; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "16807|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM[0]}\" \"$RANDOM\"", "stdout": "10791|19566", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM[@]}\" \"$RANDOM\"", "stdout": "10791|19566", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${#RANDOM[0]}\" \"$RANDOM\"", "stdout": "5|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${#RANDOM[@]}\" \"$RANDOM\"", "stdout": "1|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM[0]@Q}\" \"$RANDOM\"", "stdout": "'13983'|29619", "stderr": "", "status": 0},
  {"source": "RANDOM=1; x=RANDOM; printf \"%s|%s\" \"${!x}\" \"$RANDOM\"", "stdout": "16807|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare -n r=RANDOM; printf \"%s|%s\" \"${#r}\" \"$RANDOM\"", "stdout": "5|19566", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare -n r=RANDOM; printf \"%s|%s\" \"${r@Q}\" \"$RANDOM\"", "stdout": "'16807'|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare -n r=RANDOM; printf \"%s|%s\" \"${r:-x}\" \"$RANDOM\"", "stdout": "16807|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; export RANDOM; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "10791|19566", "stderr": "", "status": 0},
  {"source": "RANDOM=1; export RANDOM=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "21582|6364", "stderr": "", "status": 0},
  {"source": "RANDOM=1; readonly RANDOM=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "21582|6364", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare -i RANDOM; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "19566|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; printf \"%s|%s|%s\" \"${RANDOM@a}\" \"$RANDOM\" \"$RANDOM\"", "stdout": "i|18126|2269", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; RANDOM=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; RANDOM=nonsense; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "19566|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM=2; printf \"%s|%s|\" \"$RANDOM\" \"$RANDOM\"; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582|6364|27966", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local RANDOM=2; g; }; g() { local -I RANDOM; printf \"%s|\" \"$RANDOM\"; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "2|29619|18126", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM; unset RANDOM; RANDOM=2; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582", "stderr": "", "status": 0},
  {"source": "RANDOM=1; shopt -s localvar_inherit; f() { local RANDOM; printf \"%s|\" \"$RANDOM\"; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "29619|18126|2269", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare -a RANDOM; declare -p RANDOM", "stdout": "declare -ai RANDOM=([0]=\"10791\")\n", "stderr": "", "status": 0},
  {"source": "RANDOM=1; RANDOM[0]=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "2|2", "stderr": "", "status": 0},
  {"source": "RANDOM=1; RANDOM[1]=2; declare -p RANDOM", "stdout": "declare -ai RANDOM=([0]=\"10791\" [1]=\"2\")\n", "stderr": "", "status": 0},
  {"source": "RANDOM=1; unset \"RANDOM[0]\"; RANDOM=4; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "4|4", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare -n r=RANDOM; r+=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "25456|22495", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare RANDOM+=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "25456|22495", "stderr": "", "status": 0},
  {"source": "RANDOM=1; export RANDOM+=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "593|9386", "stderr": "", "status": 0},
  {"source": "RANDOM=1; ((RANDOM=2)); printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582", "stderr": "", "status": 0},
  {"source": "RANDOM=1; ((RANDOM+=2)); printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "12009|8408", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s|%s\" \"$((RANDOM++))\" \"$RANDOM\" \"$RANDOM\"", "stdout": "16807|27726|5703", "stderr": "", "status": 0},
  {"source": "RANDOM=1; RANDOM=2 :; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "10791|19566", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { printf \"%s|%s|\" \"$RANDOM\" \"$RANDOM\"; }; RANDOM=2 f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "2|2|10791|19566", "stderr": "", "status": 0},
  {"source": "RANDOM=1; set -a; RANDOM=2; declare -p RANDOM; printf \"%s\" \"$RANDOM\"", "stdout": "declare -i RANDOM=\"846\"\n21582", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare -g RANDOM=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local RANDOM=3; declare -g RANDOM=2; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM; declare -g RANDOM=2; printf \"%s|\" \"$RANDOM\"; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582|6364", "stderr": "", "status": 0},
  {"source": "RANDOM=1; (RANDOM=2; : \"$RANDOM\"); RANDOM+=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "17653|593", "stderr": "", "status": 0},
  {"source": "RANDOM=1; x=$(RANDOM=2; printf %s \"$RANDOM\"); RANDOM+=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "17653|593", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; RANDOM=0x10; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "19566|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; RANDOM=; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "19566|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; RANDOM=' 0003 '; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "17653|593", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; RANDOM=9223372036854775808; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "19566|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM; declare +i RANDOM; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "31152|29673", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; declare -p RANDOM; printf \"%s\" \"$RANDOM\"", "stdout": "declare -i RANDOM=\"19566\"\n13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; { RANDOM=2; set; } | while read -r line; do case $line in RANDOM=*) printf \"%s\" \"$line\";; esac; done; printf \"|%s\" \"$RANDOM\"", "stdout": "RANDOM=2|16807", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local RANDOM=3; (declare -g RANDOM=2); }; f; RANDOM+=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "2565|10729", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local RANDOM=3; x=$(declare -g RANDOM=2); }; f; RANDOM+=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "2565|10729", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM; (: \"${RANDOM@Q}\"); }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "29619|18126", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare -n r=RANDOM; printf \"%s|%s\" \"${!r}\" \"$RANDOM\"", "stdout": "RANDOM|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM[2]}\" \"$RANDOM\"", "stdout": "|19566", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM[*]@a}\" \"$RANDOM\"", "stdout": "i|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM[0]:-missing}\" \"$RANDOM\"", "stdout": "10791|19566", "stderr": "", "status": 0},
  {"source": "RANDOM=1; printf \"%s|%s\" \"${RANDOM[0]:1:2}\" \"$RANDOM\"", "stdout": "39|29619", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM; declare -p RANDOM; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "declare -i RANDOM=\"29619\"\n18126|2269", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; RANDOM=$'\\377'; printf '%s|%s' \"$RANDOM\" \"$RANDOM\"", "stdout": "19566|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; RANDOM=$'\\302\\2403'; printf '%s|%s' \"$RANDOM\" \"$RANDOM\"", "stdout": "19566|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; RANDOM=$'\\t-2\\n'; printf '%s|%s' \"$RANDOM\" \"$RANDOM\"", "stdout": "19566|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; RANDOM=$'\\303\\251'; printf '%s|%s' \"$RANDOM\" \"$RANDOM\"", "stdout": "19566|13983", "stderr": "", "status": 0},
  {"source": "RANDOM=1; : \"${RANDOM@Q}\"; RANDOM+=2; printf '%s|%s' \"$RANDOM\" \"$RANDOM\"", "stdout": "24202|10308", "stderr": "", "status": 0},
  {"source": "RANDOM=1; : \"${RANDOM:1:2}\"; RANDOM+=2; printf '%s|%s' \"$RANDOM\" \"$RANDOM\"", "stdout": "24202|10308", "stderr": "", "status": 0},
  {"source": "RANDOM=1; : \"${RANDOM@a}\"; RANDOM+=2; printf '%s|%s' \"$RANDOM\" \"$RANDOM\"", "stdout": "24202|10308", "stderr": "", "status": 0},
  {"source": "RANDOM=1; : \"${#RANDOM}\"; RANDOM+=2; printf '%s|%s' \"$RANDOM\" \"$RANDOM\"", "stdout": "25456|22495", "stderr": "", "status": 0},
  {"source": "RANDOM=1 x=$RANDOM; printf \"%s|%s\" \"$x\" \"$RANDOM\"", "stdout": "16807|10791", "stderr": "", "status": 0},
  {"source": "RANDOM=1 RANDOM+=2; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "17653|593", "stderr": "", "status": 0},
  {"source": "RANDOM=1; RANDOM=2 x=$RANDOM :; printf \"%s\" \"$RANDOM\"", "stdout": "10791", "stderr": "", "status": 0},
  {"source": "RANDOM=43073; printf \"%s|%s|%s\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\"", "stdout": "26689|21034|17446", "stderr": "", "status": 0},
  {"source": "RANDOM=36586; printf \"%s|%s|%s\" \"$RANDOM\" \"$RANDOM\" \"$RANDOM\"", "stdout": "6549|402|15820", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM; unset RANDOM; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "18126|2269", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM; unset RANDOM; : \"$RANDOM\"; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "2269|24347", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM; unset RANDOM; : \"${RANDOM-unset}\"; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "2269|24347", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM; unset RANDOM; : \"${RANDOM@a}\"; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "31152|29673", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM; unset RANDOM; declare -p RANDOM; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "declare -i RANDOM\n2269|24347", "stderr": "", "status": 0},
  {"source": "RANDOM=1; f() { local -I RANDOM; unset RANDOM; : \"${RANDOM[@]}\"; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "24347|31152", "stderr": "", "status": 0},
  {"source": "RANDOM=7; f() { local -I RANDOM; unset RANDOM; : \"${RANDOM:=2}\"; printf \"%s|%s|\" \"${RANDOM-unset}\" \"${RANDOM@a}\"; }; f; printf %s \"$RANDOM\"", "stdout": "unset|i|26470", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`RANDOM ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, argv0: 'bash' });
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout, fixture.source);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`child shells draw from their own captured RANDOM seed, restore=${restore}`, async context => {
  context.mock.method(globalThis.crypto, 'getRandomValues', (bytes: Uint32Array) => { bytes.fill(2); return bytes; });
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const sources = [
    'RANDOM=1; (printf "%s|" "$RANDOM"); printf "%s" "$RANDOM"',
    'RANDOM=1; x=$(printf "%s|" "$RANDOM"); printf "%s%s" "$x" "$RANDOM"',
    'RANDOM=1; printf "%s|" "$RANDOM" | read -r x; printf "%s" "$RANDOM"',
    'RANDOM=1; printf "%s|" "$RANDOM" & wait; printf "%s" "$RANDOM"',
    'RANDOM=1; read -r x < <(printf "%s|\\n" "$RANDOM"); printf "%s%s" "$x" "$RANDOM"',
  ];
  try {
    for (const [index, source] of sources.entries()) {
      let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step(); await new Promise(resolve => setImmediate(resolve));
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished', source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), index === 2 ? '16807' : '846|16807', source);
      assert.equal(new TextDecoder().decode(execution.result.stderr), '', source);
      const saved = JSON.parse(execution.snapshot());
      assert.deepEqual(saved.tasks, {}); assert.deepEqual(saved.pipes, {}); assert.deepEqual(saved.retainedEndpoints, []);
    }
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`RANDOM transform keeps its sampled value when a signal reseeds it, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'RANDOM=1; trap "RANDOM=2" USR1; printf "%s|%s" "${RANDOM@Q}" "$RANDOM"';
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event?.kind === 'before-parameter-transform' && !interrupted) { interrupted = true; execution.deliverSignal('USR1'); }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "'16807'|846");
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

test('RANDOM snapshots reject malformed generators and bindings before execution', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'RANDOM=1; :';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    await execution.step();
    const snapshot = execution.snapshot();
    for (const generator of [null, {}, { seed: -1, last: 0 }, { seed: 4294967296, last: 0 }, { seed: 1.5, last: 0 }, { seed: 1, last: 32768 }, { seed: 1, last: -1 }, { seed: 1, last: 0, extra: true }]) {
      const saved = JSON.parse(snapshot); saved.random = generator;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
    }
    for (const binding of [{ kind: 'random', value: 3 }, { kind: 'random', value: '', integer: true }, { kind: 'random', value: '', extra: true }]) {
      const saved = JSON.parse(snapshot); saved.variables.RANDOM = binding;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const saved = JSON.parse(snapshot); saved.variables.other = saved.variables.RANDOM;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
  } finally { await fs.destroy(); }
});

for (const [source, output] of [
  ['RANDOM=1; export RANDOM; printenv; printf "%s" "$RANDOM"', '16807\n10791'],
  ['RANDOM=1; export RANDOM; : "$RANDOM"; printenv; printf "%s" "$RANDOM"', '10791\n19566'],
  ['RANDOM=1; export RANDOM; RANDOM=2; printenv; printf "%s" "$RANDOM"', '2\n846'],
]) for (const restore of [false, true]) test(`exported RANDOM preserves its cached value, restore=${restore}: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(); let invocations = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'printenv', execute: async context => {
    invocations++;
    const value = context.env.RANDOM;
    assert.equal(typeof value, 'string');
    await context.stdout.write(new TextEncoder().encode(value + '\n'));
    return { exitCode: 0 };
  } }]);
  try {
    let execution = new DurableExecution(source!, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source!, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(new TextDecoder().decode(execution.result.stdout), output);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.equal(invocations, 1);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`imported RANDOM remains absent from child environments until read, restore=${restore}`, async context => {
  context.mock.method(globalThis.crypto, 'getRandomValues', (bytes: Uint32Array) => { bytes.fill(2); return bytes; });
  const fs = createMemoryFuseFileSystem(), observed: unknown[] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'observe', execute: command => { observed.push(command.env.RANDOM); return { exitCode: 0 }; } }]);
  const source = 'observe; printf "%s" "$RANDOM"';
  try {
    let execution = new DurableExecution(source, { fs, commands, env: { RANDOM: '1' } });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.deepEqual(observed, [undefined]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '846');
  } finally { await fs.destroy(); }
});
