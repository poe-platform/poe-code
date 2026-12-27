import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, readFuseFile, statFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

const fixtures = [
  {"source": "{ emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "{ read -r -n 1 -u 4 a; read -r -n 1 -u 3 b; record \"$a\" \"$b\" \"$?\"; } 3<file 4<&3-", "status": 0, "stdout": "<a><><1>", "errors": true, "file": "abcdef", "second": null},
  {"source": "emit X >&1-", "status": 0, "stdout": "X", "errors": false, "file": "abcdef", "second": null},
  {"source": "emit X 1>&01-", "status": 0, "stdout": "X", "errors": false, "file": "abcdef", "second": null},
  {"source": "{ emit X >&3; record \"$?\"; } 3>file 3>&3-", "status": 0, "stdout": "<0>", "errors": false, "file": "X", "second": null},
  {"source": "{ emit X 4>&3-; emit Y >&3; } 3>file", "status": 0, "stdout": "X", "errors": false, "file": "Y", "second": null},
  {"source": "{ emit X >&4; } 3>file 4<&3-", "status": 0, "stdout": "", "errors": false, "file": "X", "second": null},
  {"source": "{ read -r -n 1 -u 4 a; emit XY >&4; read -r -n 2 -u 4 b; record \"$a\" \"$b\"; } 3<>file 4>&3-", "status": 0, "stdout": "<a><de>", "errors": false, "file": "aXYdef", "second": null},
  {"source": ": 4>&99-; record \"$?\"", "status": 0, "stdout": "<1>", "errors": true, "file": "abcdef", "second": null},
  {"source": ": 4>&999999999999999999999999999-; record \"$?\"", "status": 0, "stdout": "<1>", "errors": true, "file": "abcdef", "second": null},
  {"source": ": 4>&+3-; record \"$?\"", "status": 0, "stdout": "<1>", "errors": true, "file": "abcdef", "second": null},
  {"source": ": 4>&3-- ; record \"$?\"", "status": 0, "stdout": "<1>", "errors": true, "file": "abcdef", "second": null},
  {"source": "target=3-; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&\"$target\"", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "{ emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&\"3-\"", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "{ emit X >&4; } 3>file 4>&3\\-", "status": 0, "stdout": "", "errors": false, "file": "X", "second": null},
  {"source": "target=3-; { emit X >&4; } 3>file 4>&$target", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "{ emit X >&4; } 3>file 4>&3\"-\"", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "{ : 4>&3-; emit Y >&3; record \"$?\"; } 3>file", "status": 0, "stdout": "<1>", "errors": true, "file": "", "second": null},
  {"source": "{ : 3>second 4>&3-; emit Y >&3; record \"$?\"; } 3>file", "status": 0, "stdout": "<0>", "errors": false, "file": "Y", "second": ""},
  {"source": "{ : 4>&3- 5>&99; emit Y >&3; record \"$?\"; } 3>file", "status": 0, "stdout": "<1>", "errors": true, "file": "", "second": null},
  {"source": "{ : 3>&3-; emit Y >&3; record \"$?\"; } 3>file", "status": 0, "stdout": "<0>", "errors": false, "file": "Y", "second": null},
  {"source": "{ emit X >&3; } 3>file 3>&3-", "status": 0, "stdout": "", "errors": false, "file": "X", "second": null},
  {"source": "{ : 3>&3- 5>&99; emit Y >&3; record \"$?\"; } 3>file", "status": 0, "stdout": "<0>", "errors": true, "file": "Y", "second": null},
  {"source": "{ : 4>&3-; } 3>file; record after", "status": 0, "stdout": "<after>", "errors": false, "file": "", "second": null},
  {"source": "{ : 4<&3-; read -r -n 1 -u 3 a; record \"$a\" \"$?\"; } 3<file", "status": 0, "stdout": "<><1>", "errors": true, "file": "abcdef", "second": null},
  {"source": "{ : 4>&3-; } 3>file 4>second; record after", "status": 0, "stdout": "<after>", "errors": false, "file": "", "second": ""},
  {"source": "{ : 4>&3-; emit Y >&3; record \"$?\"; } 3>file 4>second", "status": 0, "stdout": "<0>", "errors": false, "file": "Y", "second": ""},
  {"source": ": 99>&99-; record \"$?\"", "status": 0, "stdout": "<0>", "errors": false, "file": "abcdef", "second": null},
  {"source": ": 99>&99; record \"$?\"", "status": 0, "stdout": "<0>", "errors": false, "file": "abcdef", "second": null},
  {"source": "emit X >&-", "status": 1, "stdout": "", "errors": true, "file": "abcdef", "second": null},
  {"source": ": 4>&-foo; record \"$?\"", "status": 0, "stdout": "<0>", "errors": false, "file": "abcdef", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&03-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3x-", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3\\-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&\\3-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&\"3\"-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&'3'-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3\"\"-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3$empty-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3${empty}-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&$n-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&${n}-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3--", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3 -", "status": 2, "stdout": "", "errors": true, "file": "abcdef", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&0x3-", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&+3-", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&-3-", "status": 2, "stdout": "", "errors": true, "file": "abcdef", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3.0-", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&'3-'", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3\\x-", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&-", "status": 0, "stdout": "<0>", "errors": true, "file": "wrong", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&\"\"-", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&x-", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&\"-\"", "status": 0, "stdout": "<0>", "errors": true, "file": "wrong", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&\\-", "status": 1, "stdout": "", "errors": true, "file": "", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&$empty-", "status": 0, "stdout": "<0>", "errors": true, "file": "wrong", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&${empty}-", "status": 0, "stdout": "<0>", "errors": true, "file": "wrong", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3-\\\n", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&3\\\n-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&*-", "status": 0, "stdout": "<0>", "errors": true, "file": "wrong", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&{3,4}-", "status": 0, "stdout": "<0>", "errors": true, "file": "wrong", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&$(printf 3)-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": "empty=; n=3; { emit X >&4; emit wrong >&3; record \"$?\"; } 3>file 4>&${n:=3}-", "status": 0, "stdout": "<1>", "errors": true, "file": "X", "second": null},
  {"source": ": 3>&3- 3>file; record \"$?\"", "status": 0, "stdout": "<0>", "errors": false, "file": "", "second": null},
  {"source": "{ : 4>&3- 4>&-; emit Y >&3; record \"$?\"; } 3>file 4>second", "status": 0, "stdout": "<0>", "errors": false, "file": "Y", "second": ""},
  {"source": "{ : 4>&3- 3>&4; emit Y >&3; record \"$?\"; } 3>file", "status": 0, "stdout": "<1>", "errors": true, "file": "", "second": null},
  {"source": "f(){ : 4>&3-; }; { f; emit Y >&3; record \"$?\"; } 3>file", "status": 0, "stdout": "<1>", "errors": true, "file": "", "second": null},
  {"source": "{ : 4>&3-; emit X >&3; record \"$?\"; } 3>file 4>&3", "status": 0, "stdout": "<0>", "errors": false, "file": "X", "second": null},
  {"source": "{ : 4>&3-; emit X >&3; record \"$?\"; } 3>file 4>&-", "status": 0, "stdout": "<1>", "errors": true, "file": "", "second": null},
  {"source": "{ : 3>&3 4>&3-; emit Y >&3; record \"$?\"; } 3>file", "status": 0, "stdout": "<1>", "errors": true, "file": "", "second": null},
  {"source": "{ : 3>&3- 4>&3-; emit Y >&3; record \"$?\"; } 3>file", "status": 0, "stdout": "<1>", "errors": true, "file": "", "second": null},
  {"source": "{ : 4>&3- 3>&4; emit Y >&3; record \"$?\"; } 3>file 4>second", "status": 0, "stdout": "<0>", "errors": false, "file": "Y", "second": ""},
  {"source": "f(){ :; } 4>&\"3\"-; declare -f f", "status": 0, "stdout": "f () \n{ \n    :\n} 4>&\"3\"-\n", "errors": false, "file": "abcdef", "second": null},
  {"source": "f(){ :; } 4>&3\\-; declare -f f", "status": 0, "stdout": "f () \n{ \n    :\n} 4>&3\\-\n", "errors": false, "file": "abcdef", "second": null},
  {"source": "f(){ :; } 4>&$n-; declare -f f", "status": 0, "stdout": "f () \n{ \n    :\n} 4>&$n-\n", "errors": false, "file": "abcdef", "second": null},
  {"source": "{ : 4>&3-; : 5>&4-; emit Z >&5; record \"$?\"; } 3>file 4>second", "status": 0, "stdout": "<1>", "errors": true, "file": "", "second": ""},
  {"source": "{ : 4>&3- 5>&4-; emit Z >&3; record \"$?\"; } 3>file 4>second", "status": 0, "stdout": "<0>", "errors": false, "file": "Z", "second": ""}
];
for (const fixture of fixtures) test('descriptor moves restore recorded Bash behavior: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/file', new TextEncoder().encode('abcdef'));
  for (const path of ['/3', '/3-']) await writeFuseFile(fs, path, new Uint8Array());
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => {
      try { await context.stdout.write(new TextEncoder().encode(context.args.join(' '))); return { exitCode: 0 }; }
      catch (error) {
        if (!(error instanceof FsError) || error.code !== 'EBADF') throw error;
        await context.stderr.write(new TextEncoder().encode('emit: bad file descriptor\n')); return { exitCode: 1 };
      }
    } },
    { name: 'record', execute: async context => {
      await context.stdout.write(new TextEncoder().encode(context.args.map(value => '<' + value + '>').join(''))); return { exitCode: 0 };
    } },
    { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
  ]);
  try {
    if (fixture.status === 2) assert.throws(() => new DurableExecution(fixture.source, { fs, commands }), SyntaxError);
    else {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 1600 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
      assert.equal(Boolean(execution.result.stderr.length), fixture.errors); assert.equal(execution.files.size, 0);
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), fixture.file);
    if (fixture.second !== null) assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/second')), fixture.second);
    else await assert.rejects(statFusePath(fs, '/second'), { code: 'ENOENT' });
  } finally { await fs.destroy(); }
});
