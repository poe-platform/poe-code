import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results; no native processes run in tests.
const cases = [
  {"source": "declare -A a; read 'a[$'\\''key'\\'']' <<< value; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; ref='a[$'\\''key'\\'']'; printf '<%s>' \"${!ref-missing}\"", "output": [60, 100, 111, 108, 108, 97, 114, 62], "status": 0},
  {"source": "declare -A a; expr='a[$'\\''key'\\'']=1'; ((expr)); printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; unset 'a[$'\\''key'\\'']'; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; read 'a[$\"key\"]' <<< value; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; ref='a[$\"key\"]'; printf '<%s>' \"${!ref-missing}\"", "output": [60, 100, 111, 108, 108, 97, 114, 62], "status": 0},
  {"source": "declare -A a; expr='a[$\"key\"]=1'; ((expr)); printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; unset 'a[$\"key\"]'; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; read 'a[$'\\''k\\ney'\\'']' <<< value; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 92, 110, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; ref='a[$'\\''k\\ney'\\'']'; printf '<%s>' \"${!ref-missing}\"", "output": [60, 109, 105, 115, 115, 105, 110, 103, 62], "status": 0},
  {"source": "declare -A a; expr='a[$'\\''k\\ney'\\'']=1'; ((expr)); printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 92, 110, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; unset 'a[$'\\''k\\ney'\\'']'; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62, 60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; read 'a[${missing:-$'\\''key'\\''}]' <<< value; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; ref='a[${missing:-$'\\''key'\\''}]'; printf '<%s>' \"${!ref-missing}\"", "output": [60, 100, 111, 108, 108, 97, 114, 62], "status": 0},
  {"source": "declare -A a; expr='a[${missing:-$'\\''key'\\''}]=1'; ((expr)); printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; unset 'a[${missing:-$'\\''key'\\''}]'; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; read 'a[${missing:-$\"key\"}]' <<< value; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; ref='a[${missing:-$\"key\"}]'; printf '<%s>' \"${!ref-missing}\"", "output": [60, 100, 111, 108, 108, 97, 114, 62], "status": 0},
  {"source": "declare -A a; expr='a[${missing:-$\"key\"}]=1'; ((expr)); printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; unset 'a[${missing:-$\"key\"}]'; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; read 'a[$(printf key)]' <<< value; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; ref='a[$(printf key)]'; printf '<%s>' \"${!ref-missing}\"", "output": [60, 112, 108, 97, 105, 110, 62], "status": 0},
  {"source": "declare -A a; expr='a[$(printf key)]=1'; ((expr)); printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; unset 'a[$(printf key)]'; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; read 'a[$(printf $'\\''key'\\'')]' <<< value; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; ref='a[$(printf $'\\''key'\\'')]'; printf '<%s>' \"${!ref-missing}\"", "output": [60, 112, 108, 97, 105, 110, 62], "status": 0},
  {"source": "declare -A a; expr='a[$(printf $'\\''key'\\'')]=1'; ((expr)); printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; unset 'a[$(printf $'\\''key'\\'')]'; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; read 'a['\\''key'\\'']' <<< value; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; ref='a['\\''key'\\'']'; printf '<%s>' \"${!ref-missing}\"", "output": [60, 112, 108, 97, 105, 110, 62], "status": 0},
  {"source": "declare -A a; expr='a['\\''key'\\'']=1'; ((expr)); printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; unset 'a['\\''key'\\'']'; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; read 'a[\"key\"]' <<< value; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; ref='a[\"key\"]'; printf '<%s>' \"${!ref-missing}\"", "output": [60, 112, 108, 97, 105, 110, 62], "status": 0},
  {"source": "declare -A a; expr='a[\"key\"]=1'; ((expr)); printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; unset 'a[\"key\"]'; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; read 'a[$'\\''\\xff'\\'']' <<< value; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 92, 120, 102, 102, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; ref='a[$'\\''\\xff'\\'']'; printf '<%s>' \"${!ref-missing}\"", "output": [60, 109, 105, 115, 115, 105, 110, 103, 62], "status": 0},
  {"source": "declare -A a; expr='a[$'\\''\\xff'\\'']=1'; ((expr)); printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 92, 120, 102, 102, 62], "status": 0},
  {"source": "declare -A a; a[key]=plain; a['$key']=dollar; unset 'a[$'\\''\\xff'\\'']'; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62, 60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[$'key']=value; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; : {a[$'key']}>/file; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[${missing:-$'key'}]=value; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; : {a[${missing:-$'key'}]}>/file; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[$(printf key)]=value; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; : {a[$(printf key)]}>/file; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; a[$(printf $'key')]=value; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; : {a[$(printf $'key')]}>/file; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; ((a[$'key']=1)); printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; let 'a[$'\\''key'\\'']=1'; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; let 'a[$\"key\"]=1'; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; ((a[${missing:-$'key'}]=1)); printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; let 'a[${missing:-$'\\''key'\\''}]=1'; printf '<%s>' \"${!a[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; ((a[$(printf key)]=1)); printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; let 'a[$(printf key)]=1'; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; ((a[$(printf $'key')]=1)); printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0},
  {"source": "declare -A a; let 'a[$(printf $'\\''key'\\'')]=1'; printf '<%s>' \"${!a[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0}
];
for (const entry of cases) test('runtime subscript quoting survives every boundary: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.deepEqual([...execution.result.stdout], entry.output); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
