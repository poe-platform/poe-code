import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results; no native processes are launched by this suite.
const cases = [
  {"source": "declare -ai n=(2 3); ref=\"n[@]\"; printf \"%s\\n\" \"${!ref@a}\" \"${!ref@A}\"", "output": "ai\nai\ndeclare\n-ai\nn=([0]=\"2\" [1]=\"3\")\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[@]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<one>\n<two>\n<three four>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[@]'; printf \"<%s>\\n\" \"${!ref@a}\"", "output": "<a>\n<a>\n<a>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[@]'; printf \"<%s>\\n\" \"${!ref@A}\"", "output": "<declare>\n<-a>\n<a=([0]=\"one\" [1]=\"two\" [2]=\"three four\")>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[@]'; printf \"<%s>\\n\" \"${!ref@K}\"", "output": "<0 \"one\" 1 \"two\" 2 \"three four\">\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[@]'; printf \"<%s>\\n\" \"${!ref@k}\"", "output": "<0>\n<one>\n<1>\n<two>\n<2>\n<three four>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[@]'; printf \"<%s>\\n\" \"${!ref@Q}\"", "output": "<'one'>\n<'two'>\n<'three four'>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[@]'; printf \"<%s>\\n\" \"${!ref:1:1}\"", "output": "<two>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[@]'; printf \"<%s>\\n\" \"${!ref//o/O}\"", "output": "<One>\n<twO>\n<three fOur>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[@]'; printf \"<%s>\\n\" \"${!ref:-fallback}\"", "output": "<one>\n<two>\n<three four>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[@]'; printf \"<%s>\\n\" \"${!ref+set}\"", "output": "<set>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[*]'; printf \"<%s>\\n\" \"${!ref}\"", "output": "<one two three four>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[*]'; printf \"<%s>\\n\" \"${!ref@a}\"", "output": "<a a a>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[*]'; printf \"<%s>\\n\" \"${!ref@A}\"", "output": "<declare -a a=([0]=\"one\" [1]=\"two\" [2]=\"three four\")>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[*]'; printf \"<%s>\\n\" \"${!ref@K}\"", "output": "<0 \"one\" 1 \"two\" 2 \"three four\">\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[*]'; printf \"<%s>\\n\" \"${!ref@k}\"", "output": "<0 one 1 two 2 three four>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[*]'; printf \"<%s>\\n\" \"${!ref@Q}\"", "output": "<'one' 'two' 'three four'>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[*]'; printf \"<%s>\\n\" \"${!ref:1:1}\"", "output": "<two>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[*]'; printf \"<%s>\\n\" \"${!ref//o/O}\"", "output": "<One twO three fOur>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[*]'; printf \"<%s>\\n\" \"${!ref:-fallback}\"", "output": "<one two three four>\n", "status": 0, "error": false},
  {"source": "a=(one two \"three four\"); ref='a[*]'; printf \"<%s>\\n\" \"${!ref+set}\"", "output": "<set>\n", "status": 0, "error": false},
  {"source": "unset a; ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "<>\n", "status": 0, "error": false},
  {"source": "unset a; ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref@A}\"", "output": "<>\n", "status": 0, "error": false},
  {"source": "unset a; ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref@a}\"", "output": "<>\n", "status": 0, "error": false},
  {"source": "a=scalar; ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "<scalar>\n", "status": 0, "error": false},
  {"source": "a=scalar; ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref@A}\"", "output": "<a='scalar'>\n", "status": 0, "error": false},
  {"source": "a=scalar; ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref@a}\"", "output": "<>\n", "status": 0, "error": false},
  {"source": "a=(); ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "<>\n", "status": 0, "error": false},
  {"source": "a=(); ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref@A}\"", "output": "<declare>\n<-a>\n<a=()>\n", "status": 0, "error": false},
  {"source": "a=(); ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref@a}\"", "output": "<>\n", "status": 0, "error": false},
  {"source": "declare -a a; ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "<>\n", "status": 0, "error": false},
  {"source": "declare -a a; ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref@A}\"", "output": "<declare>\n<-a>\n<a>\n", "status": 0, "error": false},
  {"source": "declare -a a; ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref@a}\"", "output": "<a>\n", "status": 0, "error": false},
  {"source": "declare -A a=([x]=one [y]=two); ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref}\"", "output": "<two>\n<one>\n", "status": 0, "error": false},
  {"source": "declare -A a=([x]=one [y]=two); ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref@A}\"", "output": "<declare>\n<-A>\n<a=([y]=\"two\" [x]=\"one\" )>\n", "status": 0, "error": false},
  {"source": "declare -A a=([x]=one [y]=two); ref=\"a[@]\"; printf \"<%s>\\n\" \"${!ref@a}\"", "output": "<A>\n<A>\n", "status": 0, "error": false}
];
for (const entry of cases) test('indirect array vectors restore at every event: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.output);
    assert.equal(execution.result.stderr.length > 0, entry.error, new TextDecoder().decode(execution.result.stderr));
  } finally { await fs.destroy(); }
});
