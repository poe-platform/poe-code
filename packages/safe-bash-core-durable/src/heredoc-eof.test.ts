import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 input-unit and EOF behavior; no reference programs run here.
const cases = [
  {
    "body": "printf before; (printf body <<bad)",
    "mode": "direct",
    "source": "printf before; (printf body <<bad)",
    "status": 0,
    "stdout": "beforebody",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "printf before; (printf body <<bad)",
    "mode": "eval",
    "source": "eval 'printf before; (printf body <<bad)'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "beforebody:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "printf before; (printf body <<bad)",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "beforebody:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "printf before; (printf body <<bad)",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "beforebody:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "{ printf before; }; { printf body <<file; }",
    "mode": "direct",
    "source": "{ printf before; }; { printf body <<file; }",
    "status": 0,
    "stdout": "beforebody",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "{ printf before; }; { printf body <<file; }",
    "mode": "eval",
    "source": "eval '{ printf before; }; { printf body <<file; }'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "beforebody:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "{ printf before; }; { printf body <<file; }",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "beforebody:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "{ printf before; }; { printf body <<file; }",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "beforebody:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "if :; then printf body; else printf bad <<file; fi",
    "mode": "direct",
    "source": "if :; then printf body; else printf bad <<file; fi",
    "status": 0,
    "stdout": "body",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "if :; then printf body; else printf bad <<file; fi",
    "mode": "eval",
    "source": "eval 'if :; then printf body; else printf bad <<file; fi'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "body:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "if :; then printf body; else printf bad <<file; fi",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "body:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "if :; then printf body; else printf bad <<file; fi",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "body:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF",
    "mode": "direct",
    "source": "cat <<EOF",
    "status": 0,
    "stdout": "",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF",
    "mode": "eval",
    "source": "eval 'cat <<EOF'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\n",
    "mode": "direct",
    "source": "cat <<EOF\n",
    "status": 0,
    "stdout": "",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\n",
    "mode": "eval",
    "source": "eval 'cat <<EOF\n'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\n",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\n",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\nbody",
    "mode": "direct",
    "source": "cat <<EOF\nbody",
    "status": 0,
    "stdout": "body\n",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\nbody",
    "mode": "eval",
    "source": "eval 'cat <<EOF\nbody'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "body\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\nbody",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "body\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\nbody",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "body\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\nbody\n",
    "mode": "direct",
    "source": "cat <<EOF\nbody\n",
    "status": 0,
    "stdout": "body\n",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\nbody\n",
    "mode": "eval",
    "source": "eval 'cat <<EOF\nbody\n'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "body\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\nbody\n",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "body\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\nbody\n",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "body\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<'EOF'\n$x\n",
    "mode": "direct",
    "source": "cat <<'EOF'\n$x\n",
    "status": 0,
    "stdout": "$x\n",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<'EOF'\n$x\n",
    "mode": "eval",
    "source": "eval 'cat <<'\\''EOF'\\''\n$x\n'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "$x\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<'EOF'\n$x\n",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "$x\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<'EOF'\n$x\n",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "$x\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "x=value; cat <<EOF\n$x",
    "mode": "direct",
    "source": "x=value; cat <<EOF\n$x",
    "status": 0,
    "stdout": "value\n",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "x=value; cat <<EOF\n$x",
    "mode": "eval",
    "source": "eval 'x=value; cat <<EOF\n$x'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "value\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "x=value; cat <<EOF\n$x",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "value\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "x=value; cat <<EOF\n$x",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "value\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<-EOF\n\tbody",
    "mode": "direct",
    "source": "cat <<-EOF\n\tbody",
    "status": 0,
    "stdout": "body\n",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<-EOF\n\tbody",
    "mode": "eval",
    "source": "eval 'cat <<-EOF\n\tbody'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "body\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<-EOF\n\tbody",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "body\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<-EOF\n\tbody",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "body\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<A <<B\na\nA\nb",
    "mode": "direct",
    "source": "cat <<A <<B\na\nA\nb",
    "status": 0,
    "stdout": "b\n",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<A <<B\na\nA\nb",
    "mode": "eval",
    "source": "eval 'cat <<A <<B\na\nA\nb'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "b\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<A <<B\na\nA\nb",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "b\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<A <<B\na\nA\nb",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "b\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<A <<B",
    "mode": "direct",
    "source": "cat <<A <<B",
    "status": 0,
    "stdout": "",
    "diagnostic": true,
    "warnings": 2
  },
  {
    "body": "cat <<A <<B",
    "mode": "eval",
    "source": "eval 'cat <<A <<B'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": true,
    "warnings": 2
  },
  {
    "body": "cat <<A <<B",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": true,
    "warnings": 2
  },
  {
    "body": "cat <<A <<B",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": true,
    "warnings": 2
  },
  {
    "body": "printf first; cat <<EOF\nbody",
    "mode": "direct",
    "source": "printf first; cat <<EOF\nbody",
    "status": 0,
    "stdout": "firstbody\n",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "printf first; cat <<EOF\nbody",
    "mode": "eval",
    "source": "eval 'printf first; cat <<EOF\nbody'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "firstbody\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "printf first; cat <<EOF\nbody",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "firstbody\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "printf first; cat <<EOF\nbody",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "firstbody\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "{ cat <<EOF\nbody",
    "mode": "direct",
    "source": "{ cat <<EOF\nbody",
    "status": 2,
    "stdout": "",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "{ cat <<EOF\nbody",
    "mode": "eval",
    "source": "eval '{ cat <<EOF\nbody'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=2",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "{ cat <<EOF\nbody",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=2",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "{ cat <<EOF\nbody",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=2",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "if :; then cat <<EOF\nbody",
    "mode": "direct",
    "source": "if :; then cat <<EOF\nbody",
    "status": 2,
    "stdout": "",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "if :; then cat <<EOF\nbody",
    "mode": "eval",
    "source": "eval 'if :; then cat <<EOF\nbody'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=2",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "if :; then cat <<EOF\nbody",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=2",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "if :; then cat <<EOF\nbody",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=2",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\n$(printf subst)",
    "mode": "direct",
    "source": "cat <<EOF\n$(printf subst)",
    "status": 0,
    "stdout": "subst\n",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\n$(printf subst)",
    "mode": "eval",
    "source": "eval 'cat <<EOF\n$(printf subst)'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "subst\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\n$(printf subst)",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "subst\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\n$(printf subst)",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "subst\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\n$((1+2))",
    "mode": "direct",
    "source": "cat <<EOF\n$((1+2))",
    "status": 0,
    "stdout": "3\n",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\n$((1+2))",
    "mode": "eval",
    "source": "eval 'cat <<EOF\n$((1+2))'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "3\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\n$((1+2))",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "3\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\n$((1+2))",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "3\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "printf before\ncat <<EOF\nbody",
    "mode": "direct",
    "source": "printf before\ncat <<EOF\nbody",
    "status": 0,
    "stdout": "beforebody\n",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "printf before\ncat <<EOF\nbody",
    "mode": "eval",
    "source": "eval 'printf before\ncat <<EOF\nbody'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "beforebody\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "printf before\ncat <<EOF\nbody",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "beforebody\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "printf before\ncat <<EOF\nbody",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": "beforebody\n:status=0",
    "diagnostic": true,
    "warnings": 1
  },
  {
    "body": "cat <<EOF\nEOF",
    "mode": "direct",
    "source": "cat <<EOF\nEOF",
    "status": 0,
    "stdout": "",
    "diagnostic": false,
    "warnings": 0
  },
  {
    "body": "cat <<EOF\nEOF",
    "mode": "eval",
    "source": "eval 'cat <<EOF\nEOF'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": false,
    "warnings": 0
  },
  {
    "body": "cat <<EOF\nEOF",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": false,
    "warnings": 0
  },
  {
    "body": "cat <<EOF\nEOF",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": false,
    "warnings": 0
  },
  {
    "body": "cat <<EOF\nEOF\n",
    "mode": "direct",
    "source": "cat <<EOF\nEOF\n",
    "status": 0,
    "stdout": "",
    "diagnostic": false,
    "warnings": 0
  },
  {
    "body": "cat <<EOF\nEOF\n",
    "mode": "eval",
    "source": "eval 'cat <<EOF\nEOF\n'; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": false,
    "warnings": 0
  },
  {
    "body": "cat <<EOF\nEOF\n",
    "mode": "source",
    "source": "source /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": false,
    "warnings": 0
  },
  {
    "body": "cat <<EOF\nEOF\n",
    "mode": "stream",
    "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"",
    "status": 0,
    "stdout": ":status=0",
    "diagnostic": false,
    "warnings": 0
  }
];

for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`here-document EOF: ${index}, ${fixture.mode}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) { for await (const chunk of context.stdin!) await context.stdout.write(chunk); return { exitCode: 0 }; } }]);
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
    const diagnostic = new TextDecoder().decode(execution.result.stderr);
    assert.equal(diagnostic.length > 0, fixture.diagnostic); assert.equal(diagnostic.split('warning: here-document').length - 1, fixture.warnings);
  } finally { await fs.destroy(); }
});

for (const raw of [false, true]) test(`here-document warnings pause before effects and retain raw delimiters, raw=${raw}`, async () => {
  const fs = createMemoryFuseFileSystem(); let copies = 0;
  const commands = new CommandRegistry([{ name: 'cat', async execute(context) { copies++; for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } }]);
  const text = 'cat <<A <<B', source = raw ? Uint8Array.from([...new TextEncoder().encode(text), 255]) : text;
  const warnings: number[] = [];
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-source-warning') {
        assert.equal(copies, 0); assert.equal(event.offset, source.length);
        assert.deepEqual(event.source, source instanceof Uint8Array ? [...source] : source);
        assert.equal(new TextDecoder().decode(execution.result.stderr).split('warning: here-document').length - 1, warnings.length);
        warnings.push(event.offset);
        const snapshot = execution.snapshot();
        for (const mutation of ['negative', 'overflow', 'phase', 'extra', 'owner'] as const) {
          const saved = JSON.parse(snapshot), frame = saved.frames.find((frame: { warning?: unknown }) => frame.warning);
          if (mutation === 'negative') frame.warning.index = -1;
          else if (mutation === 'overflow') frame.warning.index = 3;
          else if (mutation === 'phase') frame.warning.announced = 'yes';
          else if (mutation === 'extra') frame.warning.message = 'forged';
          else frame.kind = 'and-or';
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
        }
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(copies, 1); assert.equal(warnings.length, 2);
    assert.equal(new TextDecoder().decode(execution.result.stderr).split('warning: here-document').length - 1, 2);
    assert.equal([...execution.result.stderr].includes(255), raw);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`streamed here-document warnings wait for EOF, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(); let produced = 0, copied = 0, closed = false, warned = 0;
  const commands = new CommandRegistry([
    { name: 'produce', async execute(context) { produced++; for (const byte of new TextEncoder().encode('cat <<EOF\nbody')) await context.stdout.write(Uint8Array.of(byte)); closed = true; return { exitCode: 0 }; } },
    { name: 'cat', async execute(context) { copied++; for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'source <(produce)';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-source-warning') { warned++; assert.ok(closed); assert.equal(copied, 0); }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(produced, 1); assert.equal(copied, 1); assert.equal(warned, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'body\n');
  } finally { await fs.destroy(); }
});
