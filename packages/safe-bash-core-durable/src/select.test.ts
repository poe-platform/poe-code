import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded noninteractive Bash 5.2 output; native commands are not run in tests.
const cases = [
  {
    "source": "select x in red blue; do printf \"x=%s reply=%s status=%s\\n\" \"$x\" \"$REPLY\" \"$?\"; break; done; printf \"done=%s\\n\" \"$?\"",
    "stdin": "2\n",
    "output": "x=blue reply=2 status=0\ndone=0\n",
    "stderr": "1) red\n2) blue\n#? ",
    "status": 0
  },
  {
    "source": "select x in red blue; do printf \"x=%s reply=%s\\n\" \"$x\" \"$REPLY\"; break; done; printf \"done=%s\\n\" \"$?\"",
    "stdin": "bad\n",
    "output": "x= reply=bad\ndone=0\n",
    "stderr": "1) red\n2) blue\n#? ",
    "status": 0
  },
  {
    "source": "select x in red blue; do printf \"x=%s reply=%s\\n\" \"$x\" \"$REPLY\"; break; done; printf \"done=%s\\n\" \"$?\"",
    "stdin": "\n1\n",
    "output": "x=red reply=1\ndone=0\n",
    "stderr": "1) red\n2) blue\n#? 1) red\n2) blue\n#? ",
    "status": 0
  },
  {
    "source": "select x in red blue; do :; done; printf \"done=%s x=%s reply=%s\\n\" \"$?\" \"${x-unset}\" \"${REPLY-unset}\"",
    "stdin": "",
    "output": "\ndone=1 x=unset reply=\n",
    "stderr": "1) red\n2) blue\n#? ",
    "status": 0
  },
  {
    "source": "select x in red blue; do printf \"x=%s reply=%s\\n\" \"$x\" \"$REPLY\"; done; printf \"done=%s x=%s reply=%s\\n\" \"$?\" \"$x\" \"$REPLY\"",
    "stdin": "2\n",
    "output": "x=blue reply=2\n\ndone=1 x=blue reply=\n",
    "stderr": "1) red\n2) blue\n#? #? ",
    "status": 0
  },
  {
    "source": "select x in; do printf BAD; done; printf \"done=%s x=%s reply=%s\\n\" \"$?\" \"${x-unset}\" \"${REPLY-unset}\"",
    "stdin": "2\n",
    "output": "done=0 x=unset reply=unset\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "PS3=\"choose> \"; select x in one two three four five six; do break; done",
    "stdin": "1\n",
    "output": "",
    "stderr": "1) one\n2) two\n3) three\n4) four\n5) five\n6) six\nchoose> ",
    "status": 0
  },
  {
    "source": "COLUMNS=15; PS3=\"choose> \"; select x in one two three four five six; do break; done",
    "stdin": "1\n",
    "output": "",
    "stderr": "1) one\n2) two\n3) three\n4) four\n5) five\n6) six\nchoose> ",
    "status": 0
  },
  {
    "source": "COLUMNS=80; PS3=\"choose> \"; select x in one two three four five six; do break; done",
    "stdin": "1\n",
    "output": "",
    "stderr": "1) one\n2) two\n3) three\n4) four\n5) five\n6) six\nchoose> ",
    "status": 0
  },
  {
    "source": "PS3=; select x in one two; do break; done",
    "stdin": "1\n",
    "output": "",
    "stderr": "1) one\n2) two\n",
    "status": 0
  },
  {
    "source": "PS3='$(printf SIDE)$x\\n'; select x in one two; do break; done",
    "stdin": "1\n",
    "output": "",
    "stderr": "1) one\n2) two\n$(printf SIDE)$x\\n",
    "status": 0
  },
  {
    "source": "select x in red blue; do printf \"x=%s reply=%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": " 02 \n",
    "output": "x=blue reply= 02 \n",
    "stderr": "1) red\n2) blue\n#? ",
    "status": 0
  },
  {
    "source": "select x in red blue; do printf \"x=%s reply=%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "+2\n",
    "output": "x=blue reply=+2\n",
    "stderr": "1) red\n2) blue\n#? ",
    "status": 0
  },
  {
    "source": "select x in red blue; do printf \"x=%s reply=%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "1",
    "output": "\n",
    "stderr": "1) red\n2) blue\n#? ",
    "status": 1
  },
  {
    "source": "select x in red blue; do printf \"x=%s reply=%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "1\\\n2\n",
    "output": "x= reply=12\n",
    "stderr": "1) red\n2) blue\n#? ",
    "status": 0
  },
  {
    "source": "set -- a \"b c\"; select x; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "2\n",
    "output": "b c:2\n",
    "stderr": "1) a\n2) b c\n#? ",
    "status": 0
  },
  {
    "source": "select x in \"\" \"a b\" \"a\\nb\"; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "1\n",
    "output": ":1\n",
    "stderr": "1) \n2) a b\n3) a\\nb\n#? ",
    "status": 0
  },
  {
    "source": "PS3=old; select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; PS3=new; done",
    "stdin": "1\n2\n",
    "output": "a:1\nb:2\n\n",
    "stderr": "1) a\n2) b\noldnewnew",
    "status": 1
  },
  {
    "source": "select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; REPLY=; done",
    "stdin": "1\n2\n",
    "output": "a:1\nb:2\n\n",
    "stderr": "1) a\n2) b\n#? 1) a\n2) b\n#? 1) a\n2) b\n#? ",
    "status": 1
  },
  {
    "source": "select REPLY in a b; do printf \"%s\\n\" \"$REPLY\"; break; done",
    "stdin": "2\n",
    "output": "b\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "readonly x=old; select x in a b; do printf \"body:%s\\n\" \"$x\"; break; done; printf \"done:%s\\n\" \"$?\"",
    "stdin": "2\n",
    "output": "done:1\n",
    "stderr": "1) a\n2) b\n#? /bin/bash: line 1: x: readonly variable\n",
    "status": 0
  },
  {
    "source": "readonly REPLY=old; select x in a b; do printf \"body:%s:%s\\n\" \"$x\" \"$REPLY\"; break; done; printf \"done:%s\\n\" \"$?\"",
    "stdin": "2\n",
    "output": "\ndone:1\n",
    "stderr": "1) a\n2) b\n#? /bin/bash: line 1: REPLY: readonly variable\n",
    "status": 0
  },
  {
    "source": "declare -i REPLY; select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "1+1\n",
    "output": "b:2\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "declare -n REPLY=dest; select x in a b; do printf \"%s:%s:%s\\n\" \"$x\" \"$REPLY\" \"$dest\"; break; done",
    "stdin": "2\n",
    "output": "b:2:2\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "declare -n x=dest; select x in a b; do printf \"%s:%s:%s\\n\" \"$x\" \"$REPLY\" \"${dest-unset}\"; break; done",
    "stdin": "2\n",
    "output": "b:2:b\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "declare -n x; select x in a b; do printf \"%s:%s:%s\\n\" \"$x\" \"$REPLY\" \"${!x}\"; break; done",
    "stdin": "2\n",
    "output": ":2:b\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "false; select x in a b; do printf \"%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"$x\"; break; done",
    "stdin": "1\n",
    "output": "1:1:a\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do false; done; printf \"%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\"",
    "stdin": "1\n",
    "output": "\n1:1\n",
    "stderr": "1) a\n2) b\n#? #? ",
    "status": 0
  },
  {
    "source": "for a in once twice; do select b in one two; do printf \"%s:%s\\n\" \"$a\" \"$b\"; break 2; done; done",
    "stdin": "2\n",
    "output": "once:two\n",
    "stderr": "1) one\n2) two\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do continue; done; printf \"%s\\n\" \"$?\"",
    "stdin": "1\n2\n",
    "output": "\n1\n",
    "stderr": "1) a\n2) b\n#? #? #? ",
    "status": 0
  },
  {
    "source": "f(){ select x in a b; do return 7; done; }; f; printf \"%s\\n\" \"$?\"",
    "stdin": "1\n",
    "output": "7\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "! select x in a b; do break; done; printf \"%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\"",
    "stdin": "2\n",
    "output": "1:0\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s\\n\" \"$x\"; break; done 2>&-",
    "stdin": "2\n",
    "output": "b\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "IFS=:; select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "2:\n",
    "output": ":2:\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "  \n",
    "output": ":  \n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "00000000000000000000000000002\n",
    "output": "b:00000000000000000000000000002\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "18446744073709551618\n",
    "output": ":18446744073709551618\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "0x2\n",
    "output": ":0x2\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "-1\n",
    "output": ":-1\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "2\u0000\n",
    "output": "b:2\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in {1..12}; do printf \"%s\\n\" \"$x\"; break; done",
    "stdin": "10\n",
    "output": "10\n",
    "stderr": "1) 1\t 3) 3\t 5) 5\t 7) 7\t 9) 9\t11) 11\n2) 2\t 4) 4\t 6) 6\t 8) 8\t10) 10\t12) 12\n#? ",
    "status": 0
  },
  {
    "source": "select x in \"$(printf a)\" b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "1\n",
    "output": "a:1\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "f(){ select x in a b; do break; done; }; declare -f f",
    "stdin": "",
    "output": "f () \n{ \n    select x in a b;\n    do\n        break;\n    done\n}\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "select x in a b; do :; done >&-; printf \"status:%s\\n\" \"$?\"",
    "stdin": "",
    "output": "status:1\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "REPLY=old; select x in a b; do :; done <&-; printf \"status:%s:%s\\n\" \"$?\" \"$REPLY\"",
    "stdin": "",
    "output": "\nstatus:1:old\n",
    "stderr": "1) a\n2) b\n#? /bin/bash: line 1: read error: 0: Bad file descriptor\n",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s\\n\" \"$x\"; break; done <<<2",
    "stdin": "",
    "output": "b\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s\\n\" \"$x\"; break; done <<EOF\n2\nEOF",
    "stdin": "",
    "output": "b\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s\\n\" \"$x\"; break; done | read line; printf \"%s\\n\" \"$?\"",
    "stdin": "2\n",
    "output": "0\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "printf \"2\\n\" | select x in a b; do printf \"%s\\n\" \"$x\"; break; done",
    "stdin": "",
    "output": "b\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s\\n\" \"$x\"; break; done & wait; printf \"%s\\n\" \"$?\"",
    "stdin": "2\n",
    "output": "\n0\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "declare -i REPLY; select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "\n1\n",
    "output": ":0\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "declare -i REPLY; select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "x=2\n",
    "output": "b:2\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "declare -i REPLY; select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "1/0\n",
    "output": "",
    "stderr": "1) a\n2) b\n#? /bin/bash: line 1: 1/0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "declare -i x; select x in 1+1 5; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "1\n",
    "output": "2:1\n",
    "stderr": "1) 1+1\n2) 5\n#? ",
    "status": 0
  },
  {
    "source": "declare -i x; select x in 1/0 5; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "1\n",
    "output": "",
    "stderr": "1) 1/0\n2) 5\n#? /bin/bash: line 1: 1/0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "declare -n REPLY=\"a[i++]\"; i=0; select x in red blue; do printf \"%s:%s:%s\\n\" \"$x\" \"${a[*]}\" \"$i\"; break; done",
    "stdin": "2\n",
    "output": "",
    "stderr": "1) red\n2) blue\n#? ",
    "status": 1
  },
  {
    "source": "declare -n x=\"a[i++]\"; i=0; select x in red blue; do printf \"%s:%s\\n\" \"${a[*]}\" \"$i\"; break; done",
    "stdin": "2\n",
    "output": "blue:1\n",
    "stderr": "1) red\n2) blue\n#? ",
    "status": 0
  },
  {
    "source": "readonly dest=old; declare -n x=dest; select x in red blue; do printf body; break; done; printf \"%s:%s\\n\" \"$?\" \"$dest\"",
    "stdin": "2\n",
    "output": "1:old\n",
    "stderr": "1) red\n2) blue\n#? /bin/bash: line 1: dest: readonly variable\n",
    "status": 0
  },
  {
    "source": "REPLY=(old); select x in a b; do printf \"%s:%s\\n\" \"$x\" \"${REPLY[*]}\"; break; done",
    "stdin": "2\n",
    "output": "b:2\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "declare -A REPLY=([0]=old); select x in a b; do printf \"%s:%s\\n\" \"$x\" \"${REPLY[*]}\"; break; done",
    "stdin": "2\n",
    "output": "b:2\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "set -e; select x in a b; do break; done; printf after",
    "stdin": "",
    "output": "\nafter",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "set -u; select x in a b; do printf \"%s\\n\" \"$x\"; break; done",
    "stdin": "bad\n",
    "output": "\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "\t+0002\r\n",
    "output": ":\t+0002\r\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  },
  {
    "source": "select x in a b; do printf \"%s:%s\\n\" \"$x\" \"$REPLY\"; break; done",
    "stdin": "\\2\n",
    "output": "b:2\n",
    "stderr": "1) a\n2) b\n#? ",
    "status": 0
  }
];
for (const entry of cases) test('select preserves menu, input and status across every checkpoint: ' + entry.source + ' / ' + JSON.stringify(entry.stdin), async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([
    createPrintfCommand(), { name: 'true', execute: () => ({ exitCode: 0 }) }, { name: 'false', execute: () => ({ exitCode: 1 }) },
  ]);
  let execution = new DurableExecution(entry.source, { fs, commands, stdin: entry.stdin, env: { LC_ALL: 'C', COLUMNS: '80' } });
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.output);
    assert.equal(new TextDecoder().decode(execution.result.stderr), entry.stderr.replaceAll('/bin/bash: line 1: ', ''));
  } finally { await fs.destroy(); }
});
