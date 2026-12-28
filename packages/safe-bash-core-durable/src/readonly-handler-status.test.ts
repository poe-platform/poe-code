import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2.21 outcomes; no reference process runs in the test suite.
const cases = [
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'handler' DEBUG; :; printf 'A%s' \"$?\"","stdout":[65,48],"error":true,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'handler' DEBUG; if eval ':; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":true,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' DEBUG; :; printf 'A%s' \"$?\"","stdout":[65,48],"error":true,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' DEBUG; if eval ':; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":true,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'handler' RETURN; f(){ :; }; f; printf 'A%s' \"$?\"","stdout":[65,48],"error":false,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'handler' RETURN; if eval 'f(){ :; }; f; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":false,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' RETURN; f(){ :; }; f; printf 'A%s' \"$?\"","stdout":[65,48],"error":false,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' RETURN; if eval 'f(){ :; }; f; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":false,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'handler' ERR; false; printf 'A%s' \"$?\"","stdout":[65,49],"error":true,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'handler' ERR; if eval 'false; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":false,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' ERR; false; printf 'A%s' \"$?\"","stdout":[65,49],"error":true,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' ERR; if eval 'false; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":false,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'handler' EXIT; exit 0; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'handler' EXIT; if eval 'exit 0; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' EXIT; exit 0; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":0},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' EXIT; if eval 'exit 0; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":0},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'handler' DEBUG; :; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'handler' DEBUG; if eval ':; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' DEBUG; :; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' DEBUG; if eval ':; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'handler' RETURN; f(){ :; }; f; printf 'A%s' \"$?\"","stdout":[65,48],"error":false,"status":0},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'handler' RETURN; if eval 'f(){ :; }; f; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":false,"status":0},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' RETURN; f(){ :; }; f; printf 'A%s' \"$?\"","stdout":[65,48],"error":false,"status":0},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' RETURN; if eval 'f(){ :; }; f; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":false,"status":0},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'handler' ERR; false; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'handler' ERR; if eval 'false; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":false,"status":0},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' ERR; false; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' ERR; if eval 'false; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":false,"status":0},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'handler' EXIT; exit 0; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'handler' EXIT; if eval 'exit 0; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' EXIT; exit 0; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' EXIT; if eval 'exit 0; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'handler' DEBUG; :; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'handler' DEBUG; if eval ':; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' DEBUG; :; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' DEBUG; if eval ':; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'handler' RETURN; f(){ :; }; f; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'handler' RETURN; if eval 'f(){ :; }; f; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":true,"status":0},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' RETURN; f(){ :; }; f; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' RETURN; if eval 'f(){ :; }; f; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":true,"status":0},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'handler' ERR; false; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'handler' ERR; if eval 'false; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":false,"status":0},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' ERR; false; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' ERR; if eval 'false; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[66,84,65,48],"error":false,"status":0},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'handler' EXIT; exit 0; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'handler' EXIT; if eval 'exit 0; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' EXIT; exit 0; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' EXIT; if eval 'exit 0; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'handler' EXIT; exit 7; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":7},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'handler' EXIT; if eval 'exit 7; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":7},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' EXIT; exit 7; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":7},
  {"source":"set +e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' EXIT; if eval 'exit 7; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":7},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'handler' EXIT; exit 7; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'handler' EXIT; if eval 'exit 7; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' EXIT; exit 7; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -e; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' EXIT; if eval 'exit 7; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'handler' EXIT; exit 7; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'handler' EXIT; if eval 'exit 7; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' EXIT; exit 7; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
  {"source":"set -eET; handler(){ readonly x; x=3; printf S; }; trap 'readonly x; x=3; printf S' EXIT; if eval 'exit 7; printf B'; then printf T; else printf N; fi; printf 'A%s' \"$?\"","stdout":[],"error":true,"status":1},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`readonly handler status ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, stdin: 'if', limits: { maxPipelineBytes: 1 } });
    for (let steps = 0; steps < 3000 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, directories: execution.directories, directoryOpenings: execution.directoryOpenings, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual([...execution.result.stdout], fixture.stdout);
    assert.equal(execution.result.stderr.length > 0, fixture.error);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
