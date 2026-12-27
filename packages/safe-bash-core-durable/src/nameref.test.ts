import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, createDeviceFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results; native reference commands are not run in tests.
const cases = [
  {
    "source": "x=one; declare -n r=x; printf '%s:' \"$r\"; r=two; printf '%s:%s' \"$x\" \"$r\"",
    "output": "one:two:two",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; declare -p r; printf '%s:%s:%s' \"${!r}\" \"${r@a}\" \"${r@A}\"",
    "output": "declare -n r=\"x\"\nx::x='one'",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; r+=two; printf '%s:%s' \"$x\" \"$r\"",
    "output": "onetwo:onetwo",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; declare +n r; printf '%s:%s' \"$r\" \"$x\"; declare -p r",
    "output": "x:onedeclare -- r=\"x\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r; r=x; x=one; printf '%s:%s' \"$r\" \"${!r}\"; declare -p r",
    "output": "one:xdeclare -n r=\"x\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; printf '%s:' \"${r-default}\"; printf '%s:' \"${r:=one}\"; declare -p x r",
    "output": "default:one:declare -- x=\"one\"\ndeclare -n r=\"x\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x s=r; s=two; printf '%s:%s:%s' \"$x\" \"$r\" \"$s\"",
    "output": "two:two:two",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=r; printf '%s:' \"$?\"; declare -p r; printf '%s' \"${r-fallback}\"",
    "output": "1:fallback",
    "status": 0,
    "stderr": "bash: line 1: declare: r: nameref variable self references not allowed\nbash: line 1: declare: r: not found\n"
  },
  {
    "source": "declare -n r=s s=r; printf '<%s>:%s' \"${r-fallback}\" \"$?\"",
    "output": "<fallback>:0",
    "status": 0,
    "stderr": "bash: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "x=one; declare -n r=x; unset r; printf '%s:%s' \"${x-missing}\" \"${r-missing}\"; declare -p r",
    "output": "missing:missingdeclare -n r=\"x\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; unset -n r; printf '%s:%s' \"$x\" \"${r-missing}\"",
    "output": "one:missing",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; readonly r; r=two; printf unreachable",
    "output": "",
    "status": 1,
    "stderr": "bash: line 1: x: readonly variable\n"
  },
  {
    "source": "x=one; declare -nr r=x; r=two; printf '%s:%s' \"$x\" \"$r\"; declare -p x r",
    "output": "two:twodeclare -- x=\"two\"\ndeclare -nr r=\"x\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; declare -r r; r=two; printf '%s:%s' \"$x\" \"$r\"; declare -p x r",
    "output": "",
    "status": 1,
    "stderr": "bash: line 1: x: readonly variable\n"
  },
  {
    "source": "readonly x=one; declare -n r=x; r=two; printf unreachable",
    "output": "",
    "status": 1,
    "stderr": "bash: line 1: x: readonly variable\n"
  },
  {
    "source": "x=one; y=two; declare -n r=x; declare -n r=y; r=three; printf '%s:%s:%s' \"$x\" \"$y\" \"$r\"",
    "output": "one:three:three",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; y=two; declare -nr r=x; declare -n r=y; printf '%s:%s:%s' \"$?\" \"$r\" \"${!r}\"",
    "output": "1:one:x",
    "status": 0,
    "stderr": "bash: line 1: declare: r: readonly variable\n"
  },
  {
    "source": "a=(one two); declare -n r='a[1]'; r=three; printf '%s:%s' \"${a[1]}\" \"$r\"",
    "output": "three:three",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(one two); i=0; declare -n r='a[i++]'; printf '%s:%s:%s' \"$r\" \"$r\" \"$i\"",
    "output": "one:two:2",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(one two); declare -n r=a; r[1]=three; printf '%s:%s' \"${a[1]}\" \"${r[1]}\"",
    "output": "three:three",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -A a=([key]=one); declare -n r='a[key]'; r=two; printf '%s:%s' \"${a[key]}\" \"$r\"",
    "output": "two:two",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -A a=([key]=one); declare -n r=a; r[key]=two; printf '%s:%s' \"${a[key]}\" \"${r[key]}\"",
    "output": "two:two",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=1; declare -n r=x; ((r+=2)); printf '%s:%s' \"$x\" \"$r\"",
    "output": "3:3",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -i x=1; declare -n r=x; r=1+2; printf '%s:%s' \"$x\" \"${r@a}\"",
    "output": "3:i",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; read r <<< two; printf '%s:%s' \"$x\" \"$r\"",
    "output": "two:two",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; for r in two three; do printf '%s:' \"$x\"; done; printf '%s' \"$r\"",
    "output": "one:one:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=global; declare -n r=x; f(){ local x=local; printf '%s:' \"$r\"; r=new; printf '%s:' \"$x\"; }; f; printf '%s' \"$x\"",
    "output": "local:new:global",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=global; f(){ local -n r=x; r=new; }; f; printf '%s:%s' \"$x\" \"${r-missing}\"",
    "output": "new:missing",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=global; declare -n r=x; f(){ local r=local; printf '%s:%s:' \"$r\" \"$x\"; }; f; printf '%s:%s' \"$r\" \"$x\"",
    "output": "local:global:global:global",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=global; declare -n r=x; (r=child); printf '%s:' \"$x\"; value=$(r=sub; printf '%s' \"$r\"); printf '%s:%s' \"$x\" \"$value\"",
    "output": "global:global:sub",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r='not a name'; printf '%s:' \"$?\"; declare -p r",
    "output": "1:",
    "status": 1,
    "stderr": "bash: line 1: declare: `not a name': invalid variable name for name reference\nbash: line 1: declare: r: not found\n"
  },
  {
    "source": "declare -n r='x[1'; printf '%s:' \"$?\"; declare -p r",
    "output": "1:",
    "status": 1,
    "stderr": "bash: line 1: declare: `x[1': invalid variable name for name reference\nbash: line 1: declare: r: not found\n"
  },
  {
    "source": "a=(one two); declare -n a=x; printf '%s:' \"$?\"; declare -p a",
    "output": "1:declare -a a=([0]=\"one\" [1]=\"two\")\n",
    "status": 0,
    "stderr": "bash: line 1: declare: a: reference variable cannot be an array\n"
  },
  {
    "source": "x=one; declare -n r=x; export r; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -x x=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; unset -v r; declare -p r; printf '%s' \"${x-missing}\"",
    "output": "declare -n r=\"x\"\nmissing",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; declare -p r; declare -n",
    "output": "declare -n r=\"x\"\ndeclare -n r=\"x\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; printf '%s' \"${!r}\"; declare +n r=new; printf '%s:%s' \"$r\" \"$x\"",
    "output": "xx:new",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; set -u; printf '%s' \"$r\"; printf unreachable",
    "output": "",
    "status": 127,
    "stderr": "bash: line 1: r: unbound variable\n"
  },
  {
    "source": "declare -n r; set -u; printf '%s' \"${!r}\"; printf unreachable",
    "output": "",
    "status": 1,
    "stderr": "bash: line 1: r: invalid indirect expansion\n"
  },
  {
    "source": "declare -n r=x; unset -n r; declare -p r",
    "output": "",
    "status": 1,
    "stderr": "bash: line 1: declare: r: not found\n"
  },
  {
    "source": "declare -n r=x; r=one; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r; printf '%s:%s' \"${r-fallback}\" \"${!r-fallback}\"",
    "output": "",
    "status": 1,
    "stderr": "bash: line 1: r: invalid indirect expansion\n"
  },
  {
    "source": "declare -n r; printf '%s:' \"${r:=x}\"; declare -p r x",
    "output": "x:declare -n r=\"x\"\n",
    "status": 1,
    "stderr": "bash: line 1: declare: x: not found\n"
  },
  {
    "source": "x=one; declare -n r=x; declare r=two; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"two\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; declare -i r; r=1+2; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -i x=\"3\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; declare -a r; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -a x=([0]=\"one\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; readonly -n r; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; unset -n r x; printf '%s:%s' \"${r-gone}\" \"$x\"",
    "output": "gone:one",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=s s=t t=x; x=one; printf '%s:%s' \"$r\" \"${!r}\"",
    "output": "one:x",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; r=temp printf '%s:%s' \"$r\" \"$x\"; printf ':%s:%s' \"$r\" \"$x\"",
    "output": "one:one:one:one",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; r=temp export r; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; r=temp readonly r; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -A a=([key]=one); key=key; declare -n r='a[$key]'; printf '%s:%s' \"$r\" \"${!r}\"",
    "output": "one:a[$key]",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(one two); declare -n r='a[@]'; printf '<%s>' \"$r\"; printf ':%s' \"${!r}\"",
    "output": "<one><two>:a[@]",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(one two); declare -n r=a; printf '<%s>' \"${r[@]}\"; printf ':%s' \"${#r[@]}\"",
    "output": "<one><two>:2",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; for r in a b; do r=value; done; declare -p r a b",
    "output": "declare -n r=\"b\"\ndeclare -- a=\"value\"\ndeclare -- b=\"value\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -nr r=x; for r in a b; do :; done; printf after",
    "output": "after",
    "status": 0,
    "stderr": "bash: line 1: r: readonly variable\n"
  },
  {
    "source": "declare -n r=x; read -a r <<< 'one two'; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -a x=([0]=\"one\" [1]=\"two\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; mapfile -t r <<< one; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -a x=([0]=\"one\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; [[ -R r ]]; printf '%s:' \"$?\"; [[ -R x ]]; printf '%s' \"$?\"",
    "output": "0:1",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; [[ -v r ]]; printf '%s:' \"$?\"; x=one; [[ -v r ]]; printf '%s' \"$?\"",
    "output": "1:0",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; printf '%s:%s' \"${r@a}\" \"${r@A}\"; x=one; printf ':%s:%s' \"${r@a}\" \"${r@A}\"",
    "output": ":::x='one'",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; f(){ local -n r=r; printf '%s' \"$r\"; }; f",
    "output": "x",
    "status": 0,
    "stderr": "environment: line 1: local: warning: r: circular name reference\nenvironment: line 1: warning: r: circular name reference\nenvironment: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "x=one; declare -n r=x; unset -nv r; declare -p r x",
    "output": "declare -- x=\"one\"\n",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: r: not found\n"
  },
  {
    "source": "x=one; declare -n r=x; unset -n -v r; declare -p r x",
    "output": "declare -- x=\"one\"\n",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: r: not found\n"
  },
  {
    "source": "x=one; declare -n r=x; unset -f -n r; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r; unset r; declare -p r",
    "output": "",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: r: not found\n"
  },
  {
    "source": "declare -n r='a[1]'; a=(a b c); unset r; declare -p a r",
    "output": "declare -a a=([0]=\"a\" [2]=\"c\")\ndeclare -n r=\"a[1]\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r='a[i++]'; a=(a b c); i=0; unset r; declare -p a r i",
    "output": "declare -a a=([1]=\"b\" [2]=\"c\")\ndeclare -n r=\"a[i++]\"\ndeclare -- i=\"1\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=a; a=(a b c); unset 'r[1]'; declare -p a r",
    "output": "declare -a a=([0]=\"a\" [2]=\"c\")\ndeclare -n r=\"a\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r='a[1]'; mapfile -t r <<< one; declare -p a r",
    "output": "declare -n r=\"a[1]\"\n",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: mapfile: `a[1]': not a valid identifier\n/usr/bin/bash: line 1: declare: a: not found\n"
  },
  {
    "source": "declare -n r='a[1]'; read -a r <<< 'one two'; declare -p a r",
    "output": "declare -n r=\"a[1]\"\n",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: read: `a[1]': not a valid identifier\n/usr/bin/bash: line 1: declare: a: not found\n"
  },
  {
    "source": "declare -n r='a[1]'; a=(one two); [[ -v r ]]; printf '%s' \"$?\"",
    "output": "1",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=1; declare -n r=x; ((r=4)); declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"4\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=1; declare -n r=x; printf '%s:%s' \"$((++r))\" \"$x\"",
    "output": "2:2",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=1; declare -n r=x; printf '%s:%s' \"$((r++))\" \"$x\"",
    "output": "1:2",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(1 2); declare -n r='a[1]'; ((r+=3)); declare -p r a",
    "output": "declare -n r=\"a[1]\"\ndeclare -a a=([0]=\"1\" [1]=\"5\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(1 2); declare -n r=a; ((r[1]+=3)); declare -p r a",
    "output": "declare -n r=\"a\"\ndeclare -a a=([0]=\"1\" [1]=\"5\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(1 2); i=0; declare -n r='a[i++]'; ((r+=3)); declare -p r a i",
    "output": "declare -n r=\"a[i++]\"\ndeclare -a a=([0]=\"1\" [1]=\"4\")\ndeclare -- i=\"2\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(1 2); i=0; declare -n r='a[i++]'; ((r=++i)); declare -p r a i",
    "output": "declare -n r=\"a[i++]\"\ndeclare -a a=([0]=\"1\" [1]=\"1\")\ndeclare -- i=\"2\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -A a=([key]=1); declare -n r='a[key]'; ((r+=3)); declare -p r a",
    "output": "declare -n r=\"a[key]\"\ndeclare -A a=([key]=\"4\" )\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -A a=([key]=1); declare -n r=a; ((r[key]+=3)); declare -p r a",
    "output": "declare -n r=\"a\"\ndeclare -A a=([key]=\"4\" )\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "readonly x=1; declare -n r=x; ((r++)); printf after",
    "output": "after",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: x: readonly variable\n"
  },
  {
    "source": "declare -n r=x; set -u; ((r++)); printf after",
    "output": "",
    "status": 127,
    "stderr": "/usr/bin/bash: line 1: x: unbound variable\n"
  },
  {
    "source": "declare -n r; ((r=2)); declare -p r",
    "output": "declare -n r\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: ((: `2': not a valid identifier\n"
  },
  {
    "source": "declare -n r=s s=r; ((r=2)); declare -p r s",
    "output": "declare -n r=\"s\"\ndeclare -n s=\"r\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: warning: r: circular name reference\n/usr/bin/bash: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "x=1; y=2; declare -n r=x; ((r+=(r=y))); declare -p r x y",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"3\"\ndeclare -- y=\"2\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(1 2); declare -n r='a[0]'; ((r[1]=3)); declare -p r a",
    "output": "declare -n r=\"a[0]\"\ndeclare -a a=([0]=\"1\" [1]=\"2\")\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: ((: `a[0]': not a valid identifier\n"
  },
  {
    "source": "a=(1 2); declare -n r='a[0]'; printf '%s' \"${r[1]}\"",
    "output": "",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; f(){ local -n r=r; r=two; declare -p r x; }; f; declare -p r x",
    "output": "declare -n r=\"r\"\ndeclare -- x=\"two\"\ndeclare -n r=\"x\"\ndeclare -- x=\"two\"\n",
    "status": 0,
    "stderr": "environment: line 1: local: warning: r: circular name reference\nenvironment: line 1: warning: r: circular name reference\nenvironment: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "x=one; f(){ local -n x=x; printf '%s' \"$x\"; }; f",
    "output": "one",
    "status": 0,
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n"
  },
  {
    "source": "set -u; ( r=x; : \"${!r}\" ); printf \"%s\" \"$?\"",
    "output": "1",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: !r: unbound variable\n"
  },
  {
    "source": "set -u; ( ((x++)) ); printf \"%s\" \"$?\"",
    "output": "1",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: x: unbound variable\n"
  },
  {
    "source": "set -uo pipefail; : \"$x\" | :; printf \"%s\" \"$?\"",
    "output": "127",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: x: unbound variable\n"
  },
  {
    "source": "set -u; f(){ : \"$x\"; }; f",
    "output": "",
    "status": 127,
    "stderr": "environment: line 1: x: unbound variable\n"
  },
  {
    "source": "set -u; : \"$x\" & wait; printf \"%s\" \"$?\"",
    "output": "0",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: x: unbound variable\n"
  },
  {
    "source": "set -u; (trap 'printf \"%s\" \"$?\"' EXIT; : \"$x\")",
    "output": "1",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: x: unbound variable\n"
  },
  {
    "source": "set -u; trap ': \"$x\"' EXIT; :",
    "output": "",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: x: unbound variable\n"
  },
  {
    "source": "declare -in r=x; declare -p r",
    "output": "",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: r: not found\n"
  },
  {
    "source": "declare -ni r=x; declare -p r",
    "output": "",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: r: not found\n"
  },
  {
    "source": "x=1; declare -n r=x; declare -in r=x; declare -p r x",
    "output": "declare -in r=\"x\"\ndeclare -- x=\"1\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; f(){ local -n x=x; x=two; printf \"%s:\" \"$x\"; }; f; printf \"%s\" \"$x\"",
    "output": "two:two",
    "status": 0,
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n"
  },
  {
    "source": "x=one; f(){ local -n x=x; read x <<< two; }; f; printf \"%s\" \"$x\"",
    "output": "two",
    "status": 0,
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n"
  },
  {
    "source": "x=one; f(){ local -n x=x; unset x; }; f; declare -p x",
    "output": "declare -- x=\"one\"\n",
    "status": 0,
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n"
  },
  {
    "source": "a=(one two); declare -n r=a; r=(new last); declare -p r a",
    "output": "declare -n r=\"a\"\ndeclare -a a=([0]=\"new\" [1]=\"last\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(one two); declare -n r=a; declare r=(new last); declare -p r a",
    "output": "declare -n r=\"a\"\ndeclare -a a=([0]=\"new\" [1]=\"last\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(one two); declare -n r=a; declare -a r+=(new); declare -p r a",
    "output": "declare -n r=\"a\"\ndeclare -a a=([0]=\"one\" [1]=\"two\" [2]=\"new\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(one two); declare -n r=\"a[0]\"; r[1]=three; declare -p r a",
    "output": "",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: `a[0]': not a valid identifier\n"
  },
  {
    "source": "declare -n r; r=\"bad name\"; declare -p r",
    "output": "",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: `bad name': not a valid identifier\n"
  },
  {
    "source": "declare -n r=x; declare +n r; r=\"bad name\"; declare -n r; declare -p r",
    "output": "declare -- r=\"bad name\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: declare: `bad name': invalid variable name for name reference\n"
  },
  {
    "source": "x=one; declare -n r=x; f(){ local -n r=y; y=two; }; f; declare -p r x y",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"one\"\ndeclare -- y=\"two\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; f(){ local -n r=y; declare -gn r=z; }; f; declare -p r x",
    "output": "declare -n r=\"z\"\ndeclare -- x=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; f(){ local x=local; declare -g r=new; declare -p x r; }; f; declare -p x r",
    "output": "declare -- x=\"local\"\ndeclare -n r=\"x\"\ndeclare -- x=\"new\"\ndeclare -n r=\"x\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; export -n r; declare -p r x",
    "output": "declare -n r=\"x\"\n",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: x: not found\n"
  },
  {
    "source": "declare -n r=x; export r=one; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -x x=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; readonly r=one; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -r x=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; declare -a r; r+=(one two); declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -a x=([0]=\"one\" [1]=\"two\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -A a=([key]=one); declare -n r=a; r+=([other]=two); declare -p r a",
    "output": "declare -n r=\"a\"\ndeclare -A a=([key]=\"one\" [other]=\"two\" )\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; set -- -a; getopts a r; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"a\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; {r}>/dev/null; declare -p r x; exec {r}>&-",
    "output": "declare -n r=\"x\"\n",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: x: not found\n/usr/bin/bash: line 1: r: ambiguous redirect\n"
  },
  {
    "source": "x=one; declare -n r=x; printf \"%s:%s:%s\" \"${#r}\" \"${r^^}\" \"${r:1:2}\"",
    "output": "3:ONE:ne",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(one two); declare -n r=\"a[1]\"; printf \"%s:%s:%s\" \"${#r}\" \"${r^^}\" \"${r:1:2}\"",
    "output": "0:TWO:wo",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(one two); i=0; declare -n r=\"a[i++]\"; printf \"%s:%s\" \"${r^^}\" \"$i\"",
    "output": "ONE:1",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; (r=child); r=parent; { r=other; } | :; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"parent\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -nr r=x; unset r; declare -p r x",
    "output": "declare -nr r=\"x\"\n",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: x: not found\n"
  },
  {
    "source": "declare -nr r=x; unset -n r; declare -p r",
    "output": "declare -nr r=\"x\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: unset: r: cannot unset: readonly variable\n"
  },
  {
    "source": "x=one; declare -n r=x; r=temp read r <<< two; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; r=temp mapfile -t r <<< two; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"one\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(one two); declare -n r=\"a[1]\"; read r <<< three; declare -p r a",
    "output": "declare -n r=\"a[1]\"\ndeclare -a a=([0]=\"one\" [1]=\"three\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(one two); i=0; declare -n r=\"a[i++]\"; read r r <<< \"three four\"; declare -p r a i",
    "output": "declare -n r=\"a[i++]\"\ndeclare -a a=([0]=\"three\" [1]=\"four\")\ndeclare -- i=\"2\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; unset -fn r; declare -p r",
    "output": "declare -n r=\"x\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -n r=x; unset -vn r; declare -p r",
    "output": "",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: r: not found\n"
  },
  {
    "source": "x=one; declare -n r=x; unset -n -v -f r; declare -p r x",
    "output": "declare -n r=\"x\"\ndeclare -- x=\"one\"\n",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: unset: cannot simultaneously unset a function and a variable\n"
  },
  {
    "source": "v=\":\"; declare -n IFS=v; x=\"a:b\"; printf \"<%s>\" $x",
    "output": "<a><b>",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "v=\":\"; declare -n IFS=v; set -- a b; printf \"<%s>\" \"$*\"",
    "output": "<a:b>",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "v=\":\"; declare -n IFS=v; read a b <<< \"one:two\"; printf \"%s:%s\" \"$a\" \"$b\"",
    "output": "one:two",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "v=/; declare -n HOME=v; printf \"%s\" ~",
    "output": "/",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "v=/; declare -n HOME=v; cd; printf \"%s\" \"$PWD\"",
    "output": "/",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "v=C; declare -n LC_ALL=v; printf \"%s\" \"$LC_ALL\"",
    "output": "C",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; f(){ local -n x=x; printf \"%s\" \"$r\"; }; f",
    "output": "one",
    "status": 0,
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "declare -n r=x; (set -u; declare -i n=r); printf \"%s\" \"$?\"",
    "output": "1",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: x: unbound variable\n"
  },
  {
    "source": "a=(\":\" \" \"); i=0; declare -n IFS=\"a[i++]\"; x=\"a:b\"; printf \"<%s>\" $x; printf \":%s\" \"$i\"",
    "output": "<a:b>:0",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; declare -n r=x; f(){ local -n x=x; r=two; }; f; printf \"%s\" \"$x\"",
    "output": "two",
    "status": 0,
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: r: circular name reference\n"
  },
  {
    "source": "x=one; f(){ local -n x=x; g; }; g(){ local -n x=x; x=two; }; f; printf \"%s\" \"$x\"",
    "output": "two",
    "status": 0,
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n"
  },
  {
    "source": "x=1; f(){ local -n x=x; ((x++)); }; f; printf \"%s\" \"$x\"",
    "output": "2",
    "status": 0,
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n"
  },
  {
    "source": "v=\":\"; declare -n IFS=v; IFS=x read a b <<< \"one:two\"; printf \"%s:%s\" \"$a\" \"$b\"",
    "output": "one:two:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "v=\":\"; declare -n IFS=v; IFS=v read a b <<< \"one:two\"; printf \"%s:%s\" \"$a\" \"$b\"",
    "output": "one:two:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "v=/; declare -n HOME=v; HOME=/ cd; printf \"%s\" \"$PWD\"",
    "output": "/",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=one; f(){ local -n x=x; x+=two; }; f; printf \"%s\" \"$x\"",
    "output": "onetwo",
    "status": 0,
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n"
  }
];
for (const entry of cases) test('nameref bindings survive every checkpoint: ' + entry.source, async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.output);
    const diagnostic = new TextDecoder().decode(execution.result.stderr);
    const expected = entry.stderr.split('\n').filter(Boolean).map(line => line.slice(line.indexOf(': ', line.indexOf(': ') + 2) + 2));
    if (expected.length) for (const message of expected) assert.ok(diagnostic.includes(message), diagnostic);
    else assert.equal(diagnostic, '');
  } finally { await fs.destroy(); }
});
