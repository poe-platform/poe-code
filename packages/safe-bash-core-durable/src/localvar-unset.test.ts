import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash stdin results; diagnostic source prefixes are omitted.
const cases = [
  {
    "source": "x=global; f(){ local x=outer; g; printf \"f=%s:\" \"${x-unset}\"; }; g(){ unset x; printf \"g=%s:\" \"${x-unset}\"; }; f; printf \"root=%s\" \"$x\"",
    "stdout": "g=global:f=global:root=global",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=global; f(){ local x=outer; g; printf \"f=%s:\" \"${x-unset}\"; }; g(){ unset x; x=changed; printf \"g=%s:\" \"${x-unset}\"; }; f; printf \"root=%s\" \"$x\"",
    "stdout": "g=changed:f=changed:root=changed",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=global; f(){ local x=outer; unset x; printf \"f=%s:\" \"${x-unset}\"; }; f; printf \"root=%s\" \"$x\"",
    "stdout": "f=unset:root=global",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=global; f(){ local x=outer; g; printf \"f=%s:\" \"${x-unset}\"; }; g(){ local x=inner; unset x; printf \"g=%s:\" \"${x-unset}\"; }; f; printf \"root=%s\" \"$x\"",
    "stdout": "g=unset:f=outer:root=global",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; printf \"f=%s:\" \"${x-unset}\"; }; g(){ unset x; printf \"g=%s:\" \"${x-unset}\"; }; f; printf \"root=%s\" \"$x\"",
    "stdout": "g=unset:f=unset:root=global",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; printf \"f=%s:\" \"${x-unset}\"; }; g(){ unset x; x=changed; printf \"g=%s:\" \"${x-unset}\"; }; f; printf \"root=%s\" \"$x\"",
    "stdout": "g=changed:f=changed:root=global",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; unset x; printf \"f=%s:\" \"${x-unset}\"; }; f; printf \"root=%s\" \"$x\"",
    "stdout": "f=unset:root=global",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; printf \"f=%s:\" \"${x-unset}\"; }; g(){ local x=inner; unset x; printf \"g=%s:\" \"${x-unset}\"; }; f; printf \"root=%s\" \"$x\"",
    "stdout": "g=unset:f=outer:root=global",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; printf \"f=%s:\" \"${x-unset}\"; }; g(){ unset x; printf \"g=%s:\" \"${x-unset}\"; }; f; printf \"root=%s\" \"$x\"",
    "stdout": "g=global:f=global:root=global",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; printf \"f=%s:\" \"${x-unset}\"; }; g(){ unset x; x=changed; printf \"g=%s:\" \"${x-unset}\"; }; f; printf \"root=%s\" \"$x\"",
    "stdout": "g=changed:f=changed:root=changed",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; unset x; printf \"f=%s:\" \"${x-unset}\"; }; f; printf \"root=%s\" \"$x\"",
    "stdout": "f=unset:root=global",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; printf \"f=%s:\" \"${x-unset}\"; }; g(){ local x=inner; unset x; printf \"g=%s:\" \"${x-unset}\"; }; f; printf \"root=%s\" \"$x\"",
    "stdout": "g=unset:f=outer:root=global",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ h; }; h(){ unset x; declare -p x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"global\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ local x=middle; h; declare -p x; }; h(){ unset x; declare -p x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ local x=middle; h; declare -p x; }; h(){ unset x; unset x; printf \"%s:\" \"${x-unset}\"; x=changed; }; f; declare -p x",
    "stdout": "global:declare -- x=\"changed\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;export x=global; f(){ local -i x=7; g; declare -p x; }; g(){ unset x; declare -p x; x=text; }; f; declare -p x",
    "stdout": "declare -x x=\"global\"\ndeclare -x x=\"text\"\ndeclare -x x=\"text\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;declare -a x=(global); f(){ local -A x=([key]=outer); g; declare -p x; }; g(){ unset x; declare -p x; x+=(tail); }; f; declare -p x",
    "stdout": "declare -a x=([0]=\"global\")\ndeclare -a x=([0]=\"global\" [1]=\"tail\")\ndeclare -a x=([0]=\"global\" [1]=\"tail\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ declare -g x=changed; unset x; declare -p x; x=final; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"final\"\ndeclare -- x=\"final\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ unset x; local x=inner; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"inner\"\ndeclare -- x=\"global\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ local -n ref=x; unset ref; declare -p ref x; }; f; declare -p x",
    "stdout": "declare -n ref=\"x\"\ndeclare -- x=\"global\"\ndeclare -- x=\"global\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ unset x; }; x=temp f; declare -p x",
    "stdout": "declare -- x=\"global\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ unset x; declare -p x; }; f",
    "stdout": "declare -- x=\"global\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; (unset x; printf \"%s:\" \"${x-unset}\"); declare -p x; }; f; declare -p x",
    "stdout": "unset:declare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; (g; declare -p x); declare -p x; }; g(){ unset x; declare -p x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"global\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; result=$(g; declare -p x); printf \"%s:\" \"$result\"; declare -p x; }; g(){ unset x; declare -p x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"global\"\ndeclare -- x=\"changed\":declare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g | :; declare -p x; }; g(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g & wait; declare -p x; }; g(){ unset x; declare -p x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"global\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; eval g; declare -p x; }; g(){ unset x; declare -p x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"global\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ eval \"unset x; declare -p x; x=changed\"; }; f; declare -p x",
    "stdout": "declare -- x=\"global\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; x=temp g; declare -p x; }; g(){ unset x; printf \"%s:\" \"${x-unset}\"; x=changed; }; f; declare -p x",
    "stdout": "outer:declare -- x=\"changed\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; unset x; g; printf \"%s:\" \"${x-unset}\"; }; g(){ unset x; printf \"%s:\" \"${x-unset}\"; }; f; declare -p x",
    "stdout": "global:global:declare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;f(){ local -; shopt -s localvar_unset; }; f; shopt -p localvar_unset",
    "stdout": "shopt -s localvar_unset\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;shopt -p localvar_unset; printf \"%s\" \"$?\"",
    "stdout": "shopt -u localvar_unset\n1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ h; }; h(){ unset x; declare -p x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x=\"changed\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ local x=middle; h; declare -p x; }; h(){ unset x; declare -p x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ local x=middle; h; declare -p x; }; h(){ unset x; unset x; printf \"%s:\" \"${x-unset}\"; x=changed; }; f; declare -p x",
    "stdout": "unset:declare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;export x=global; f(){ local -i x=7; g; declare -p x; }; g(){ unset x; declare -p x; x=text; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x=\"text\"\ndeclare -x x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;declare -a x=(global); f(){ local -A x=([key]=outer); g; declare -p x; }; g(){ unset x; declare -p x; x+=(tail); }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -a x=([0]=\"tail\")\ndeclare -a x=([0]=\"global\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ declare -g x=changed; unset x; declare -p x; x=final; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x=\"final\"\ndeclare -- x=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ unset x; local x=inner; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"inner\"\ndeclare -- x\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ local -n ref=x; unset ref; declare -p ref x; }; f; declare -p x",
    "stdout": "declare -n ref=\"x\"\ndeclare -- x\ndeclare -- x\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ unset x; }; x=temp f; declare -p x",
    "stdout": "declare -x x\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ unset x; declare -p x; }; f",
    "stdout": "declare -- x\ndeclare -- x\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; (unset x; printf \"%s:\" \"${x-unset}\"); declare -p x; }; f; declare -p x",
    "stdout": "unset:declare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; (g; declare -p x); declare -p x; }; g(){ unset x; declare -p x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; result=$(g; declare -p x); printf \"%s:\" \"$result\"; declare -p x; }; g(){ unset x; declare -p x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x=\"changed\":declare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g | :; declare -p x; }; g(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g & wait; declare -p x; }; g(){ unset x; declare -p x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; eval g; declare -p x; }; g(){ unset x; declare -p x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x=\"changed\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ eval \"unset x; declare -p x; x=changed\"; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x=\"changed\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; x=temp g; declare -p x; }; g(){ unset x; printf \"%s:\" \"${x-unset}\"; x=changed; }; f; declare -p x",
    "stdout": "outer:declare -- x=\"changed\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; unset x; g; printf \"%s:\" \"${x-unset}\"; }; g(){ unset x; printf \"%s:\" \"${x-unset}\"; }; f; declare -p x",
    "stdout": "unset:unset:declare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;f(){ local -; shopt -s localvar_unset; }; f; shopt -p localvar_unset",
    "stdout": "shopt -s localvar_unset\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;shopt -p localvar_unset; printf \"%s\" \"$?\"",
    "stdout": "shopt -s localvar_unset\n0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;export x=global; f(){ local x=outer; unset x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -x x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local -x x=outer; g; declare -p x; }; g(){ unset x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"global\"\ndeclare -- x=\"global\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ unset x; declare -p x; }; x=temp f; declare -p x",
    "stdout": "declare -- x=\"global\"\ndeclare -- x=\"global\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local -i x=7; g; declare -p x; }; g(){ unset x; declare -p x; }; x=temp f; declare -p x",
    "stdout": "declare -- x=\"global\"\ndeclare -- x=\"global\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; h; declare -p x); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; declare -p x); declare -p x; }; h(){ local x=inner; j; declare -p x; }; j(){ unset x; unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; (g; g; declare -p x); declare -p x; }; g(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; declare -p x); declare -p x; }; h(){ declare -g x=changed; unset x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; eval \"unset x; x=changed\"; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; x=temp eval \"unset x; printf '%s:' '${x-unset}'; x=changed\"; declare -p x; }; f; declare -p x",
    "stdout": "outer:declare -- x=\"changed\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;export x=global; f(){ local x=outer; unset x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -x x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local -x x=outer; g; declare -p x; }; g(){ unset x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ unset x; declare -p x; }; x=temp f; declare -p x",
    "stdout": "declare -x x\ndeclare -x x\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local -i x=7; g; declare -p x; }; g(){ unset x; declare -p x; }; x=temp f; declare -p x",
    "stdout": "declare -x x\ndeclare -x x\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; h; declare -p x); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; declare -p x); declare -p x; }; h(){ local x=inner; j; declare -p x; }; j(){ unset x; unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; (g; g; declare -p x); declare -p x; }; g(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; declare -p x); declare -p x; }; h(){ declare -g x=changed; unset x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x\ndeclare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; eval \"unset x; x=changed\"; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; x=temp eval \"unset x; printf '%s:' '${x-unset}'; x=changed\"; declare -p x; }; f; declare -p x",
    "stdout": "outer:declare -- x=\"changed\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; exit 4); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ value=$(h; exit 4); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; return 4); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (set -e; h; false; printf bad); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; ( (g; :); declare -p x); declare -p x; }; g(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; ( (h; :); declare -p x); declare -p x); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; declare -p x) & wait; declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;OPTIND=3; f(){ local OPTIND=7; g; declare -p OPTIND; }; g(){ unset OPTIND; declare -p OPTIND; }; f; declare -p OPTIND",
    "stdout": "declare -i OPTIND=\"3\"\ndeclare -i OPTIND=\"3\"\ndeclare -i OPTIND=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;GLOBIGNORE=global; f(){ local GLOBIGNORE=outer; g; declare -p GLOBIGNORE; }; g(){ unset GLOBIGNORE; declare -p GLOBIGNORE; }; f; declare -p GLOBIGNORE",
    "stdout": "declare -- GLOBIGNORE=\"global\"\ndeclare -- GLOBIGNORE=\"global\"\ndeclare -- GLOBIGNORE=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ x=temp eval h; declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -u localvar_unset;x=global; f(){ local x=outer; (g; unset x; printf \"%s:\" \"${x-unset}\"); declare -p x; }; g(){ unset x; }; f; declare -p x",
    "stdout": "unset:declare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; exit 4); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ value=$(h; exit 4); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; return 4); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (set -e; h; false; printf bad); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; ( (g; :); declare -p x); declare -p x; }; g(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; ( (h; :); declare -p x); declare -p x); declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ (h; declare -p x) & wait; declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;OPTIND=3; f(){ local OPTIND=7; g; declare -p OPTIND; }; g(){ unset OPTIND; declare -p OPTIND; }; f; declare -p OPTIND",
    "stdout": "declare -- OPTIND\ndeclare -- OPTIND\ndeclare -i OPTIND=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;GLOBIGNORE=global; f(){ local GLOBIGNORE=outer; g; declare -p GLOBIGNORE; }; g(){ unset GLOBIGNORE; declare -p GLOBIGNORE; }; f; declare -p GLOBIGNORE",
    "stdout": "declare -- GLOBIGNORE\ndeclare -- GLOBIGNORE\ndeclare -- GLOBIGNORE=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; g; declare -p x; }; g(){ x=temp eval h; declare -p x; }; h(){ unset x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"changed\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_unset;x=global; f(){ local x=outer; (g; unset x; printf \"%s:\" \"${x-unset}\"); declare -p x; }; g(){ unset x; }; f; declare -p x",
    "stdout": "unset:declare -- x=\"outer\"\ndeclare -- x=\"global\"\n",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`localvar_unset ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
