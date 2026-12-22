import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QuickJSAsyncContext } from 'quickjs-emscripten-core';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './commands/node/index.js';

test('DateTimeFormat timezone parts and errors match recorded Node 22 results', async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', String.raw`
        const rows = [];
        for (const timeZone of ['America/New_York', 'UTC', 'Asia/Kathmandu']) {
          const options = {timeZone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', hourCycle:'h23'};
          const fmt = new Intl.DateTimeFormat('en-US-u-ca-iso8601-nu-latn', options);
          options.timeZone = 'Pacific/Honolulu';
          const resolved = fmt.resolvedOptions();
          rows.push([resolved.timeZone, resolved.calendar, resolved.numberingSystem, resolved.hourCycle]);
          resolved.timeZone = 'Pacific/Honolulu';
          const format = fmt.format;
          for (const iso of ['2026-11-01T03:30:00Z', '2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z', '2026-11-01T07:30:00Z', '2026-03-08T06:30:00Z', '2026-03-08T07:30:00Z']) {
            const date = new Date(iso), parts = fmt.formatToParts(date);
            const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
            rows.push([values.year, values.month, values.day, values.hour, format(date) === parts.map(part => part.value).join('')]);
          }
        }
        const fmt = new Intl.DateTimeFormat('en-US', {timeZone:'UTC'});
        for (const run of [
          () => new Intl.DateTimeFormat('en-US', {timeZone:'Invalid/Zone'}),
          () => new Intl.DateTimeFormat('en-US', {hourCycle:'invalid'}),
          () => new Intl.DateTimeFormat('invalid_locale'),
          () => new Intl.DateTimeFormat('en-US', null),
          () => fmt.formatToParts(new Date(NaN)),
          () => fmt.format(Infinity),
          () => fmt.formatToParts(8640000000000001),
          () => fmt.format(1n),
          () => fmt.formatToParts.call({}, 0),
        ]) {
          try { run(); rows.push('did not throw'); }
          catch (error) { rows.push([error.name, error instanceof RangeError, error instanceof TypeError]); }
        }
        console.log(JSON.stringify(rows));
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(JSON.parse(stdout), [
      ['America/New_York', 'iso8601', 'latn', 'h23'],
      ['2026','10','31','23',true], ['2026','11','01','01',true], ['2026','11','01','01',true], ['2026','11','01','02',true], ['2026','03','08','01',true], ['2026','03','08','03',true],
      ['UTC', 'iso8601', 'latn', 'h23'],
      ['2026','11','01','03',true], ['2026','11','01','05',true], ['2026','11','01','06',true], ['2026','11','01','07',true], ['2026','03','08','06',true], ['2026','03','08','07',true],
      ['Asia/Katmandu', 'iso8601', 'latn', 'h23'],
      ['2026','11','01','09',true], ['2026','11','01','11',true], ['2026','11','01','12',true], ['2026','11','01','13',true], ['2026','03','08','12',true], ['2026','03','08','13',true],
      ['RangeError',true,false], ['RangeError',true,false], ['RangeError',true,false], ['TypeError',false,true],
      ['RangeError',true,false], ['RangeError',true,false], ['RangeError',true,false], ['TypeError',false,true], ['TypeError',false,true],
    ]);
  } finally { await fs.destroy(); }
});

for (const action of ['new Intl.DateTimeFormat("en-US", {timeZone:"UTC"})', 'fmt.formatToParts(0)']) {
  test(`DateTimeFormat accounts operations and disposes the guest: ${action}`, async t => {
    const dispose = t.mock.method(QuickJSAsyncContext.prototype, 'dispose');
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    try {
      const result = await createNodeCommand({ limits: { operations: 16 } }).execute({
        command: 'node', args: ['-e', `const fmt = new Intl.DateTimeFormat('en-US'); for (let i = 0; i < 100; i++) { try { ${action}; } catch {} }`],
        fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.match(stderr, /operations limit exceeded/);
      assert.equal(dispose.mock.callCount(), 1);
      const vm = dispose.mock.calls[0]!.this;
      assert.ok(vm instanceof QuickJSAsyncContext);
      assert.equal(vm.alive, false);
    } finally { await fs.destroy(); }
  });
}
