import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { getCommandArguments, mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

// Compact Bash recordings; no reference process runs in tests.
const fixtures = {
  "files": [
    ".hidden",
    ".other",
    "a",
    "b",
    "A",
    "a.txt",
    "b.txt",
    "a:b",
    "a\\:b",
    "dir/a",
    "dir/b",
    "dir/.hidden",
    "other/a",
    "other/b",
    ".dir/a"
  ],
  "cases": [
    {
      "name": "basic",
      "source": "GLOBIGNORE=a; printf \"<%s>\\n\" *; shopt -p dotglob; GLOBIGNORE=; printf \"empty:<%s>\\n\" *; shopt -p dotglob; unset GLOBIGNORE; printf \"unset:<%s>\\n\" *; shopt -p dotglob",
      "stdout": "<.dir>\n<.hidden>\n<.other>\n<A>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\nshopt -s dotglob\nempty:<.dir>\nempty:<.hidden>\nempty:<.other>\nempty:<A>\nempty:<a>\nempty:<a.txt>\nempty:<a:b>\nempty:<a\\:b>\nempty:<b>\nempty:<b.txt>\nempty:<dir>\nempty:<other>\nshopt -s dotglob\nunset:<A>\nunset:<a>\nunset:<a.txt>\nunset:<a:b>\nunset:<a\\:b>\nunset:<b>\nunset:<b.txt>\nunset:<dir>\nunset:<other>\nshopt -u dotglob\n",
      "stderr": "",
      "status": 1
    },
    {
      "name": "paths",
      "source": "GLOBIGNORE=a; printf \"base:<%s>\\n\" dir/*; GLOBIGNORE=dir/a; printf \"path:<%s>\\n\" dir/*; GLOBIGNORE=\"*/b\"; printf \"star:<%s>\\n\" */*",
      "stdout": "base:<dir/.hidden>\nbase:<dir/a>\nbase:<dir/b>\npath:<dir/.hidden>\npath:<dir/b>\nstar:<.dir/a>\nstar:<dir/.hidden>\nstar:<dir/a>\nstar:<other/a>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "empty patterns",
      "source": "GLOBIGNORE=:; printf \"colon:<%s>\\n\" *; shopt -u globskipdots; printf \"dots:<%s>\\n\" .*; GLOBIGNORE=\"a::b:\"; printf \"parts:<%s>\\n\" *",
      "stdout": "colon:<.dir>\ncolon:<.hidden>\ncolon:<.other>\ncolon:<A>\ncolon:<a>\ncolon:<a.txt>\ncolon:<a:b>\ncolon:<a\\:b>\ncolon:<b>\ncolon:<b.txt>\ncolon:<dir>\ncolon:<other>\ndots:<.dir>\ndots:<.hidden>\ndots:<.other>\nparts:<.dir>\nparts:<.hidden>\nparts:<.other>\nparts:<A>\nparts:<a.txt>\nparts:<a:b>\nparts:<a\\:b>\nparts:<b.txt>\nparts:<dir>\nparts:<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "escaped colons",
      "source": "GLOBIGNORE=\"a\\:b\"; printf \"escape:<%s>\\n\" *; GLOBIGNORE=\"[a:b]\"; printf \"bracket:<%s>\\n\" *",
      "stdout": "escape:<.dir>\nescape:<.hidden>\nescape:<.other>\nescape:<A>\nescape:<a>\nescape:<a.txt>\nescape:<a\\:b>\nescape:<b>\nescape:<b.txt>\nescape:<dir>\nescape:<other>\nbracket:<.dir>\nbracket:<.hidden>\nbracket:<.other>\nbracket:<A>\nbracket:<a.txt>\nbracket:<a:b>\nbracket:<a\\:b>\nbracket:<b.txt>\nbracket:<dir>\nbracket:<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "options",
      "source": "GLOBIGNORE=\"a*\"; shopt -s nocaseglob; printf \"case:<%s>\\n\" *; shopt -u dotglob; printf \"dots:<%s>\\n\" *; GLOBIGNORE=b; shopt -p dotglob",
      "stdout": "case:<.dir>\ncase:<.hidden>\ncase:<.other>\ncase:<b>\ncase:<b.txt>\ncase:<dir>\ncase:<other>\ndots:<b>\ndots:<b.txt>\ndots:<dir>\ndots:<other>\nshopt -s dotglob\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "extglob",
      "source": "shopt -s extglob\nGLOBIGNORE=\"@(a|b)\"; printf \"on:<%s>\\n\" *; shopt -u extglob; printf \"off:<%s>\\n\" *",
      "stdout": "on:<.dir>\non:<.hidden>\non:<.other>\non:<A>\non:<a.txt>\non:<a:b>\non:<a\\:b>\non:<b.txt>\non:<dir>\non:<other>\noff:<.dir>\noff:<.hidden>\noff:<.other>\noff:<A>\noff:<a>\noff:<a.txt>\noff:<a:b>\noff:<a\\:b>\noff:<b>\noff:<b.txt>\noff:<dir>\noff:<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "globstar",
      "source": "shopt -s globstar; GLOBIGNORE=\"dir:other/b\"; printf \"<%s>\\n\" **/*",
      "stdout": "<.dir>\n<.dir/a>\n<.hidden>\n<.other>\n<A>\n<a>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir/.hidden>\n<dir/a>\n<dir/b>\n<other>\n<other/a>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "no matches",
      "source": "GLOBIGNORE=\"*\"; printf \"default:<%s>\\n\" *; shopt -s nullglob; printf \"null:<%s>\\n\" *; shopt -s failglob; printf unreachable *",
      "stdout": "default:<*>\nnull:<>\n",
      "stderr": "no match: *\n",
      "status": 1
    },
    {
      "name": "local",
      "source": "GLOBIGNORE=a; shopt -u dotglob; f() { local GLOBIGNORE=b; shopt -p dotglob; printf \"in:<%s>\\n\" *; }; f; shopt -p dotglob; printf \"out:<%s>\\n\" *; unset GLOBIGNORE; f; shopt -p dotglob; printf \"out2:<%s>\\n\" *",
      "stdout": "shopt -s dotglob\nin:<.dir>\nin:<.hidden>\nin:<.other>\nin:<A>\nin:<a>\nin:<a.txt>\nin:<a:b>\nin:<a\\:b>\nin:<b.txt>\nin:<dir>\nin:<other>\nshopt -s dotglob\nout:<.dir>\nout:<.hidden>\nout:<.other>\nout:<A>\nout:<a.txt>\nout:<a:b>\nout:<a\\:b>\nout:<b>\nout:<b.txt>\nout:<dir>\nout:<other>\nshopt -s dotglob\nin:<.dir>\nin:<.hidden>\nin:<.other>\nin:<A>\nin:<a>\nin:<a.txt>\nin:<a:b>\nin:<a\\:b>\nin:<b.txt>\nin:<dir>\nin:<other>\nshopt -u dotglob\nout2:<A>\nout2:<a>\nout2:<a.txt>\nout2:<a:b>\nout2:<a\\:b>\nout2:<b>\nout2:<b.txt>\nout2:<dir>\nout2:<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "local unassigned",
      "source": "GLOBIGNORE=a; f() { local GLOBIGNORE; shopt -p dotglob; printf \"<%s>\\n\" *; }; f; shopt -p dotglob",
      "stdout": "shopt -u dotglob\n<A>\n<a>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\nshopt -s dotglob\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "prefix",
      "source": "GLOBIGNORE=a; GLOBIGNORE=b printf \"arg:<%s>\\n\" *; shopt -p dotglob; f(){ printf \"fun:<%s>\\n\" *; }; GLOBIGNORE=b f; printf \"after:<%s>\\n\" *; unset GLOBIGNORE; GLOBIGNORE=b :; shopt -p dotglob",
      "stdout": "arg:<.dir>\narg:<.hidden>\narg:<.other>\narg:<A>\narg:<a.txt>\narg:<a:b>\narg:<a\\:b>\narg:<b>\narg:<b.txt>\narg:<dir>\narg:<other>\nshopt -s dotglob\nfun:<.dir>\nfun:<.hidden>\nfun:<.other>\nfun:<A>\nfun:<a>\nfun:<a.txt>\nfun:<a:b>\nfun:<a\\:b>\nfun:<b.txt>\nfun:<dir>\nfun:<other>\nafter:<.dir>\nafter:<.hidden>\nafter:<.other>\nafter:<A>\nafter:<a.txt>\nafter:<a:b>\nafter:<a\\:b>\nafter:<b>\nafter:<b.txt>\nafter:<dir>\nafter:<other>\nshopt -u dotglob\n",
      "stderr": "",
      "status": 1
    },
    {
      "name": "arrays",
      "source": "GLOBIGNORE=(a b); shopt -p dotglob; printf \"array:<%s>\\n\" *; GLOBIGNORE[1]=c; shopt -u dotglob; GLOBIGNORE[1]=d; shopt -p dotglob; unset \"GLOBIGNORE[0]\"; shopt -p dotglob; printf \"zero:<%s>\\n\" *",
      "stdout": "shopt -s dotglob\narray:<.dir>\narray:<.hidden>\narray:<.other>\narray:<A>\narray:<a.txt>\narray:<a:b>\narray:<a\\:b>\narray:<b>\narray:<b.txt>\narray:<dir>\narray:<other>\nshopt -s dotglob\nshopt -u dotglob\nzero:<A>\nzero:<a>\nzero:<a.txt>\nzero:<a:b>\nzero:<a\\:b>\nzero:<b>\nzero:<b.txt>\nzero:<dir>\nzero:<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "nameref",
      "source": "p=a; declare -n GLOBIGNORE=p; shopt -p dotglob; printf \"ref:<%s>\\n\" *; p=b; printf \"change:<%s>\\n\" *; GLOBIGNORE=A; shopt -p dotglob; printf \"assign:<%s>\\n\" *",
      "stdout": "shopt -s dotglob\nref:<.dir>\nref:<.hidden>\nref:<.other>\nref:<A>\nref:<a.txt>\nref:<a:b>\nref:<a\\:b>\nref:<b>\nref:<b.txt>\nref:<dir>\nref:<other>\nchange:<.dir>\nchange:<.hidden>\nchange:<.other>\nchange:<A>\nchange:<a.txt>\nchange:<a:b>\nchange:<a\\:b>\nchange:<b>\nchange:<b.txt>\nchange:<dir>\nchange:<other>\nshopt -s dotglob\nassign:<.dir>\nassign:<.hidden>\nassign:<.other>\nassign:<A>\nassign:<a.txt>\nassign:<a:b>\nassign:<a\\:b>\nassign:<b>\nassign:<b.txt>\nassign:<dir>\nassign:<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "read",
      "source": "read GLOBIGNORE <<<a; shopt -p dotglob; printf \"<%s>\\n\" *",
      "stdout": "shopt -s dotglob\n<.dir>\n<.hidden>\n<.other>\n<A>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "unset absent",
      "source": "shopt -s dotglob; unset GLOBIGNORE; shopt -p dotglob; GLOBIGNORE=; shopt -p dotglob; unset GLOBIGNORE; shopt -p dotglob",
      "stdout": "shopt -u dotglob\nshopt -u dotglob\nshopt -u dotglob\n",
      "stderr": "",
      "status": 1
    },
    {
      "name": "bracket separators",
      "source": "GLOBIGNORE=\"[[:alpha:]]\"; printf \"class:<%s>\\n\" *; GLOBIGNORE=\"[a:b\"; printf \"open:<%s>\\n\" *; GLOBIGNORE=\"[]:b]\"; printf \"close:<%s>\\n\" *",
      "stdout": "class:<.dir>\nclass:<.hidden>\nclass:<.other>\nclass:<a.txt>\nclass:<a:b>\nclass:<a\\:b>\nclass:<b.txt>\nclass:<dir>\nclass:<other>\nopen:<.dir>\nopen:<.hidden>\nopen:<.other>\nopen:<A>\nopen:<a>\nopen:<a.txt>\nopen:<a:b>\nopen:<a\\:b>\nopen:<b>\nopen:<b.txt>\nopen:<dir>\nopen:<other>\nclose:<.dir>\nclose:<.hidden>\nclose:<.other>\nclose:<A>\nclose:<a>\nclose:<a.txt>\nclose:<a:b>\nclose:<a\\:b>\nclose:<b>\nclose:<b.txt>\nclose:<dir>\nclose:<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "group separators",
      "source": "shopt -s extglob; GLOBIGNORE=\"@(a:b|b)\"; printf \"<%s>\\n\" *",
      "stdout": "<.dir>\n<.hidden>\n<.other>\n<A>\n<a>\n<a.txt>\n<a\\:b>\n<b.txt>\n<dir>\n<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "dot paths",
      "source": "shopt -u globskipdots; GLOBIGNORE=a; printf \"<%s>\\n\" ./*/. ./*/.. ./*/.*",
      "stdout": "<./*/.>\n<./*/..>\n<./dir/.hidden>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "cached bulk writes",
      "source": "GLOBIGNORE=a; mapfile -t GLOBIGNORE <<<b; printf \"map:<%s>\\n\" *; read -a GLOBIGNORE <<<A; printf \"read:<%s>\\n\" *; declare GLOBIGNORE; printf \"refresh:<%s>\\n\" *",
      "stdout": "map:<.dir>\nmap:<.hidden>\nmap:<.other>\nmap:<A>\nmap:<a.txt>\nmap:<a:b>\nmap:<a\\:b>\nmap:<b>\nmap:<b.txt>\nmap:<dir>\nmap:<other>\nread:<.dir>\nread:<.hidden>\nread:<.other>\nread:<A>\nread:<a.txt>\nread:<a:b>\nread:<a\\:b>\nread:<b>\nread:<b.txt>\nread:<dir>\nread:<other>\nrefresh:<.dir>\nrefresh:<.hidden>\nrefresh:<.other>\nrefresh:<a>\nrefresh:<a.txt>\nrefresh:<a:b>\nrefresh:<a\\:b>\nrefresh:<b>\nrefresh:<b.txt>\nrefresh:<dir>\nrefresh:<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "same value",
      "source": "GLOBIGNORE=a; shopt -u dotglob; GLOBIGNORE=a; shopt -p dotglob; shopt -u dotglob; declare GLOBIGNORE; shopt -p dotglob",
      "stdout": "shopt -s dotglob\nshopt -s dotglob\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "declaration attributes",
      "source": "GLOBIGNORE=a; shopt -u dotglob; export GLOBIGNORE; shopt -p dotglob; readonly GLOBIGNORE; shopt -p dotglob",
      "stdout": "shopt -u dotglob\nshopt -u dotglob\n",
      "stderr": "",
      "status": 1
    },
    {
      "name": "remove reference attribute",
      "source": "p=a; declare -n GLOBIGNORE=p; shopt -u dotglob; declare +n GLOBIGNORE; shopt -p dotglob; printf \"<%s>\\n\" *",
      "stdout": "shopt -u dotglob\n<A>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "assign through reference",
      "source": "declare -n ref=GLOBIGNORE; ref=a; shopt -p dotglob; printf \"<%s>\\n\" *; unset ref; shopt -p dotglob",
      "stdout": "shopt -s dotglob\n<.dir>\n<.hidden>\n<.other>\n<A>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\nshopt -u dotglob\n",
      "stderr": "",
      "status": 1
    },
    {
      "name": "global beneath local",
      "source": "GLOBIGNORE=a; f(){ local GLOBIGNORE=b; shopt -u dotglob; declare -g GLOBIGNORE=A; shopt -p dotglob; printf \"in:<%s>\\n\" *; }; f; printf \"out:<%s>\\n\" *",
      "stdout": "shopt -s dotglob\nin:<.dir>\nin:<.hidden>\nin:<.other>\nin:<A>\nin:<a>\nin:<a.txt>\nin:<a:b>\nin:<a\\:b>\nin:<b.txt>\nin:<dir>\nin:<other>\nout:<.dir>\nout:<.hidden>\nout:<.other>\nout:<a>\nout:<a.txt>\nout:<a:b>\nout:<a\\:b>\nout:<b>\nout:<b.txt>\nout:<dir>\nout:<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "empty array",
      "source": "GLOBIGNORE=a; GLOBIGNORE=(); shopt -p dotglob; printf \"<%s>\\n\" *",
      "stdout": "shopt -u dotglob\n<A>\n<a>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "integer assignment",
      "source": "((GLOBIGNORE=2)); shopt -p dotglob; printf \"<%s>\\n\" *; shopt -u dotglob; ((GLOBIGNORE[1]=3)); shopt -p dotglob",
      "stdout": "shopt -s dotglob\n<.dir>\n<.hidden>\n<.other>\n<A>\n<a>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\nshopt -u dotglob\n",
      "stderr": "",
      "status": 1
    },
    {
      "name": "subshell scope",
      "source": "GLOBIGNORE=a; (GLOBIGNORE=b; printf \"in:<%s>\\n\" *); printf \"out:<%s>\\n\" *; value=$(GLOBIGNORE=b; printf \"<%s>\" *); printf \"%s\\n\" \"$value\"; printf \"out2:<%s>\\n\" *",
      "stdout": "in:<.dir>\nin:<.hidden>\nin:<.other>\nin:<A>\nin:<a>\nin:<a.txt>\nin:<a:b>\nin:<a\\:b>\nin:<b.txt>\nin:<dir>\nin:<other>\nout:<.dir>\nout:<.hidden>\nout:<.other>\nout:<A>\nout:<a.txt>\nout:<a:b>\nout:<a\\:b>\nout:<b>\nout:<b.txt>\nout:<dir>\nout:<other>\n<.dir><.hidden><.other><A><a><a.txt><a:b><a\\:b><b.txt><dir><other>\nout2:<.dir>\nout2:<.hidden>\nout2:<.other>\nout2:<A>\nout2:<a.txt>\nout2:<a:b>\nout2:<a\\:b>\nout2:<b>\nout2:<b.txt>\nout2:<dir>\nout2:<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "subscript read",
      "source": "read \"GLOBIGNORE[0]\" <<<a; shopt -p dotglob; printf \"<%s>\\n\" *",
      "stdout": "shopt -u dotglob\n<A>\n<a>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "for assignment",
      "source": "for GLOBIGNORE in a b; do printf \"<%s>\\n\" *; done",
      "stdout": "<.dir>\n<.hidden>\n<.other>\n<A>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\n<.dir>\n<.hidden>\n<.other>\n<A>\n<a>\n<a.txt>\n<a:b>\n<a\\:b>\n<b.txt>\n<dir>\n<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "array declaration",
      "source": "declare -a GLOBIGNORE=(a b); printf \"<%s>\\n\" *; declare -g GLOBIGNORE=(); shopt -p dotglob",
      "stdout": "<.dir>\n<.hidden>\n<.other>\n<A>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\nshopt -u dotglob\n",
      "stderr": "",
      "status": 1
    },
    {
      "name": "parameter assignment",
      "source": ": \"${GLOBIGNORE:=a}\"; printf \"<%s>\\n\" *",
      "stdout": "<.dir>\n<.hidden>\n<.other>\n<A>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "temporary source",
      "source": "GLOBIGNORE=a; GLOBIGNORE=b eval 'printf \"in:<%s>\\n\" *'; printf \"out:<%s>\\n\" *",
      "stdout": "in:<.dir>\nin:<.hidden>\nin:<.other>\nin:<A>\nin:<a>\nin:<a.txt>\nin:<a:b>\nin:<a\\:b>\nin:<b.txt>\nin:<dir>\nin:<other>\nout:<.dir>\nout:<.hidden>\nout:<.other>\nout:<A>\nout:<a.txt>\nout:<a:b>\nout:<a\\:b>\nout:<b>\nout:<b.txt>\nout:<dir>\nout:<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "failed readonly assignment",
      "source": "GLOBIGNORE=a; readonly GLOBIGNORE; shopt -u dotglob; GLOBIGNORE=b; printf never",
      "stdout": "",
      "stderr": "GLOBIGNORE: readonly variable\n",
      "status": 1
    },
    {
      "name": "reference locals restoration",
      "source": "p=a; declare -n GLOBIGNORE=p; f(){ local GLOBIGNORE=p; local p=b; printf \"in:<%s>\\n\" *; }; f; printf \"out:<%s>\\n\" *",
      "stdout": "in:<.dir>\nin:<.hidden>\nin:<.other>\nin:<A>\nin:<a>\nin:<a.txt>\nin:<a:b>\nin:<a\\:b>\nin:<b>\nin:<b.txt>\nin:<dir>\nin:<other>\nout:<.dir>\nout:<.hidden>\nout:<.other>\nout:<A>\nout:<a.txt>\nout:<a:b>\nout:<a\\:b>\nout:<b>\nout:<b.txt>\nout:<dir>\nout:<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "array reference binding",
      "source": "arr=(a b); i=0; declare -n GLOBIGNORE=\"arr[i++]\"; printf \"i=%s\\n\" \"$i\"; printf \"<%s>\\n\" *; printf \"i=%s\\n\" \"$i\"",
      "stdout": "i=0\n<A>\n<a>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\ni=0\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "wait assignment cache",
      "source": "GLOBIGNORE=a; shopt -u dotglob; { :; } & wait -p GLOBIGNORE \"$!\"; shopt -p dotglob; printf \"<%s>\\n\" *",
      "stdout": "shopt -u dotglob\n<A>\n<a>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "wait array cache",
      "source": "GLOBIGNORE=(a); shopt -u dotglob; { :; } & wait -p \"GLOBIGNORE[0]\" \"$!\"; shopt -p dotglob; printf \"<%s>\\n\" *",
      "stdout": "shopt -u dotglob\n<A>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "getopts assignment cache",
      "source": "GLOBIGNORE=a; shopt -u dotglob; getopts b GLOBIGNORE -b; shopt -p dotglob; printf \"<%s>\\n\" *",
      "stdout": "shopt -u dotglob\n<A>\n<a.txt>\n<a:b>\n<a\\:b>\n<b>\n<b.txt>\n<dir>\n<other>\n",
      "stderr": "",
      "status": 0
    },
    {
      "name": "trailing dot directories",
      "source": "GLOBIGNORE=:; shopt -u globskipdots; printf \"<%s>\\n\" */.// */..// . .. ./dir/. ./dir/..",
      "stdout": "<.dir/./>\n<dir/./>\n<other/./>\n<.dir/../>\n<dir/../>\n<other/../>\n<.>\n<..>\n<./dir/.>\n<./dir/..>\n",
      "stderr": "",
      "status": 0
    }
  ]
};

for (const fixture of fixtures.cases) for (const restore of [false, true]) test(`GLOBIGNORE ${fixture.name} (restore=${restore})`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  await mkdirFusePath(fs, '/work');
  for (const directory of ['dir', 'other', '.dir']) await mkdirFusePath(fs, '/work/' + directory);
  for (const name of fixtures.files) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
  let execution = new DurableExecution(fixture.source, { fs, commands, cwd: '/work', env: { LC_ALL: 'C' } });
  try {
    for (let count = 0; count < 3000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});

for (const boundary of ['glob-enter', 'before-glob-directory', 'after-glob-directory', 'glob-leave']) test(`GLOBIGNORE retains selection across a signal at ${boundary}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/work');
  for (const name of ['a', 'b', '.hidden']) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "GLOBIGNORE=b" USR1; GLOBIGNORE=a; record *; record *';
  let execution = new DurableExecution(source, { fs, commands, cwd: '/work' }), sent = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === boundary) { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(sent, true);
    assert.deepEqual(rows, [['.hidden', 'b'], ['.hidden', 'a']]);
  } finally { await fs.destroy(); }
});

test('GLOBIGNORE preserves raw ignore patterns and directory entries', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  await mkdirFusePath(fs, '/work');
  const names = [[255], [254], [195, 169], [233]];
  for (let index = 0; index < names.length; index++) await writeFuseFile(fs, '/work/' + index, new Uint8Array());
  const readdir = fs.readdir.bind(fs);
  fs.readdir = async (...args) => {
    const page = await readdir(...args);
    return { ...page, entries: page.entries.map(entry => ({ ...entry, name: new Uint8Array(names[Number(new TextDecoder().decode(entry.name))]!) })) };
  };
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = "GLOBIGNORE=$'\\xff:é'; LC_ALL=C; record *; LC_ALL=C.UTF-8; record *";
  let execution = new DurableExecution(source, { fs, commands, cwd: '/work' });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [[[233], [254]], [[233], [254]]]);
  } finally { await fs.destroy(); }
});

test('inherited GLOBIGNORE remains inactive until a shell assignment', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/work');
  for (const name of ['a', 'b', '.hidden']) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record *; GLOBIGNORE=$GLOBIGNORE; record *';
  let execution = new DurableExecution(source, { fs, commands, cwd: '/work', env: { GLOBIGNORE: 'a' } });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, env: { GLOBIGNORE: 'b' }, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['a', 'b'], ['.hidden', 'b']]);
  } finally { await fs.destroy(); }
});

test('GLOBIGNORE snapshot validation rejects malformed environment and selected patterns', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'GLOBIGNORE=a; : *';
  let execution = new DurableExecution(source, { fs, commands }), checked = false;
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), snapshot = execution.snapshot();
      if (event.kind === 'glob-enter') {
        checked = true;
        for (const invalid of [null, 'a', [false], [[256]], [{}]]) for (const target of ['environment', 'frame']) {
          const candidate = JSON.parse(snapshot);
          if (target === 'environment') candidate.globignore = invalid;
          else candidate.frames.at(-1).ignore = invalid;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(candidate), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), TypeError);
        }
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(checked, true); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});

test('GLOBIGNORE matching work remains bounded across restores', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await mkdirFusePath(fs, '/work');
  for (const name of ['aaaaaaaa', 'aaaaaaab']) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
  const source = 'shopt -s extglob; GLOBIGNORE="+(@(a|aa))"; : *';
  let execution = new DurableExecution(source, { fs, commands, cwd: '/work', limits: { maxPatternSteps: 500 } });
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, limits: { maxPatternSteps: 100000 }, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
    }, /Pattern work limit/);
  } finally { await fs.destroy(); }
});
