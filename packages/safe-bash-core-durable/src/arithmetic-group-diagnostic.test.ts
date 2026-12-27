import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {"source": "x=2; y=3; expression='(x'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: (x: missing `)' (error token is \"x\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: (x: missing `)' (error token is \"x\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "(x: missing `)' (error token is \"x\")\n", "status": 1},
  {"source": "x=2; y=3; expression='(x y)'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: (x y): missing `)' (error token is \"y)\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x y)'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: (x y): missing `)' (error token is \"y)\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x y)'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "(x y): missing `)' (error token is \"y)\")\n", "status": 1},
  {"source": "x=2; y=3; expression='(x++ y)'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::3:3", "stderr": "let: (x++ y): missing `)' (error token is \"y)\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x++ y)'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::3:3", "stderr": "((: (x++ y): missing `)' (error token is \"y)\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x++ y)'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "(x++ y): missing `)' (error token is \"y)\")\n", "status": 1},
  {"source": "x=2; y=3; expression='((x)'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: ((x): missing `)' (error token is \")\")\n", "status": 0},
  {"source": "x=2; y=3; expression='((x)'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: ((x): missing `)' (error token is \")\")\n", "status": 0},
  {"source": "x=2; y=3; expression='((x)'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "((x): missing `)' (error token is \")\")\n", "status": 1},
  {"source": "x=2; y=3; expression='(x=4'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::4:3", "stderr": "let: (x=4: missing `)' (error token is \"4\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x=4'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::4:3", "stderr": "((: (x=4: missing `)' (error token is \"4\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x=4'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "(x=4: missing `)' (error token is \"4\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1?x'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: 1?x: `:' expected for conditional expression (error token is \"x\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?x'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: 1?x: `:' expected for conditional expression (error token is \"x\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?x'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "1?x: `:' expected for conditional expression (error token is \"x\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1?'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: 1?: expression expected (error token is \"?\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: 1?: expression expected (error token is \"?\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "1?: expression expected (error token is \"?\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1?:x'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: 1?:x: expression expected (error token is \":x\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?:x'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: 1?:x: expression expected (error token is \":x\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?:x'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "1?:x: expression expected (error token is \":x\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1?x:'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: 1?x:: expression expected (error token is \":\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?x:'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: 1?x:: expression expected (error token is \":\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?x:'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "1?x:: expression expected (error token is \":\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1?x::y'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: 1?x::y: syntax error: operand expected (error token is \":y\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?x::y'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: 1?x::y: syntax error: operand expected (error token is \":y\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?x::y'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "1?x::y: syntax error: operand expected (error token is \":y\")\n", "status": 1},
  {"source": "x=2; y=3; expression='?x:y'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: ?x:y: syntax error: operand expected (error token is \"?x:y\")\n", "status": 0},
  {"source": "x=2; y=3; expression='?x:y'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: ?x:y: syntax error: operand expected (error token is \"?x:y\")\n", "status": 0},
  {"source": "x=2; y=3; expression='?x:y'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "?x:y: syntax error: operand expected (error token is \"?x:y\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1?(x=4):'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::4:3", "stderr": "let: 1?(x=4):: expression expected (error token is \":\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?(x=4):'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::4:3", "stderr": "((: 1?(x=4):: expression expected (error token is \":\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?(x=4):'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "1?(x=4):: expression expected (error token is \":\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1?(x=4)'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::4:3", "stderr": "let: 1?(x=4): `:' expected for conditional expression (error token is \")\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?(x=4)'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::4:3", "stderr": "((: 1?(x=4): `:' expected for conditional expression (error token is \")\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?(x=4)'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "1?(x=4): `:' expected for conditional expression (error token is \")\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1?(x y):2'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: 1?(x y):2: missing `)' (error token is \"y):2\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?(x y):2'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: 1?(x y):2: missing `)' (error token is \"y):2\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?(x y):2'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "1?(x y):2: missing `)' (error token is \"y):2\")\n", "status": 1},
  {"source": "x=2; y=3; expression='0?(x y):2'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: 0?(x y):2: missing `)' (error token is \"y):2\")\n", "status": 0},
  {"source": "x=2; y=3; expression='0?(x y):2'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: 0?(x y):2: missing `)' (error token is \"y):2\")\n", "status": 0},
  {"source": "x=2; y=3; expression='0?(x y):2'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "0?(x y):2: missing `)' (error token is \"y):2\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1?():3'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: 1?():3: syntax error: operand expected (error token is \"):3\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?():3'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: 1?():3: syntax error: operand expected (error token is \"):3\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?():3'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "1?():3: syntax error: operand expected (error token is \"):3\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1?2:()'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: 1?2:(): syntax error: operand expected (error token is \")\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?2:()'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: 1?2:(): syntax error: operand expected (error token is \")\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1?2:()'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "1?2:(): syntax error: operand expected (error token is \")\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1 ? :'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: 1 ? :: expression expected (error token is \":\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1 ? :'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: 1 ? :: expression expected (error token is \":\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1 ? :'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "1 ? :: expression expected (error token is \":\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1 ? 2 + : 3'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: 1 ? 2 + : 3: syntax error: operand expected (error token is \": 3\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1 ? 2 + : 3'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: 1 ? 2 + : 3: syntax error: operand expected (error token is \": 3\")\n", "status": 0},
  {"source": "x=2; y=3; expression='1 ? 2 + : 3'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "1 ? 2 + : 3: syntax error: operand expected (error token is \": 3\")\n", "status": 1},
  {"source": "x=2; y=3; expression='0?1:(x++ y)'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::3:3", "stderr": "let: 0?1:(x++ y): missing `)' (error token is \"y)\")\n", "status": 0},
  {"source": "x=2; y=3; expression='0?1:(x++ y)'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::3:3", "stderr": "((: 0?1:(x++ y): missing `)' (error token is \"y)\")\n", "status": 0},
  {"source": "x=2; y=3; expression='0?1:(x++ y)'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "0?1:(x++ y): missing `)' (error token is \"y)\")\n", "status": 1},
  {"source": "x=2; y=3; expression='(1?2:3'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "let: (1?2:3: missing `)' (error token is \"3\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(1?2:3'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::2:3", "stderr": "((: (1?2:3: missing `)' (error token is \"3\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(1?2:3'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "(1?2:3: missing `)' (error token is \"3\")\n", "status": 1},
  {"source": "x=2; y=3; expression='(x=4)?y'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::4:3", "stderr": "let: (x=4)?y: `:' expected for conditional expression (error token is \"y\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x=4)?y'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::4:3", "stderr": "((: (x=4)?y: `:' expected for conditional expression (error token is \"y\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x=4)?y'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "(x=4)?y: `:' expected for conditional expression (error token is \"y\")\n", "status": 1},
  {"source": "x=2; y=3; expression='(x++))'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::3:3", "stderr": "let: (x++)): syntax error in expression (error token is \")\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x++))'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::3:3", "stderr": "((: (x++)): syntax error in expression (error token is \")\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x++))'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "(x++)): syntax error in expression (error token is \")\")\n", "status": 1},
  {"source": "x=2; y=3; expression='(x=4),1?2'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::4:3", "stderr": "let: (x=4),1?2: `:' expected for conditional expression (error token is \"2\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x=4),1?2'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "1::4:3", "stderr": "((: (x=4),1?2: `:' expected for conditional expression (error token is \"2\")\n", "status": 0},
  {"source": "x=2; y=3; expression='(x=4),1?2'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "", "stderr": "(x=4),1?2: `:' expected for conditional expression (error token is \"2\")\n", "status": 1},
  {"source": "x=2; y=3; expression='1?(x=4):y'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "0:4:4:3", "stderr": "", "status": 0},
  {"source": "x=2; y=3; expression='1?(x=4):y'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "0:4:4:3", "stderr": "", "status": 0},
  {"source": "x=2; y=3; expression='1?(x=4):y'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "0:4:4:3", "stderr": "", "status": 0},
  {"source": "x=2; y=3; expression='0?(x=4):y'; let v=expression; printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "0:3:2:3", "stderr": "", "status": 0},
  {"source": "x=2; y=3; expression='0?(x=4):y'; ((v=expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "0:3:2:3", "stderr": "", "status": 0},
  {"source": "x=2; y=3; expression='0?(x=4):y'; v=$((expression)); printf '%s:%s:%s:%s' \"$?\" \"$v\" \"$x\" \"$y\"", "stdout": "0:3:2:3", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`arithmetic grouping diagnostic ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' }, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(typeof fixture.stdout === 'string' ? new TextDecoder().decode(execution.result.stdout) : Array.from(execution.result.stdout), fixture.stdout, fixture.source);
    assert.deepEqual(typeof fixture.stderr === 'string' ? new TextDecoder().decode(execution.result.stderr) : Array.from(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});
