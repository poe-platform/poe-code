import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
  {
    "name": "local -n x=y; declare -g x=5",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local -n x=y; declare -g x=5; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -n x=\"y\"\ndeclare -a y=([0]=\"5\")\ndeclare -n z=\"y\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\")\ndeclare -n z=\"y\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "local -n x=y; declare -gi x=1+2",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local -n x=y; declare -gi x=1+2; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -n x=\"y\"\ndeclare -a y=([0]=\"1+2\")\ndeclare -n z=\"y\"\ndeclare -ai x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"1+2\")\ndeclare -n z=\"y\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "local -n x=y; declare -g x+=2",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local -n x=y; declare -g x+=2; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -n x=\"y\"\ndeclare -a y=([0]=\"target2\")\ndeclare -n z=\"y\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"target2\")\ndeclare -n z=\"y\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "local -n x=y; declare -gr x=5",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local -n x=y; declare -gr x=5; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -n x=\"y\"\ndeclare -a y=([0]=\"5\")\ndeclare -n z=\"y\"\ndeclare -ar x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\")\ndeclare -n z=\"y\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "local -n x=z; declare -g x=5",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local -n x=z; declare -g x=5; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -n x=\"z\"\ndeclare -a y=([0]=\"5\")\ndeclare -n z=\"y\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\")\ndeclare -n z=\"y\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "local -n x=z; declare -gi x=1+2",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local -n x=z; declare -gi x=1+2; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -n x=\"z\"\ndeclare -a y=([0]=\"1+2\")\ndeclare -n z=\"y\"\ndeclare -ai x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"1+2\")\ndeclare -n z=\"y\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "local -n x=z; declare -g x+=2",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local -n x=z; declare -g x+=2; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -n x=\"z\"\ndeclare -a y=([0]=\"target2\")\ndeclare -n z=\"y\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"target2\")\ndeclare -n z=\"y\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "local -n x=z; declare -gr x=5",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local -n x=z; declare -gr x=5; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -n x=\"z\"\ndeclare -a y=([0]=\"5\")\ndeclare -n z=\"y\"\ndeclare -ar x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\")\ndeclare -n z=\"y\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "y[1] y=(3 7); i=0; x=5",
    "source": "x=(old more); y=(3 7); i=0; declare -n z=y; f(){ local -n x='y[1]'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[1]\"\ndeclare -a y=([0]=\"3\" [1]=\"7\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"3\" [1]=\"7\")\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[1]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[1] y=(3 7); i=0; x+=2",
    "source": "x=(old more); y=(3 7); i=0; declare -n z=y; f(){ local -n x='y[1]'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[1]\"\ndeclare -a y=([0]=\"3\" [1]=\"7\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"3\" [1]=\"7\")\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[1]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[1] declare -A y=([a]=3); i=0; x=5",
    "source": "x=(old more); declare -A y=([a]=3); i=0; declare -n z=y; f(){ local -n x='y[1]'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[1]\"\ndeclare -A y=([a]=\"3\" )\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -A y=([a]=\"3\" )\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[1]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[1] declare -A y=([a]=3); i=0; x+=2",
    "source": "x=(old more); declare -A y=([a]=3); i=0; declare -n z=y; f(){ local -n x='y[1]'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[1]\"\ndeclare -A y=([a]=\"3\" )\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -A y=([a]=\"3\" )\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[1]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[1] declare -ir y=3; i=0; x=5",
    "source": "x=(old more); declare -ir y=3; i=0; declare -n z=y; f(){ local -n x='y[1]'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[1]\"\ndeclare -ir y=\"3\"\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -ir y=\"3\"\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[1]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[1] declare -ir y=3; i=0; x+=2",
    "source": "x=(old more); declare -ir y=3; i=0; declare -n z=y; f(){ local -n x='y[1]'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[1]\"\ndeclare -ir y=\"3\"\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -ir y=\"3\"\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[1]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[i++] y=(3 7); i=0; x=5",
    "source": "x=(old more); y=(3 7); i=0; declare -n z=y; f(){ local -n x='y[i++]'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[i++]\"\ndeclare -a y=([0]=\"3\" [1]=\"7\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"3\" [1]=\"7\")\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[i++]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[i++] y=(3 7); i=0; x+=2",
    "source": "x=(old more); y=(3 7); i=0; declare -n z=y; f(){ local -n x='y[i++]'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[i++]\"\ndeclare -a y=([0]=\"3\" [1]=\"7\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"3\" [1]=\"7\")\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[i++]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[i++] declare -A y=([a]=3); i=0; x=5",
    "source": "x=(old more); declare -A y=([a]=3); i=0; declare -n z=y; f(){ local -n x='y[i++]'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[i++]\"\ndeclare -A y=([a]=\"3\" )\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -A y=([a]=\"3\" )\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[i++]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[i++] declare -A y=([a]=3); i=0; x+=2",
    "source": "x=(old more); declare -A y=([a]=3); i=0; declare -n z=y; f(){ local -n x='y[i++]'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[i++]\"\ndeclare -A y=([a]=\"3\" )\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -A y=([a]=\"3\" )\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[i++]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[i++] declare -ir y=3; i=0; x=5",
    "source": "x=(old more); declare -ir y=3; i=0; declare -n z=y; f(){ local -n x='y[i++]'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[i++]\"\ndeclare -ir y=\"3\"\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -ir y=\"3\"\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[i++]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[i++] declare -ir y=3; i=0; x+=2",
    "source": "x=(old more); declare -ir y=3; i=0; declare -n z=y; f(){ local -n x='y[i++]'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[i++]\"\ndeclare -ir y=\"3\"\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -ir y=\"3\"\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[i++]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[$(printf 1)] y=(3 7); i=0; x=5",
    "source": "x=(old more); y=(3 7); i=0; declare -n z=y; f(){ local -n x='y[$(printf 1)]'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[\\$(printf 1)]\"\ndeclare -a y=([0]=\"3\" [1]=\"7\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"3\" [1]=\"7\")\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[$(printf 1)]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[$(printf 1)] y=(3 7); i=0; x+=2",
    "source": "x=(old more); y=(3 7); i=0; declare -n z=y; f(){ local -n x='y[$(printf 1)]'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[\\$(printf 1)]\"\ndeclare -a y=([0]=\"3\" [1]=\"7\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"3\" [1]=\"7\")\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[$(printf 1)]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[$(printf 1)] declare -A y=([a]=3); i=0; x=5",
    "source": "x=(old more); declare -A y=([a]=3); i=0; declare -n z=y; f(){ local -n x='y[$(printf 1)]'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[\\$(printf 1)]\"\ndeclare -A y=([a]=\"3\" )\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -A y=([a]=\"3\" )\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[$(printf 1)]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[$(printf 1)] declare -A y=([a]=3); i=0; x+=2",
    "source": "x=(old more); declare -A y=([a]=3); i=0; declare -n z=y; f(){ local -n x='y[$(printf 1)]'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[\\$(printf 1)]\"\ndeclare -A y=([a]=\"3\" )\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -A y=([a]=\"3\" )\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[$(printf 1)]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[$(printf 1)] declare -ir y=3; i=0; x=5",
    "source": "x=(old more); declare -ir y=3; i=0; declare -n z=y; f(){ local -n x='y[$(printf 1)]'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[\\$(printf 1)]\"\ndeclare -ir y=\"3\"\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -ir y=\"3\"\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[$(printf 1)]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y[$(printf 1)] declare -ir y=3; i=0; x+=2",
    "source": "x=(old more); declare -ir y=3; i=0; declare -n z=y; f(){ local -n x='y[$(printf 1)]'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y[\\$(printf 1)]\"\ndeclare -ir y=\"3\"\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -ir y=\"3\"\ndeclare -- i=\"0\"\n",
    "stderr": "environment: line 1: declare: `y[$(printf 1)]': not a valid identifier\n",
    "status": 0
  },
  {
    "name": "y y=(3 7); i=0; x=5",
    "source": "x=(old more); y=(3 7); i=0; declare -n z=y; f(){ local -n x='y'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y\"\ndeclare -a y=([0]=\"5\" [1]=\"7\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\" [1]=\"7\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "y y=(3 7); i=0; x+=2",
    "source": "x=(old more); y=(3 7); i=0; declare -n z=y; f(){ local -n x='y'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y\"\ndeclare -a y=([0]=\"32\" [1]=\"7\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"32\" [1]=\"7\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "y declare -A y=([a]=3); i=0; x=5",
    "source": "x=(old more); declare -A y=([a]=3); i=0; declare -n z=y; f(){ local -n x='y'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y\"\ndeclare -a y=([0]=\"5\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "y declare -A y=([a]=3); i=0; x+=2",
    "source": "x=(old more); declare -A y=([a]=3); i=0; declare -n z=y; f(){ local -n x='y'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y\"\ndeclare -a y=([0]=\"2\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"2\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "y declare -ir y=3; i=0; x=5",
    "source": "x=(old more); declare -ir y=3; i=0; declare -n z=y; f(){ local -n x='y'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y\"\ndeclare -air y=([0]=\"5\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -air y=([0]=\"5\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "y declare -ir y=3; i=0; x+=2",
    "source": "x=(old more); declare -ir y=3; i=0; declare -n z=y; f(){ local -n x='y'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"y\"\ndeclare -air y=([0]=\"5\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -air y=([0]=\"5\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "z y=(3 7); i=0; x=5",
    "source": "x=(old more); y=(3 7); i=0; declare -n z=y; f(){ local -n x='z'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"z\"\ndeclare -a y=([0]=\"5\" [1]=\"7\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\" [1]=\"7\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "z y=(3 7); i=0; x+=2",
    "source": "x=(old more); y=(3 7); i=0; declare -n z=y; f(){ local -n x='z'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"z\"\ndeclare -a y=([0]=\"32\" [1]=\"7\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"32\" [1]=\"7\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "z declare -A y=([a]=3); i=0; x=5",
    "source": "x=(old more); declare -A y=([a]=3); i=0; declare -n z=y; f(){ local -n x='z'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"z\"\ndeclare -a y=([0]=\"5\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "z declare -A y=([a]=3); i=0; x+=2",
    "source": "x=(old more); declare -A y=([a]=3); i=0; declare -n z=y; f(){ local -n x='z'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"z\"\ndeclare -a y=([0]=\"2\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"2\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "z declare -ir y=3; i=0; x=5",
    "source": "x=(old more); declare -ir y=3; i=0; declare -n z=y; f(){ local -n x='z'; declare -g x=5; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"z\"\ndeclare -air y=([0]=\"5\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -air y=([0]=\"5\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "z declare -ir y=3; i=0; x+=2",
    "source": "x=(old more); declare -ir y=3; i=0; declare -n z=y; f(){ local -n x='z'; declare -g x+=2; printf \"status:%s\\n\" \"$?\"; declare -p x y i; }; f; declare -p x y i",
    "stdout": "status:0\ndeclare -n x=\"z\"\ndeclare -air y=([0]=\"5\")\ndeclare -- i=\"0\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -air y=([0]=\"5\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain x=(old more); y=3; f(){ local -n x=y; declare -g x=5 x+=2; declare -p x y; }; f; declare -p x y",
    "source": "x=(old more); y=3; f(){ local -n x=y; declare -g x=5 x+=2; declare -p x y; }; f; declare -p x y",
    "stdout": "declare -n x=\"y\"\ndeclare -a y=([0]=\"52\")\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"52\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain x=(old more); y=3; f(){ local -i -n x=y; declare -g x=1+2; declare -p x y; }; f; declare -p x y",
    "source": "x=(old more); y=3; f(){ local -i -n x=y; declare -g x=1+2; declare -p x y; }; f; declare -p x y",
    "stdout": "declare -ai x=([0]=\"3\")\ndeclare -- y=\"3\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -- y=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain x=(old more); y=3; f(){ local -n x=y; declare -gx x=5; declare -p x y; }; f; declare -p x y",
    "source": "x=(old more); y=3; f(){ local -n x=y; declare -gx x=5; declare -p x y; }; f; declare -p x y",
    "stdout": "declare -n x=\"y\"\ndeclare -a y=([0]=\"5\")\ndeclare -ax x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain x=(old more); y=3; f(){ local -n x=y; declare -gr x=5; declare -p x y; }; f; declare -p x y",
    "source": "x=(old more); y=3; f(){ local -n x=y; declare -gr x=5; declare -p x y; }; f; declare -p x y",
    "stdout": "declare -n x=\"y\"\ndeclare -a y=([0]=\"5\")\ndeclare -ar x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain x=(old more); y=3; declare -n z=y; f(){ local -n x=z; declare -g x=5 x+=2; declare -p x y; }; f; declare -p x y",
    "source": "x=(old more); y=3; declare -n z=y; f(){ local -n x=z; declare -g x=5 x+=2; declare -p x y; }; f; declare -p x y",
    "stdout": "declare -n x=\"z\"\ndeclare -a y=([0]=\"52\")\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"52\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain x=(old more); y=3; declare -n z=y; f(){ local -i -n x=z; declare -g x=1+2; declare -p x y; }; f; declare -p x y",
    "source": "x=(old more); y=3; declare -n z=y; f(){ local -i -n x=z; declare -g x=1+2; declare -p x y; }; f; declare -p x y",
    "stdout": "declare -ai x=([0]=\"3\")\ndeclare -- y=\"3\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -- y=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain x=(old more); y=3; declare -n z=y; f(){ local -n x=z; declare -gx x=5; declare -p x y; }; f; declare -p x y",
    "source": "x=(old more); y=3; declare -n z=y; f(){ local -n x=z; declare -gx x=5; declare -p x y; }; f; declare -p x y",
    "stdout": "declare -n x=\"z\"\ndeclare -a y=([0]=\"5\")\ndeclare -ax x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain x=(old more); y=3; declare -n z=y; f(){ local -n x=z; declare -gr x=5; declare -p x y; }; f; declare -p x y",
    "source": "x=(old more); y=3; declare -n z=y; f(){ local -n x=z; declare -gr x=5; declare -p x y; }; f; declare -p x y",
    "stdout": "declare -n x=\"z\"\ndeclare -a y=([0]=\"5\")\ndeclare -ar x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain x=(old more); declare -n y=x; f(){ local -n x=y; declare -g x=5 x+=2; declare -p x y; }; f; declare -p x y",
    "source": "x=(old more); declare -n y=x; f(){ local -n x=y; declare -g x=5 x+=2; declare -p x y; }; f; declare -p x y",
    "stdout": "declare -n x=\"y\"\ndeclare -n y=\"x\"\ndeclare -a x=([0]=\"52\" [1]=\"more\")\ndeclare -n y=\"x\"\n",
    "stderr": "environment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "chain x=(old more); declare -n y=x; f(){ local -i -n x=y; declare -g x=1+2; declare -p x y; }; f; declare -p x y",
    "source": "x=(old more); declare -n y=x; f(){ local -i -n x=y; declare -g x=1+2; declare -p x y; }; f; declare -p x y",
    "stdout": "declare -ai x=([0]=\"3\")\ndeclare -n y=\"x\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain x=(old more); declare -n y=x; f(){ local -n x=y; declare -gx x=5; declare -p x y; }; f; declare -p x y",
    "source": "x=(old more); declare -n y=x; f(){ local -n x=y; declare -gx x=5; declare -p x y; }; f; declare -p x y",
    "stdout": "declare -n x=\"y\"\ndeclare -n y=\"x\"\ndeclare -ax x=([0]=\"5\" [1]=\"more\")\ndeclare -n y=\"x\"\n",
    "stderr": "environment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "chain x=(old more); declare -n y=x; f(){ local -n x=y; declare -gr x=5; declare -p x y; }; f; declare -p x y",
    "source": "x=(old more); declare -n y=x; f(){ local -n x=y; declare -gr x=5; declare -p x y; }; f; declare -p x y",
    "stdout": "declare -n x=\"y\"\ndeclare -n y=\"x\"\ndeclare -ar x=([0]=\"5\" [1]=\"more\")\ndeclare -n y=\"x\"\n",
    "stderr": "environment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "chain a=(old more); y=3; declare -n x=a; f(){ local -n a=y; declare -g x=5 x+=2; declare -p a y; }; f; declare -p a y",
    "source": "a=(old more); y=3; declare -n x=a; f(){ local -n a=y; declare -g x=5 x+=2; declare -p a y; }; f; declare -p a y",
    "stdout": "declare -n a=\"y\"\ndeclare -a y=([0]=\"52\")\ndeclare -a a=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"52\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain a=(old more); y=3; declare -n x=a; f(){ local -i -n a=y; declare -g x=1+2; declare -p a y; }; f; declare -p a y",
    "source": "a=(old more); y=3; declare -n x=a; f(){ local -i -n a=y; declare -g x=1+2; declare -p a y; }; f; declare -p a y",
    "stdout": "declare -ai a=([0]=\"3\")\ndeclare -- y=\"3\"\ndeclare -a a=([0]=\"old\" [1]=\"more\")\ndeclare -- y=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain a=(old more); y=3; declare -n x=a; f(){ local -n a=y; declare -gx x=5; declare -p a y; }; f; declare -p a y",
    "source": "a=(old more); y=3; declare -n x=a; f(){ local -n a=y; declare -gx x=5; declare -p a y; }; f; declare -p a y",
    "stdout": "declare -n a=\"y\"\ndeclare -a y=([0]=\"5\")\ndeclare -ax a=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "chain a=(old more); y=3; declare -n x=a; f(){ local -n a=y; declare -gr x=5; declare -p a y; }; f; declare -p a y",
    "source": "a=(old more); y=3; declare -n x=a; f(){ local -n a=y; declare -gr x=5; declare -p a y; }; f; declare -p a y",
    "stdout": "declare -n a=\"y\"\ndeclare -a y=([0]=\"5\")\ndeclare -ar a=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([0]=\"5\")\n",
    "stderr": "",
    "status": 0
  }
];
// Recorded using Bash. Circular-reference warning repetition varies by operation.
for (const fixture of cases) test('global declaration visible array destination: ' + fixture.name, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxLoopIterations: 2 } });
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.deepEqual(new Set(new TextDecoder().decode(execution.result.stderr).trim().split('\n')),
      new Set(fixture.stderr.trim().split('\n').map(line => line.startsWith('environment: line 1: ') ? line.slice('environment: line 1: '.length) : line)));
    assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});

test('global declaration snapshots validate the selected visible array destination', async () => {
  const source = 'x=(old); y=3; f(){ local -n x=y; declare -g x=5; }; f';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let snapshot: string | undefined;
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-array-assignment' && event.name === 'y') { snapshot = execution.snapshot(); break; }
    }
    assert.ok(snapshot);
    for (const visible of [{ name: 'bad[', base: null }, { name: 'y', base: '' }, { name: 'y', base: null, local: 0 }, { name: 'y', base: null, local: 999 }, false]) {
      const state = JSON.parse(snapshot); state.frames.at(-1).visible = visible;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }));
    }
    const state = JSON.parse(snapshot); state.version = 158;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }));
  } finally { await fs.destroy(); }
});

test('global declaration writes retain their destination when a signal retargets the visible nameref', async () => {
  const source = 'x=(old); y=first; z=second; trap "local -n x=z" USR1; f(){ local -n x=y; declare -g x+=tail; }; f; declare -p x y z';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands }), sent = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'before-array-assignment' && event.name === 'y') { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(sent); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -a x=([0]="old")\ndeclare -a y=([0]="firsttail")\ndeclare -- z="second"\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
