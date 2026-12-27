import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Recorded Bash 5.2 source-file preprocessing and handler results.
const cases = [
  {"body": "\u0000", "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; printf 'F:%s:%s' \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "R:0:0;F:0:0", "diagnostic": false},
  {"body": ":\u0000", "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; printf 'F:%s:%s' \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "R:0:0;F:0:0", "diagnostic": false},
  {"body": "\u0000printf body", "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; printf 'F:%s:%s' \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "bodyR:0:0;F:0:0", "diagnostic": false},
  {"body": "pri\u0000ntf body", "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; printf 'F:%s:%s' \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "bodyR:0:0;F:0:0", "diagnostic": false},
  {"body": "printf \"a\u0000b\"", "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; printf 'F:%s:%s' \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "abR:0:0;F:0:0", "diagnostic": false},
  {"body": "#\u0000comment\nprintf body", "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; printf 'F:%s:%s' \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "bodyR:0:0;F:0:0", "diagnostic": false},
  {"body": "printf first\n\u0000printf second", "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; printf 'F:%s:%s' \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "firstsecondR:0:0;F:0:0", "diagnostic": false},
  {"body": "\u007fELF", "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; printf 'F:%s:%s' \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "R:127:127;F:127:127", "diagnostic": true},
  {"body": "\u007fELF\u0000\u0000", "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; printf 'F:%s:%s' \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "R:127:127;F:127:127", "diagnostic": true},
  {"body": "\u0000\u007fELF", "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; printf 'F:%s:%s' \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "R:127:127;F:127:127", "diagnostic": true},
  {"body": "printf body\n\u007fELF\u0000", "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; printf 'F:%s:%s' \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "bodyR:127:127;F:127:127", "diagnostic": true},
  {"body": "\0".repeat(128) + "printf body", "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; printf 'F:%s:%s' \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "R:0:0;F:0:0", "diagnostic": false},
  {"body": "\u0000", "source": "trap 'printf \"handler:%s:%s:%s\\n\" \"$?\" \"$1\" \"$x\"; return 7' USR1; x=outer; f() { x=temp source \"$(kill -USR1 $$; printf /script)\"; printf 'after:%s\n' \"$?\"; }; f arg; printf 'final:%s\n' \"$?\"", "status": 0, "stdout": "handler:0:arg:outer\nfinal:7\n", "diagnostic": false},
  {"body": "\u0000", "source": "trap 'printf \"handler:%s:%s:%s\\n\" \"$?\" \"$1\" \"$x\"; exit 8' USR1; x=outer; f() { x=temp source \"$(kill -USR1 $$; printf /script)\"; printf 'after:%s\n' \"$?\"; }; f arg; printf 'final:%s\n' \"$?\"", "status": 8, "stdout": "handler:0:arg:outer\n", "diagnostic": false},
  {"body": "\u0000", "source": "trap 'printf \"handler:%s:%s:%s\\n\" \"$?\" \"$1\" \"$x\"; :' USR1; x=outer; f() { x=temp source \"$(kill -USR1 $$; printf /script)\"; printf 'after:%s\n' \"$?\"; }; f arg; printf 'final:%s\n' \"$?\"", "status": 0, "stdout": "handler:0:arg:outer\nafter:0\nfinal:0\n", "diagnostic": false},
  {"body": "\u0000printf body", "source": "trap 'printf \"handler:%s:%s:%s\\n\" \"$?\" \"$1\" \"$x\"; return 7' USR1; x=outer; f() { x=temp source \"$(kill -USR1 $$; printf /script)\"; printf 'after:%s\n' \"$?\"; }; f arg; printf 'final:%s\n' \"$?\"", "status": 0, "stdout": "handler:0:arg:temp\nafter:7\nfinal:0\n", "diagnostic": false},
  {"body": "\u0000printf body", "source": "trap 'printf \"handler:%s:%s:%s\\n\" \"$?\" \"$1\" \"$x\"; exit 8' USR1; x=outer; f() { x=temp source \"$(kill -USR1 $$; printf /script)\"; printf 'after:%s\n' \"$?\"; }; f arg; printf 'final:%s\n' \"$?\"", "status": 8, "stdout": "handler:0:arg:temp\n", "diagnostic": false},
  {"body": "\u0000printf body", "source": "trap 'printf \"handler:%s:%s:%s\\n\" \"$?\" \"$1\" \"$x\"; :' USR1; x=outer; f() { x=temp source \"$(kill -USR1 $$; printf /script)\"; printf 'after:%s\n' \"$?\"; }; f arg; printf 'final:%s\n' \"$?\"", "status": 0, "stdout": "handler:0:arg:temp\nbodyafter:0\nfinal:0\n", "diagnostic": false},
  {"body": "\u0000", "source": "set -- root; x=outer; trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; x=temp source /script inner; printf \"F:%s:%s:%s\" \"$?\" \"$1\" \"$x\"", "status": 0, "stdout": "R:0:inner:temp;F:0:root:outer", "diagnostic": false},
  {"body": "\u0000\u0000printf body", "source": "set -- root; x=outer; trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; x=temp source /script inner; printf \"F:%s:%s:%s\" \"$?\" \"$1\" \"$x\"", "status": 0, "stdout": "R:0:inner:temp;F:0:root:outer", "diagnostic": false},
  {"body": "\u0000".repeat(512), "source": "set -- root; x=outer; trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; x=temp source /script inner; printf \"F:%s:%s:%s\" \"$?\" \"$1\" \"$x\"", "status": 0, "stdout": "R:0:inner:temp;F:0:root:outer", "diagnostic": false},
  {"body": "\u0000".repeat(513), "source": "set -- root; x=outer; trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; x=temp source /script inner; printf \"F:%s:%s:%s\" \"$?\" \"$1\" \"$x\"", "status": 0, "stdout": "R:0:inner:temp;F:126:root:outer", "diagnostic": true},
  {"body": "x\u0000".repeat(256), "source": "set -- root; x=outer; trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; x=temp source /script inner; printf \"F:%s:%s:%s\" \"$?\" \"$1\" \"$x\"", "status": 0, "stdout": "R:127:inner:temp;F:127:root:outer", "diagnostic": true},
  {"body": "x\u0000".repeat(257), "source": "set -- root; x=outer; trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; x=temp source /script inner; printf \"F:%s:%s:%s\" \"$?\" \"$1\" \"$x\"", "status": 0, "stdout": "R:0:inner:temp;F:126:root:outer", "diagnostic": true},
];

for (const body of [
  'x=4; printf "%s" "$((x\0+1))"',
  '((x=4\0+1)); printf "%s" "$x"',
  'x=hello; printf "%s" "${x/he\0llo/5}"',
  'printf "%s" "$(pri\0ntf 5)"',
  'printf "%s" "`pri\0ntf 5`"',
  'f() { pri\0ntf 5; }; f',
  'cat=5; printf "%s" "${ca\0t}"',
  'a=(4 5); printf "%s" "${a[1\0+0]}"',
  'eval "pri\0ntf 5"',
  'printf "%s" $\'\u00005\'',
  'printf "%s" $"\u00005"',
  '\0printf 5\n\0\0printf ignored',
]) cases.push({ body, source: 'source /script', status: 0, stdout: '5', diagnostic: false });

for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`source NUL input: ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(fixture.body));
    let execution = new DurableExecution(fixture.source, { fs, commands });
    if (!restore) await execution.run();
    else for (let count = 0; count < 3000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(execution.result.stderr.length > 0, fixture.diagnostic);
  } finally { await fs.destroy(); }
});

for (const raw of [false, true]) test(`source NUL removal retains original text, offsets and bytes, raw=${raw}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const text = '\0printf "😀"\n\0pri\0ntf "%s" "X\0Y"\n\0\0printf ignored';
  const body = raw ? [...new TextEncoder().encode(text)].map(byte => byte === 88 ? 255 : byte) : text;
  const source = 'source /script', offsets: number[] = [];
  try {
    await writeFuseFile(fs, '/script', typeof body === 'string' ? new TextEncoder().encode(body) : Uint8Array.from(body));
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === 'printf') {
        assert.deepEqual(event.source, body);
        offsets.push(event.offset);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(offsets, [1, (typeof body === 'string' ? body.indexOf('\n') : body.indexOf(10)) + 2]);
    assert.deepEqual([...execution.result.stdout], [...new TextEncoder().encode('😀'), raw ? 255 : 88, 89]);
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).sources[0].source, body);
  } finally { await fs.destroy(); }
});

test('source snapshots reject invalid file input modes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'source /script';
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode('printf first\nprintf second'));
    const execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 1000; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[1] === 'second') break;
    }
    const original = execution.snapshot();
    for (const mutate of [
      (state: Snapshot) => { delete state.sources[0]!.file; },
      (state: Snapshot) => { delete state.sources.at(-1)!.file; },
      (state: Snapshot) => { Object.assign(state.sources[0]!, { file: false }); },
      (state: Snapshot) => { Object.assign(state.sources[0]!, { file: 'true' }); },
      (state: Snapshot) => { state.sources[0]!.prompt = true; },
    ]) {
      const state = JSON.parse(original) as Snapshot; mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, invocations: execution.invocations }), /Invalid durable shell snapshot/);
    }
  } finally { await fs.destroy(); }
});
