import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createPythonCommands } from './index.js';

// Recorded CPython 3.12 results; maintained tests use only the bundled interpreter.
const ordinary = 'print("first")\nprint("second")\n';
const cases: { name: string; args: string[]; source: string; stdout: string; exitCode?: number; stderr?: string; bytecode?: boolean }[] = [
  { name: 'LF header', args: ['-x', 'skip.py'], source: '@echo off\nprint("second line")\n', stdout: 'second line\n' },
  { name: 'combined flags', args: ['-Bx', 'skip.py'], source: '@echo off\nprint("second line")\n', stdout: 'second line\n' },
  { name: 'CRLF header', args: ['-x', 'skip.py'], source: '@echo off\r\nprint("CRLF second line")\r\n', stdout: 'CRLF second line\n' },
  { name: 'second-line encoding', args: ['-x', 'skip.py'], source: '@echo off\n# coding: latin-1\nprint("caf\xe9")\n', stdout: 'caf\u00e9\n' },
  { name: 'only first line', args: ['-x', 'skip.py'], source: '@echo off', stdout: '' },
  { name: 'valid first line', args: ['-x', 'skip.py'], source: ordinary, stdout: 'second\n' },
  { name: 'ordinary file', args: ['skip.py'], source: ordinary, stdout: 'first\nsecond\n' },
  { name: 'empty file', args: ['-x', 'skip.py'], source: '', stdout: '' },
  { name: 'command source', args: ['-x', '-c', ordinary], source: '', stdout: 'first\nsecond\n' },
  { name: 'warning argument containing x', args: ['-Wignore:x', 'skip.py'], source: ordinary, stdout: 'first\nsecond\n' },
  { name: 'script argument', args: ['skip.py', '-x'], source: ordinary, stdout: 'first\nsecond\n' },
  { name: 'bytecode file', args: ['-x', 'skip.pyc'], source: ordinary, stdout: 'first\nsecond\n', bytecode: true },
  { name: 'traceback line numbers', args: ['-x', 'skip.py'], source: '@echo off\ndef fail():\n    raise ValueError("guest")\nfail()\n', stdout: '', exitCode: 1,
    stderr: 'Traceback (most recent call last):\n  File "/work/skip.py", line 4, in <module>\n    fail()\n  File "/work/skip.py", line 3, in fail\n    raise ValueError("guest")\nValueError: guest\n' },
  { name: 'syntax error line number', args: ['-x', 'skip.py'], source: '@echo off\nif True\n', stdout: '', exitCode: 1,
    stderr: '  File "/work/skip.py", line 2\n    if True\n           ^\nSyntaxError: expected \':\'\n' },
];

for (const command of createPythonCommands()) {
  for (const entry of cases) {
    test(`default ${command.name} -x: ${entry.name}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, '/work');
        await writeFuseFile(fs, '/work/skip.py', Buffer.from(entry.source, 'latin1'));
        let stdout = '', stderr = '';
        const context = {
          command: command.name, args: ['-B', ...entry.args], cwd: '/work', env: {}, fs,
          signal: new AbortController().signal, stdin: toByteSource(''), stdinIsDefault: true,
          stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
        };
        if (entry.bytecode) {
          const compiled = await command.execute({ ...context, args: ['-c', 'import py_compile; py_compile.compile("skip.py", cfile="skip.pyc", doraise=True)'] });
          assert.deepEqual({ ...compiled, stdout, stderr }, { exitCode: 0, stdout: '', stderr: '' });
        }
        const result = await command.execute(context);
        assert.deepEqual({ ...result, stdout, stderr }, { exitCode: entry.exitCode ?? 0, stdout: entry.stdout, stderr: entry.stderr ?? '' });
      } finally {
        await fs.destroy();
      }
    });
  }
}
