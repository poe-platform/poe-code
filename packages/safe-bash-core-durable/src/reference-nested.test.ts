import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results; no native processes run in tests.
const cases = [
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$'\\''key'\\''}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 36, 39, 107, 101, 121, 39, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"key\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[${missing:-\"$'\\''key'\\''\"}]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 36, 39, 107, 101, 121, 39, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[${missing:-\"$\"key\"\"}]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[${missing:=$'\\''key'\\''}]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[${present:+$'\\''key'\\''}]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[${present#$'\\''key'\\''}]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 107, 101, 121, 122, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[${present/$'\\''key'\\''/$'\\''other'\\''}]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 107, 101, 121, 122, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[${missing:-${absent:-$'\\''key'\\''}}]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[${missing:-$(printf $'\\''key'\\'')}]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$(printf $'\\''key'\\'')}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[$((a[$'\\''key'\\'']))]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 50, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[${present:$((a[$'\\''key'\\''])):1}]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 121, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[${a[$'\\''key'\\'']:-$'\\''other'\\''}]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 50, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[$'\\''key'\\''${missing:-$'\\''rest'\\''}]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 36, 107, 101, 121, 36, 114, 101, 115, 116, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"key\"suffix}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 106, 111, 105, 110, 101, 100, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"key words\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 32, 119, 111, 114, 100, 115, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"{key}\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"(printf key)\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 107, 101, 121, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"((1+1))\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 50, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-\"}\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 125, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-\"$key\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-\"$key\"suffix}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 106, 111, 105, 110, 101, 100, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-\"$key\" words}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 32, 119, 111, 114, 100, 115, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-prefix$\"key\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 112, 114, 101, 102, 105, 120, 115, 101, 108, 101, 99, 116, 101, 100, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"key\"$key}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 115, 101, 108, 101, 99, 116, 101, 100, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-${absent:-$\"key\"}}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"{ke\"y}}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [], "status": 1, "error": true},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-${ke\"y\"}}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [], "status": 1, "error": true},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$ke\"y\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"key\"\"suffix\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 106, 111, 105, 110, 101, 100, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-\"$\"key\"\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"key\"-suffix}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 45, 115, 117, 102, 102, 105, 120, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"key\"[1]}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 91, 49, 93, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"{a[$'\\''key'\\'']}\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 50, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"(printf \"two words\")\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 116, 119, 111, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"(printf \"%s\" $key)\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"((a[$'\\''key'\\'']))\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 50, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"key\"/\"}\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 47, 125, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"key\"\\\"suffix}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 34, 115, 117, 102, 102, 105, 120, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-\\$\"key\"}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 36, 107, 101, 121, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=1 ['$key']=2) b; present=keyz; key=selected; keysuffix=joined; read 'b[\"${missing:-$\"key\"\\$key}\"]' <<< value; printf '<%s>' \"${!b[@]}\"", "output": [60, 115, 101, 108, 101, 99, 116, 101, 100, 36, 107, 101, 121, 62], "status": 0, "error": false},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; read 'a[${ke\"y\"}]' <<< changed; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; unset 'a[${ke\"y\"}]'; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; ref='a[${ke\"y\"}]'; selected=${!ref}; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; expr='a[${ke\"y\"}]'; ((expr)); printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; : & wait -p 'a[${ke\"y\"}]' \"$!\"; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; read 'a[${bad name}]' <<< changed; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; unset 'a[${bad name}]'; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; ref='a[${bad name}]'; selected=${!ref}; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; expr='a[${bad name}]'; ((expr)); printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; : & wait -p 'a[${bad name}]' \"$!\"; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; read 'a[${}]' <<< changed; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; unset 'a[${}]'; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; ref='a[${}]'; selected=${!ref}; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; expr='a[${}]'; ((expr)); printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; : & wait -p 'a[${}]' \"$!\"; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; read 'a[${x.foo}]' <<< changed; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; unset 'a[${x.foo}]'; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; ref='a[${x.foo}]'; selected=${!ref}; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; expr='a[${x.foo}]'; ((expr)); printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; : & wait -p 'a[${x.foo}]' \"$!\"; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; read 'a[${1x}]' <<< changed; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; unset 'a[${1x}]'; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; ref='a[${1x}]'; selected=${!ref}; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; expr='a[${1x}]'; ((expr)); printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a=([key]=old); trap 'printf exit' EXIT; : & wait -p 'a[${1x}]' \"$!\"; printf after", "output": [101, 120, 105, 116], "status": 1, "error": true},
  {"source": "declare -A a; read 'a[\"${missing:-${ke\"y\"}}\"]' <<< value; printf \"<%s>\" \"${!a[@]}\"", "output": [], "status": 1, "error": true},
  {"source": "declare -A a; missing=set; read 'a[\"${missing:-${ke\"y\"}}\"]' <<< value; printf \"<%s>\" \"${!a[@]}\"", "output": [60, 115, 101, 116, 62], "status": 0, "error": false},
  {"source": "declare -A a; read 'a[\"${missing:+${ke\"y\"}}\"]' <<< value; printf \"<%s>\" \"${!a[@]}\"", "output": [60, 62], "status": 0, "error": true},
  {"source": "declare -A a; missing=set; read 'a[\"${missing:+${ke\"y\"}}\"]' <<< value; printf \"<%s>\" \"${!a[@]}\"", "output": [], "status": 1, "error": true},
  {"source": "declare -A a; read 'a[\"${missing:-$\"(printf \"two words\")\"}\"]' <<< value; printf \"<%s>\" \"${!a[@]}\"", "output": [60, 116, 119, 111, 62], "status": 0, "error": false},
  {"source": "declare -A a; missing=set; read 'a[\"${missing:-$\"(printf \"two words\")\"}\"]' <<< value; printf \"<%s>\" \"${!a[@]}\"", "output": [60, 115, 101, 116, 62], "status": 0, "error": false}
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
    assert.deepEqual([...execution.result.stdout], entry.output); assert.equal(execution.result.stderr.length > 0, entry.error);
  } finally { await fs.destroy(); }
});
