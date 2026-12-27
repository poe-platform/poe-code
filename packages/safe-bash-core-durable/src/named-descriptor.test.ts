import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, statFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

const fixtures = [
  {
    "source": ": {fd}>file; record \"$fd\"; emit X >&\"$fd\"; : {fd}>&-; record \"$fd\"; emit Y >&\"$fd\"; record \"$?\"",
    "status": 0,
    "stdout": "<10><10><0>",
    "stderr": "",
    "file": "XY",
    "second": null
  },
  {
    "source": "{ emit X >&\"$fd\"; } {fd}>file; record \"$fd\"; emit Y >&\"$fd\"; record \"$?\"",
    "status": 0,
    "stdout": "<10><0>",
    "stderr": "",
    "file": "XY",
    "second": null
  },
  {
    "source": ": {fd}>file {other}>second; record \"$fd\" \"$other\"; emit A >&\"$fd\"; emit B >&\"$other\"",
    "status": 0,
    "stdout": "<10><11>",
    "stderr": "",
    "file": "A",
    "second": "B"
  },
  {
    "source": ": 10>second {fd}>file; record \"$fd\"; emit X >&\"$fd\"",
    "status": 0,
    "stdout": "<11>",
    "stderr": "",
    "file": "X",
    "second": ""
  },
  {
    "source": "fd=3; : {fd}>file; record \"$fd\"",
    "status": 0,
    "stdout": "<10>",
    "stderr": "",
    "file": "",
    "second": null
  },
  {
    "source": ": {fd}<file; read -r -n 1 -u \"$fd\" x; record \"$fd\" \"$x\"",
    "status": 0,
    "stdout": "<10><a>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": ": {fd}<>file; read -r -n 1 -u \"$fd\" x; emit XY >&\"$fd\"; record \"$fd\" \"$x\"",
    "status": 0,
    "stdout": "<10><a>",
    "stderr": "",
    "file": "aXYdef",
    "second": null
  },
  {
    "source": ": {fd}>&1; record \"$fd\"; emit X >&\"$fd\"",
    "status": 0,
    "stdout": "<10>X",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": ": {fd}>&99; record \"$?\" \"${fd-unset}\"",
    "status": 0,
    "stdout": "<1><unset>",
    "stderr": "bash: redirection error: cannot duplicate fd: Bad file descriptor\nbash: line 1: 99: Bad file descriptor\n",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "fd=99; : {fd}>&-; record \"$?\" \"$fd\"",
    "status": 0,
    "stdout": "<0><99>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "unset fd; : {fd}>&-; record \"$?\" \"${fd-unset}\"",
    "status": 0,
    "stdout": "<1><unset>",
    "stderr": "bash: line 1: fd: ambiguous redirect\n",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "fd=text; : {fd}>&-; record \"$?\" \"$fd\"",
    "status": 0,
    "stdout": "<0><text>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "fd=1; : {fd}>&-; emit X; record \"$?\"",
    "status": 0,
    "stdout": "X<0>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "f(){ local fd=old; : {fd}>file; record \"$fd\"; }; f; record \"${fd-unset}\"; emit X >&10",
    "status": 0,
    "stdout": "<10><unset>",
    "stderr": "",
    "file": "X",
    "second": null
  },
  {
    "source": "( : {fd}>file; record \"$fd\"; emit X >&\"$fd\"; ); record \"${fd-unset}\"; emit Y >&10; record \"$?\"",
    "status": 0,
    "stdout": "<10><unset><1>",
    "stderr": "bash: line 1: 10: Bad file descriptor\n",
    "file": "X",
    "second": null
  },
  {
    "source": "shopt -s varredir_close; : {fd}>file; record \"$fd\"; emit X >&\"$fd\"; record \"$?\"",
    "status": 0,
    "stdout": "<10><1>",
    "stderr": "bash: line 1: \"$fd\": Bad file descriptor\n",
    "file": "",
    "second": null
  },
  {
    "source": "shopt -s varredir_close; { emit X >&\"$fd\"; } {fd}>file; record \"$fd\"; emit Y >&\"$fd\"; record \"$?\"",
    "status": 0,
    "stdout": "<10><1>",
    "stderr": "bash: line 1: \"$fd\": Bad file descriptor\n",
    "file": "X",
    "second": null
  },
  {
    "source": ": {fd}>missing/path; record \"$?\" \"${fd-unset}\"",
    "status": 0,
    "stdout": "<1><unset>",
    "stderr": "bash: line 1: missing/path: No such file or directory\n",
    "file": "abcdef",
    "second": null
  },
  {
    "source": ": {fd}>file; : {fd}>second; record \"$fd\"; emit X >&10; emit Y >&\"$fd\"",
    "status": 0,
    "stdout": "<11>",
    "stderr": "",
    "file": "X",
    "second": "Y"
  },
  {
    "source": "{var}=x; record \"$?\"",
    "status": 0,
    "stdout": "<127>",
    "stderr": "bash: line 1: {var}=x: command not found\n",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "{ : {saved}>&3; } 3>file; emit X >&\"$saved\"; record \"$saved\" \"$?\"",
    "status": 0,
    "stdout": "<10><0>",
    "stderr": "",
    "file": "X",
    "second": null
  },
  {
    "source": "record '{fd}' >file; record \"${fd-unset}\"",
    "status": 0,
    "stdout": "<unset>",
    "stderr": "",
    "file": "<{fd}>",
    "second": null
  },
  {
    "source": "record {fd} >file; record \"${fd-unset}\"",
    "status": 0,
    "stdout": "<unset>",
    "stderr": "",
    "file": "<{fd}>",
    "second": null
  },
  {
    "source": "record \\{fd\\}>file; record \"${fd-unset}\"",
    "status": 0,
    "stdout": "<unset>",
    "stderr": "",
    "file": "<{fd}>",
    "second": null
  },
  {
    "source": "record {fd}1>file; record \"${fd-unset}\"",
    "status": 0,
    "stdout": "<unset>",
    "stderr": "",
    "file": "<{fd}1>",
    "second": null
  },
  {
    "source": ": {a}>file; : 10>second {b}>file; record \"$a\" \"$b\"",
    "status": 0,
    "stdout": "<10><12>",
    "stderr": "",
    "file": "",
    "second": ""
  },
  {
    "source": ": {a}>file; { : {b}>second; record \"$b\"; } 10>&1; emit X >&\"$a\"",
    "status": 0,
    "stdout": "<12>",
    "stderr": "",
    "file": "X",
    "second": ""
  },
  {
    "source": ": {fd}>&file; record \"$?\" \"${fd-unset}\"",
    "status": 0,
    "stdout": "<1><unset>",
    "stderr": "bash: line 1: fd: ambiguous redirect\n",
    "file": "abcdef",
    "second": null
  },
  {
    "source": ": {fd}>&1-; record \"$?\" \"$fd\" >&2; emit X >&\"$fd\"",
    "status": 0,
    "stdout": "X",
    "stderr": "<0><10>",
    "file": "abcdef",
    "second": null
  },
  {
    "source": ": {fd}<<<hello; read -u \"$fd\" line; record \"$fd\" \"$line\"",
    "status": 0,
    "stdout": "<10><hello>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": ": {fd}<<END\nhello\nEND\nread -u \"$fd\" line; record \"$fd\" \"$line\"",
    "status": 0,
    "stdout": "<10><hello>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "f(){ : {fd}>file; }; declare -f f; f; record \"$fd\"",
    "status": 0,
    "stdout": "f () \n{ \n    : {fd}> file\n}\n<10>",
    "stderr": "",
    "file": "",
    "second": null
  },
  {
    "source": "fd=old; fd=temp : {fd}>file; record \"$fd\"; emit X >&10",
    "status": 0,
    "stdout": "<10>",
    "stderr": "",
    "file": "X",
    "second": null
  },
  {
    "source": "declare -a fd=(old); : {fd}>file; record \"${fd[0]}\"",
    "status": 0,
    "stdout": "<10>",
    "stderr": "",
    "file": "",
    "second": null
  },
  {
    "source": "declare -A fd=([key]=old); : {fd}>file; record \"${fd[0]}\" \"${fd[key]}\"",
    "status": 0,
    "stdout": "<10><old>",
    "stderr": "",
    "file": "",
    "second": null
  },
  {
    "source": "shopt -s varredir_close; (shopt -u varredir_close; : {fd}>file; emit X >&\"$fd\"); : {fd}>second; emit Y >&\"$fd\"; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "bash: line 1: \"$fd\": Bad file descriptor\n",
    "file": "X",
    "second": ""
  },
  {
    "source": ": {fd}>file; { emit A >&\"$fd\"; : {fd}>&-; emit B >&\"$fd\"; }",
    "status": 0,
    "stdout": "",
    "stderr": "",
    "file": "AB",
    "second": null
  },
  {
    "source": ": {fd}>file; : {saved}>&\"$fd\"; emit A >&\"$saved\"; emit B >&\"$fd\"",
    "status": 0,
    "stdout": "",
    "stderr": "",
    "file": "AB",
    "second": null
  },
  {
    "source": "set -e; trap 'emit X >&\"$fd\"' EXIT; : {fd}>file; false",
    "status": 1,
    "stdout": "",
    "stderr": "",
    "file": "X",
    "second": null
  },
  {
    "source": ": {fd}>file; trap 'emit X >&\"$fd\"' EXIT",
    "status": 0,
    "stdout": "",
    "stderr": "",
    "file": "X",
    "second": null
  },
  {
    "source": "for i in 1 2; do (: {fd}>file; emit X >&\"$fd\"); done",
    "status": 0,
    "stdout": "",
    "stderr": "",
    "file": "X",
    "second": null
  },
  {
    "source": "fd=text; : {fd}<&-; record \"$?\"",
    "status": 0,
    "stdout": "<0>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "fd=-1; : {fd}<&-; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "bash: line 1: fd: ambiguous redirect\n",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "fd=\" 1\"; : {fd}>&-; record \"$?\"",
    "status": 0,
    "stdout": "<0>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "fd=1text; : {fd}>&-; record \"$?\"",
    "status": 0,
    "stdout": "<0>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "fd=999999999999999999999999999; : {fd}>&-; record \"$?\"",
    "status": 0,
    "stdout": "<0>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "fd=; : {fd}>&-; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "bash: line 1: fd: ambiguous redirect\n",
    "file": "abcdef",
    "second": null
  },
  {
    "source": ": {fd}>>file; emit X >&\"$fd\"",
    "status": 0,
    "stdout": "",
    "stderr": "",
    "file": "abcdefX",
    "second": null
  },
  {
    "source": ": {fd}<file; : {copy}<&\"$fd\"; read -n 2 -u \"$copy\" x; read -n 2 -u \"$fd\" y; record \"$x\" \"$y\"",
    "status": 0,
    "stdout": "<ab><cd>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "(: {fd}>file; emit X >&\"$fd\"; exit); record \"${fd-unset}\"",
    "status": 0,
    "stdout": "<unset>",
    "stderr": "",
    "file": "X",
    "second": null
  },
  {
    "source": "record $( : {fd}>file; emit X >&\"$fd\"; emit Y ); record \"${fd-unset}\"",
    "status": 0,
    "stdout": "<Y><unset>",
    "stderr": "",
    "file": "X",
    "second": null
  },
  {
    "source": "{ : {fd}>second; record \"$fd\" >&2; } >file",
    "status": 0,
    "stdout": "",
    "stderr": "<11>",
    "file": "",
    "second": ""
  },
  {
    "source": ": 3>file 4>file 5>file 6>file 7>file 8>file 9>file {fd}>second; record \"$fd\"",
    "status": 0,
    "stdout": "<11>",
    "stderr": "",
    "file": "",
    "second": ""
  },
  {
    "source": ": {fd}>&1-; emit X; emit Y >&\"$fd\"",
    "status": 0,
    "stdout": "XY",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "{ emit X >&10; } >file",
    "status": 0,
    "stdout": "X",
    "stderr": "",
    "file": "",
    "second": null
  },
  {
    "source": "{ : {saved}>&10; } >file; emit X >&\"$saved\"; record \"$saved\"",
    "status": 0,
    "stdout": "X<11>",
    "stderr": "",
    "file": "",
    "second": null
  },
  {
    "source": "{ : {fd}>second; record \"$fd\" >&2; } >file >file",
    "status": 0,
    "stdout": "",
    "stderr": "<12>",
    "file": "",
    "second": ""
  },
  {
    "source": ": {a}>file; : {b}>&\"$a\"; { : {c}>second; record \"$c\" >&2; } >&\"$b\"",
    "status": 0,
    "stdout": "",
    "stderr": "<13>",
    "file": "",
    "second": ""
  },
  {
    "source": "fd=1text; { emit X; } {fd}>&-; record \"$?\"",
    "status": 0,
    "stdout": "X<0>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "fd=\" 1\"; { emit X; } {fd}>&-; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "environment: line 1: printf: write error: Bad file descriptor\n",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "fd=4294967297; { emit X; } {fd}>&-; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "environment: line 1: printf: write error: Bad file descriptor\n",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "fd=999999999999999999999999999; { emit X; } {fd}>&-; record \"$?\"",
    "status": 0,
    "stdout": "X<0>",
    "stderr": "",
    "file": "abcdef",
    "second": null
  },
  {
    "source": ": {fd[0]}>file; record \"${fd[0]}\"",
    "status": 0,
    "stdout": "<10>",
    "stderr": "",
    "file": "",
    "second": null
  },
  {
    "source": ": {fd}>file 10>&- {second}>second; record \"$fd\" \"$second\"; emit X >&\"$fd\"",
    "status": 0,
    "stdout": "<10><10>",
    "stderr": "",
    "file": "X",
    "second": ""
  },
  {
    "source": ": >file 10>&- >second; record \"$?\"",
    "status": 0,
    "stdout": "<0>",
    "stderr": "",
    "file": "",
    "second": ""
  },
  {
    "source": "{ : {fd}>second; emit X >&10; } >file 10>&1; record \"$fd\"",
    "status": 0,
    "stdout": "<12>",
    "stderr": "",
    "file": "X",
    "second": ""
  },
  {
    "source": "{ : {fd}>second; emit X >&10; } >file 10>&-; record \"$fd\"",
    "status": 0,
    "stdout": "<10>",
    "stderr": "",
    "file": "",
    "second": "X"
  },
  {
    "source": ": {fd}>&3- 3>file; record \"$?\" \"${fd-unset}\"",
    "status": 0,
    "stdout": "<1><unset>",
    "stderr": "bash: redirection error: cannot duplicate fd: Bad file descriptor\nbash: line 1: 3: Bad file descriptor\n",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "shopt -s varredir_close; { : {saved}>&3; emit X >&\"$saved\"; } 3>file; emit Y >&\"$saved\"; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "bash: line 1: \"$saved\": Bad file descriptor\nbash: line 1: \"$saved\": Bad file descriptor\n",
    "file": "",
    "second": null
  },
  {
    "source": ": {fd}>file; { : {saved}>&\"$fd\"; } 10>second; emit X >&\"$saved\"; emit Y >&\"$fd\"",
    "status": 0,
    "stdout": "",
    "stderr": "",
    "file": "Y",
    "second": "X"
  },
  {
    "source": "set -e; trap 'emit X >&\"$fd\"' EXIT; : {fd}>file >missing/path",
    "status": 1,
    "stdout": "",
    "stderr": "bash: line 1: missing/path: No such file or directory\n",
    "file": "X",
    "second": null
  },
  {
    "source": "shopt -s varredir_close; : {fd}>&1-; emit X; emit Y >&\"$fd\"; record \"$?\"",
    "status": 0,
    "stdout": "X<1>",
    "stderr": "bash: line 1: \"$fd\": Bad file descriptor\n",
    "file": "abcdef",
    "second": null
  },
  {
    "source": "i=2; : {fd[i++]}>file; record \"$i\" \"${fd[2]}\"; emit X >&\"${fd[2]}\"",
    "status": 0,
    "stdout": "<3><10>",
    "stderr": "",
    "file": "X",
    "second": null
  },
  {
    "source": "declare -A fd; key=out; : {fd[$key]}>file; record \"${fd[out]}\"; emit X >&\"${fd[out]}\"",
    "status": 0,
    "stdout": "<10>",
    "stderr": "",
    "file": "X",
    "second": null
  },
  {
    "source": "i=0; : {fd[i++]}>file; : {fd[0]}>&-; emit X >&\"${fd[0]}\"; record \"$i\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "",
    "file": "X",
    "second": null
  },
  {
    "source": ": {fd[-1]}>file; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "bash: line 1: fd[-1]: bad array subscript\nbash: line 1: fd[-1]: cannot assign fd to variable\n",
    "file": "",
    "second": null
  },
  {
    "source": "declare -A fd; key=; : {fd[$key]}>file; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "bash: line 1: fd[$key]: bad array subscript\nbash: line 1: fd[$key]: cannot assign fd to variable\n",
    "file": "",
    "second": null
  },
  {
    "source": "index(){ emit 2; }; : {fd[$(index)]}>file; record \"${fd[2]}\"",
    "status": 0,
    "stdout": "<10>",
    "stderr": "",
    "file": "",
    "second": null
  },
  {
    "source": ": {fd[2]}>file; : {fd[missing]}>&-; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "stderr": "bash: line 1: fd[missing]: ambiguous redirect\n",
    "file": "",
    "second": null
  },
  {
    "source": ": {fd[1/0]}>file; record wrong",
    "status": 1,
    "stdout": "",
    "stderr": "bash: line 1: 1/0: division by 0 (error token is \"0\")\n",
    "file": "",
    "second": null
  },
  {
    "source": ": {fd[\"2\"]}>file; record \"${fd[2]}\"",
    "status": 0,
    "stdout": "<10>",
    "stderr": "",
    "file": "",
    "second": null
  }
];
for (const fixture of fixtures) test('named descriptors restore recorded Bash behavior: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/file', new TextEncoder().encode('abcdef'));
  const commands = new CommandRegistry([
    { name: 'false', execute: () => ({ exitCode: 1 }) },
    { name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.map(arg => '<' + arg + '>').join(''))); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => {
      try { await context.stdout.write(new TextEncoder().encode(context.args.join(''))); return { exitCode: 0 }; }
      catch { await context.stderr.write(new TextEncoder().encode('write error\n')); return { exitCode: 1 }; }
    } },
  ]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(Boolean(execution.result.stderr.length), Boolean(fixture.stderr));
    for (const path of ['file', 'second'] as const) {
      if (fixture[path] === null) await assert.rejects(statFusePath(fs, '/' + path), { code: 'ENOENT' });
      else assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/' + path)), fixture[path]);
    }
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
