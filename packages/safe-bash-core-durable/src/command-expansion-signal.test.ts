import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash timing, except mixed argument/subscript substitutions: Bash 5.2
// loses their pending trap while reparsing. Durability requires retaining it
// through the builtin and applying it once to the completed state.
const cases = [
  {
    "name": "printf -v 'a[$(kill -USR1 $$; printf 0)]' %s 7",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; printf -v 'a[$(kill -USR1 $$; printf 0)]' %s 7; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:1:old final:0:7:old\n",
    "stderr": ""
  },
  {
    "name": "declare 'a[$(kill -USR1 $$; printf 0)]=7'",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; declare 'a[$(kill -USR1 $$; printf 0)]=7'; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:1:old final:0:7:old\n",
    "stderr": ""
  },
  {
    "name": "let 'a[$(kill -USR1 $$; printf 0)]=7'",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; let 'a[$(kill -USR1 $$; printf 0)]=7'; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:1:old final:0:7:old\n",
    "stderr": ""
  },
  {
    "name": "printf -v x %s \"$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; printf -v x %s \"$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:1:old final:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "declare x=\"$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; declare x=\"$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:1:old final:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "export x=\"$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; export x=\"$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:1:old final:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "readonly x=\"$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; readonly x=\"$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:1:old final:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "let \"x=$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; let \"x=$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:1:old final:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "f \"$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; f \"$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:1:7 final:9:1:old\n",
    "stderr": ""
  },
  {
    "name": "x=$(kill -USR1 $$; printf 7) f",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; x=$(kill -USR1 $$; printf 7) f; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:1: final:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "read \"$(kill -USR1 $$; printf x)\" <<< 7",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; read \"$(kill -USR1 $$; printf x)\" <<< 7; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:1:old final:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "x=$(kill -USR1 $$; printf 7) read x <<< 8",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; x=$(kill -USR1 $$; printf 7) read x <<< 8; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:1:old final:0:1:old\n",
    "stderr": ""
  },
  {
    "name": ": \"$((a[$(kill -USR1 $$; printf 0)]=7))\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; : \"$((a[$(kill -USR1 $$; printf 0)]=7))\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:7:old final:0:7:old\n",
    "stderr": ""
  },
  {
    "name": "printf -v x %s \"$((a[$(kill -USR1 $$; printf 0)]=7))\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; printf -v x %s \"$((a[$(kill -USR1 $$; printf 0)]=7))\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:7:old final:7:7:old\n",
    "stderr": ""
  },
  {
    "name": "eval \"x=$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; eval \"x=$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:1:old final:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "x=$(kill -USR1 $$; printf 7) eval :",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; x=$(kill -USR1 $$; printf 7) eval :; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:1:old final:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "set -- \"$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; set -- \"$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:1:7 final:0:1:7\n",
    "stderr": ""
  },
  {
    "name": "shift \"$(kill -USR1 $$; printf 1)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; shift \"$(kill -USR1 $$; printf 1)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:1: final:0:1:\n",
    "stderr": ""
  },
  {
    "name": "printf -v 'a[$(printf 0)]' %s \"$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; printf -v 'a[$(printf 0)]' %s \"$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:7:old final:0:7:old\n",
    "stderr": ""
  },
  {
    "name": "declare 'a[$(printf 0)]='\"$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; declare 'a[$(printf 0)]='\"$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:7:old final:0:7:old\n",
    "stderr": ""
  },
  {
    "name": "let 'a[$(printf 0)]='\"$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; let 'a[$(printf 0)]='\"$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:7:old final:0:7:old\n",
    "stderr": ""
  },
  {
    "name": "let \"x=$(kill -USR1 $$; printf 7)\" 'a[$(printf 0)]=8'",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; let \"x=$(kill -USR1 $$; printf 7)\" 'a[$(printf 0)]=8'; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:8:old final:7:8:old\n",
    "stderr": ""
  },
  {
    "name": "$(kill -USR1 $$; printf printf) -v x %s 7",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; $(kill -USR1 $$; printf printf) -v x %s 7; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:1:old final:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "$(kill -USR1 $$; printf f) 7",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; $(kill -USR1 $$; printf f) 7; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:1:7 final:9:1:old\n",
    "stderr": ""
  },
  {
    "name": "command printf -v x %s \"$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; command printf -v x %s \"$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:1:old final:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "builtin printf -v x %s \"$(kill -USR1 $$; printf 7)\"",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; builtin printf -v x %s \"$(kill -USR1 $$; printf 7)\"; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:7:1:old final:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "read -t 0 \"$(kill -USR1 $$; printf x)\" <<< 7",
    "source": "a=(1); x=0; seen=unset; set -- old; f(){ x=9; }; trap 'seen=$x:${a[0]}:$1' USR1; read -t 0 \"$(kill -USR1 $$; printf x)\" <<< 7; printf \"seen:%s final:%s:%s:%s\\n\" \"$seen\" \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "seen:0:1:old final:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "child printf",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"child:%s\\n\" \"$x\"' CHLD; printf -v x %s \"$(printf 7)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "child:7\nfinal:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "child function",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"child:%s:%s\\n\" \"$x\" \"$1\"' CHLD; f \"$(printf 7)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "child:0:7\nbody:0:7\nfinal:9:1:old\n",
    "stderr": ""
  },
  {
    "name": "mapfile",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; mapfile -t \"$(kill -USR1 $$; printf a)\" <<< 7; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:7:old\nfinal:0:7:old\n",
    "stderr": ""
  },
  {
    "name": "mapfile callback",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; mapfile -t -C 'printf \"callback:%s:%s:%s\\n\" \"$x\" \"${a[0]}\"' -c 1 \"$(kill -USR1 $$; printf a)\" <<< 7; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0::old\ncallback:0::0\ncallback:7::\nfinal:0:7:old\n",
    "stderr": ""
  },
  {
    "name": "mapfile callback signal",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; cb(){ kill -USR1 $$; printf 'callback:%s\n' \"$x\"; }; mapfile -t -C cb -c 1 \"$(kill -USR1 $$; printf a)\" <<< 7; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0::old\nhandler:0::0\ncallback:0\nfinal:0:7:old\n",
    "stderr": ""
  },
  {
    "name": "builtin redirect",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; printf -v x %s \"$(kill -USR1 $$; printf 7)\" >&2; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:1:old\nfinal:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "function redirect",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; x=8 f \"$(kill -USR1 $$; printf 7)\" >&2; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "final:0:1:old\n",
    "stderr": "handler:8:1:7\nbody:8:7\n"
  },
  {
    "name": "eval redirect",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; x=8 eval \"x=$(kill -USR1 $$; printf 7)\" >&2; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "final:0:1:old\n",
    "stderr": "handler:8:1:old\n"
  },
  {
    "name": "source",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; source /dev/stdin \"$(kill -USR1 $$; printf 7)\" <<< 'printf \"body:%s:%s\\n\" \"$x\" \"$1\"; x=9'; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:1:7\nbody:0:7\nfinal:9:1:old\n",
    "stderr": ""
  },
  {
    "name": "source temporary",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; x=8 source /dev/stdin \"$(kill -USR1 $$; printf 7)\" <<< 'printf \"body:%s:%s\\n\" \"$x\" \"$1\"; x=9'; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:8:1:7\nbody:8:7\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "two signals",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"second:%s\\n\" \"$x\"' USR2; printf -v x %s \"$(kill -USR1 $$; kill -USR2 $$; printf 7)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:1:old\nsecond:7\nfinal:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "trap replacement",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap \"$(kill -USR1 $$; printf 'printf new')\" USR1; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "newfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "wait expansion",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; : & wait \"$(kill -USR1 $$; printf %s \"$!\")\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:1:old\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "nested function",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ f \"$(kill -USR1 $$; printf inner)\"; }; g \"$(kill -USR1 $$; printf outer)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:1:outer\nhandler:0:1:inner\nbody:0:inner\nfinal:9:1:old\n",
    "stderr": ""
  },
  {
    "name": "redirect duplication",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; printf -v x %s 7 >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:1:old\nfinal:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "redirect read",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; read x <<< \"$(kill -USR1 $$; printf 7)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:1:old\nfinal:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "redirect function",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; f 7 >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "final:9:1:old\n",
    "stderr": "handler:0:1:7\nbody:0:7\n"
  },
  {
    "name": "redirect source",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; source /dev/stdin 7 <<< \"$(kill -USR1 $$; printf 'x=9')\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:1:7\nfinal:9:1:old\n",
    "stderr": ""
  },
  {
    "name": "redirect callback",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; mapfile -t -C 'printf \"callback:%s\\n\" \"$x\"' -c 1 a <<< \"$(kill -USR1 $$; printf 7)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0::old\ncallback:0\ncallback:0\ncallback:7\nfinal:0:7:old\n",
    "stderr": ""
  },
  {
    "name": "time",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; TIMEFORMAT=elapsed; time printf -v x %s \"$(kill -USR1 $$; printf 7)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:1:old\nfinal:7:1:old\n",
    "stderr": "elapsed\n"
  },
  {
    "name": "negation",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; ! printf -v x %s \"$(kill -USR1 $$; printf 7)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:1:old\nfinal:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "lastpipe",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; shopt -s lastpipe; printf 7 | read \"$(kill -USR1 $$; printf x)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:1:old\nfinal:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "background builtin",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"${a[0]}\" \"$1\"' USR1; (trap 'printf \"child:%s\\n\" \"$x\"' USR1; printf -v x %s \"$(kill -USR1 \"$BASHPID\"; printf 7)\"; printf 'childfinal:%s\\n' \"$x\") & wait; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "childfinal:\nfinal:0:1:old\n",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`command expansion signal order: ${fixture.name}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' } });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});


for (const expansion of ['argument', 'redirect']) for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP'] as const) test(`command ${expansion} signals survive recovery before builtin mutation: ${action}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    createPrintfCommand(),
    { name: 'value', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode(expansion === 'argument' ? '7' : '2')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const command = expansion === 'argument' ? 'printf -v x %s "$(kill -USR1 $$; value)"' : 'printf -v x %s 7 >&"$(kill -USR1 $$; value)"';
  const source = `x=0; trap 'record signal "$x"' USR1; if :; then ${command}; fi; record final "$x"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'before-printf-assignment' && event.name === 'x') { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 1); assert.deepEqual(rows, []);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    assert.deepEqual(saved.signals, ['USR1']); assert.deepEqual(saved.shellSignals, ['USR1']);
    const owner = saved.frames.findIndex((frame: { kind: string; deferredSignals?: string[] }) => frame.kind === 'and-or' && frame.deferredSignals?.includes('USR1'));
    assert.ok(owner >= 0);
    for (const deferredSignals of [null, 'USR1', [], [7], ['UNKNOWN'], ['USR1', 'USR1']]) {
      const invalid = JSON.parse(snapshot); invalid.frames[owner].deferredSignals = deferredSignals;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const invalid = JSON.parse(snapshot); invalid.frames[owner].command = 0;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    const compound = JSON.parse(snapshot);
    compound.frames.find((frame: { kind: string }) => frame.kind === 'and-or').deferredSignals = ['USR1'];
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(compound), { fs, commands }), /Invalid durable shell snapshot/);
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (action === 'host') execution.deliverSignal('USR1');
    else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
      execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
    assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : action === 'TERM' ? 143 : 0);
    assert.deepEqual(rows, action === 'KILL' || action === 'TERM' ? [] : [['signal', action === 'host' ? '0' : '7'], ['final', '7']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});
