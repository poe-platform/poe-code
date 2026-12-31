import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QuickJSAsyncContext } from 'quickjs-emscripten-core';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './commands/node/index.js';

for (const count of [1, 2, 3]) {
  test(`DateTimeFormat retains ${count} alternating native formatters until guest disposal`, async t => {
    const configurations: [string, Intl.DateTimeFormatOptions][] = [
      ['en-US', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }],
      ['fr-FR', { timeZone: 'America/New_York', dateStyle: 'full', timeStyle: 'long' }],
      ['ar-EG-u-ca-islamic-nu-arab', { timeZone: 'Asia/Kathmandu', year: 'numeric', month: 'long', day: 'numeric' }],
    ];
    configurations.length = count;
    const timestamps = [Date.parse('2026-11-01T05:30:00Z'), Date.parse('2026-11-01T06:30:00Z')];
    const expected = configurations.map(([locale, options]) => {
      const formatter = new Intl.DateTimeFormat(locale, options);
      return { resolved: formatter.resolvedOptions(), rows: timestamps.map(time => [formatter.format(time), formatter.formatToParts(time)]) };
    });
    const NativeDateTimeFormat = Intl.DateTimeFormat;
    let constructions = 0;
    t.mock.method(Intl, 'DateTimeFormat', new Proxy(NativeDateTimeFormat, {
      construct(target, args) { constructions++; return Reflect.construct(target, args); },
    }));
    const dispose = t.mock.method(QuickJSAsyncContext.prototype, 'dispose');
    const fs = createMemoryFuseFileSystem();
    const command = createNodeCommand();
    try {
      // Reusing the command must not retain native formatters across invocations.
      for (let invocation = 1; invocation <= 2; invocation++) {
        let stdout = '', stderr = '';
        const result = await command.execute({
          command: 'node', args: ['-e', `
            const assert = require('node:assert/strict');
            const configurations = ${JSON.stringify(configurations)};
            const timestamps = ${JSON.stringify(timestamps)};
            const expected = ${JSON.stringify(expected)};
            const formatters = configurations.map(([locale, options]) => {
              const formatter = new Intl.DateTimeFormat(locale, options);
              options.timeZone = 'Pacific/Honolulu';
              formatter.resolvedOptions().timeZone = 'Pacific/Honolulu';
              return formatter;
            });
            const bound = formatters.map(formatter => formatter.format);
            for (let i = 0; i < 64; i++) {
              for (let j = 0; j < formatters.length; j++) {
                const formatter = formatters[j], time = timestamps[i % 2];
                assert.equal(formatter.format, bound[j]);
                assert.deepEqual(formatter.resolvedOptions(), expected[j].resolved);
                assert.deepEqual([bound[j](time), formatter.formatToParts(time)], expected[j].rows[i % 2]);
              }
            }
            console.log('ok');
          `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stdout, 'ok\n');
        assert.equal(constructions, count * invocation);
        assert.equal(dispose.mock.callCount(), invocation);
        const vm = dispose.mock.calls[invocation - 1]!.this;
        assert.ok(vm instanceof QuickJSAsyncContext);
        assert.equal(vm.alive, false);
      }
    } finally { t.mock.restoreAll(); await fs.destroy(); }
  });
}

test('DateTimeFormat releases discarded native references and retains a detached bound format', async t => {
  const references = t.mock.method(QuickJSAsyncContext.prototype, 'newHostRef');
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', `
        (() => { new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'}); })();
        console.log('discarded');
        const format = (() => new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'}).format)();
        console.log(format(0));
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) {
        const output = new TextDecoder().decode(bytes);
        stdout += output;
        if (output === 'discarded\n') {
          assert.equal(references.mock.callCount(), 1);
          assert.throws(() => references.mock.calls[0]!.result!.value);
        } else {
          assert.equal(references.mock.callCount(), 2);
          assert.ok(references.mock.calls[1]!.result!.value instanceof Intl.DateTimeFormat);
        }
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, 'discarded\n1/1/1970\n');
  } finally { await fs.destroy(); }
});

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
