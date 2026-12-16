import { nativeSource } from './test-filesystem.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCommandArguments, type CommandContext, type CommandDefinition } from 'safe-bash-contracts/command';
import { settings } from 'safe-bash-text-stream-engine/stream-inspection/shared';
import { createFoldCommand } from './command.js';
import { createFoldCommand as familyFold } from './family.js';

async function run(command: CommandDefinition, args: readonly string[], env: Record<string, string> = {}, input?: string) {
  const stdout: number[] = [], stderr: number[] = [];
  const carrier = createCommandArguments(args);
  const source = (path: string) => {
    assert.notEqual(input, undefined, `unexpected input read: ${path}`);
    return (async function* () { yield new TextEncoder().encode(input); })();
  };
  const context = {
    command: 'fold', args: carrier.args, argumentValues: carrier, env, cwd: '/vfs',
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { return source('-')[Symbol.asyncIterator](); } },
    stdout: { async write(bytes: Uint8Array) { stdout.push(...bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(...bytes); } },
    fs: await nativeSource(args.filter(value => value !== '-' && value !== '').map(value => '/vfs/' + value), path => source(path)),
  } as unknown as CommandContext;
  const result = await command.execute(context);
  return { exitCode: result.exitCode, stdout: new TextDecoder().decode(Uint8Array.from(stdout)), stderr: new TextDecoder().decode(Uint8Array.from(stderr)) };
}

for (const [route, command] of [['standalone', createFoldCommand()], ['aggregate', familyFold(settings({}))]] as const) {
  test(`${route} fold reports invalid widths before reading input`, async () => {
    for (const value of ['0', '-3', '3b', '18446744073709551616']) {
      const result = await run(command, ['-w', value]);
      assert.deepEqual(result, { exitCode: 1, stdout: '', stderr: `fold: invalid number of columns: ‘${value}’${value === '0' || value === '18446744073709551616' ? ': Numerical result out of range' : ''}\n` });
    }
    assert.deepEqual(await run(command, ['--version']), {
      exitCode: 0, stdout: 'fold (safe-bash virtual implementation)\n', stderr: '',
    });
  });

  for (const option of ['help', 'version']) {
    test(`${route} fold accepts information prefixes with other arguments without reading input`, async () => {
      const expected = await run(command, [`--${option}`]);
      assert.equal(expected.exitCode, 0);
      assert.equal(expected.stderr, '');
      assert.ok(expected.stdout.includes(option === 'help' ? 'Usage: fold' : 'fold'));
      for (let length = 1; length <= option.length; length++) {
        const prefix = `--${option.slice(0, length)}`;
        for (const args of [[prefix], ['-w2', prefix], [prefix, 'unused'], ['unused', prefix], [prefix, '--unknown'], ['-sc', '--wid', '2', prefix], ['-b12', prefix]]) {
          assert.deepEqual(await run(command, args), expected, args.join(' '));
        }
      }
    });
  }

  test(`${route} fold preserves information option order and preceding errors`, async () => {
    for (const [first, second, full] of [['--hel', '--ver', '--help'], ['--ver', '--hel', '--version']]) {
      assert.deepEqual(await run(command, [first!, second!]), await run(command, [full!]));
    }
    for (const args of [['--unknown', '--help'], ['-q', '--hel'], ['--helpful', '--ver'], ['--hel=yes', '--version'], ['--ver=', '--help'], ['-w', '--help'], ['--wid', '--ver'], ['-w0', '--help'], ['-wbad', '--ver'], ['-12b', '--help']]) {
      const result = await run(command, args);
      assert.equal(result.exitCode, 1, args.join(' '));
      assert.equal(result.stdout, '', args.join(' '));
      assert.notEqual(result.stderr, '', args.join(' '));
    }
  });

  test(`${route} fold respects -- and POSIX operand boundaries`, async () => {
    for (const option of ['--help', '--hel', '--version', '--ver']) {
      assert.deepEqual(await run(command, ['--', option], {}, 'literal\n'), { exitCode: 0, stdout: 'literal\n', stderr: '' });
      for (const value of ['', '1']) {
        const env = { POSIXLY_CORRECT: value };
        assert.deepEqual(await run(command, ['-w2', 'file', option], env, 'abc\n'), { exitCode: 0, stdout: 'ab\nc\nab\nc\n', stderr: '' });
        assert.deepEqual(await run(command, ['-', option], env, 'literal\n'), { exitCode: 0, stdout: 'literal\nliteral\n', stderr: '' });
        assert.deepEqual(await run(command, ['-w', '2', option, 'unused'], env), await run(command, [option]));
      }
    }
  });
}

test('aggregate fold keeps unexpected implementation failures private', async () => {
  const env = new Proxy({}, { get() { throw new Error('private implementation detail'); } });
  const result = await run(familyFold(settings({})), ['-w', '0'], env);
  assert.deepEqual(result, { exitCode: 1, stdout: '', stderr: 'fold: internal error\n' });
});

// GNU coreutils 9.10 C diagnostics; reference commands are never run by tests.
test('fold option diagnostics match GNU wording and try-help suffix before input', async () => {
  for (const [args, message] of [
    [['--unknown'], "unrecognized option '--unknown'"],
    [['-q'], "invalid option -- 'q'"],
    [['-w'], "option requires an argument -- 'w'"],
    [['--wid'], "option '--width' requires an argument"],
    [['--byt=1'], "option '--bytes' doesn't allow an argument"],
    [['--hel=yes'], "option '--help' doesn't allow an argument"],
  ] as const) {
    assert.deepEqual(await run(createFoldCommand(), args, { LC_ALL: 'C' }), {
      exitCode: 1, stdout: '', stderr: `fold: ${message}\nTry 'fold --help' for more information.\n`,
    });
  }
});

test('fold numeric diagnostics distinguish malformed widths from out-of-range widths', async () => {
  for (const [value, quoted, range] of [
    ['', "''", false], ['-3', "'-3'", false], ['3b', "'3b'", false],
    ['0', "'0'", true],
    ['18446744073709551607', "'18446744073709551607'", true],
    ['18446744073709551616x', "'18446744073709551616x'", false],
    ["a'b", "'a\\'b'", false], ['a\nb', "'a\\nb'", false],
  ] as const) {
    assert.deepEqual(await run(createFoldCommand(), ['-w', value], { LC_ALL: 'C' }), {
      exitCode: 1, stdout: '', stderr: `fold: invalid number of columns: ${quoted}${range ? ': Numerical result out of range' : ''}\n`,
    });
  }
  assert.deepEqual(await run(createFoldCommand(), ['-w', '18446744073709551606'], { LC_ALL: 'C' }, 'abc\n'), {
    exitCode: 0, stdout: 'abc\n', stderr: '',
  });
});

test('fold numeric quoting follows the supplied character locale', async () => {
  for (const [env, quoted] of [
    [{ LC_ALL: 'C', LC_CTYPE: 'C.UTF-8' }, "'bad'"],
    [{ LC_ALL: '', LC_CTYPE: 'C.UTF-8', LANG: 'C' }, '‘bad’'],
    [{ LANG: 'en_US.utf8' }, '‘bad’'],
    [{ LC_ALL: 'POSIX' }, "'bad'"],
  ] as const) {
    assert.deepEqual(await run(createFoldCommand(), ['-wbad'], env), {
      exitCode: 1, stdout: '', stderr: `fold: invalid number of columns: ${quoted}\n`,
    });
  }
});

test('fold help explains stdin, required option arguments and wrapping modes', async () => {
  const result = await run(createFoldCommand(), ['--help']);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, '');
  for (const text of [
    'Wrap input lines in each FILE, writing to standard output.',
    'With no FILE, or when FILE is -, read standard input.',
    'Mandatory arguments to long options are mandatory for short options too.',
    'count bytes rather than columns', 'count characters rather than columns',
    'break after blanks, or in words greater than WIDTH',
    'use WIDTH columns instead of 80',
  ]) assert.ok(result.stdout.includes(text), text);
});
