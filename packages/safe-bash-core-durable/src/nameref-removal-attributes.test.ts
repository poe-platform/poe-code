import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Compact Bash results recorded before implementation.
const cases = [
  {"source":"a=old;declare +n a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"old\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"new\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"oldnew\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -x a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -x a=\"old\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -x a=\"new\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -x a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -x a=\"oldnew\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -x a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -x a=\"\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -r a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -r a=\"old\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -r a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -r a=\"new\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -r a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -r a=\"oldnew\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -r a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -r a=\"\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -i a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -i a=\"old\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -i a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -i a=\"0\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -i a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -i a=\"0\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -i a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -i a=\"0\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -u a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -u a=\"old\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -u a=\"NEW\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -u a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -u a=\"OLDNEW\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"a=old;declare +n -u a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -u a=\"\"\n","stderr":"declare: target: not found\n","status":1},
  {"source":"declare -n a=target; target=old;declare +n a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -- target=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -- target=\"new\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -- target=\"oldnew\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -- target=\"\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -x a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -x target=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -x target=\"new\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -x a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -x target=\"oldnew\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -x a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -x target=\"\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -r a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -r target=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -r a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -r target=\"new\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -r a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -r target=\"oldnew\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -r a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -r target=\"\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -i a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -i target=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -i a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -i target=\"0\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -i a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -i target=\"0\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -i a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -i target=\"0\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -u a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -u target=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -u target=\"NEW\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -u a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -u target=\"OLDNEW\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;declare +n -u a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -u target=\"\"\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -a target=([0]=\"zero\" [1]=\"old\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -a target=([0]=\"zero\" [1]=\"new\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -a target=([0]=\"zero\" [1]=\"oldnew\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -a target=([0]=\"zero\" [1]=\"\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -x a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -ax target=([0]=\"zero\" [1]=\"old\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -ax target=([0]=\"zero\" [1]=\"new\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -x a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -ax target=([0]=\"zero\" [1]=\"oldnew\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -x a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -ax target=([0]=\"zero\" [1]=\"\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -r a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -ar target=([0]=\"zero\" [1]=\"old\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -i a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -ai target=([0]=\"zero\" [1]=\"old\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -i a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -ai target=([0]=\"zero\" [1]=\"0\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -i a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -ai target=([0]=\"zero\" [1]=\"0\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -i a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -ai target=([0]=\"zero\" [1]=\"0\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -u a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -au target=([0]=\"zero\" [1]=\"old\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -au target=([0]=\"zero\" [1]=\"NEW\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -u a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -au target=([0]=\"zero\" [1]=\"OLDNEW\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[1]\"; target=(zero old);declare +n -u a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target[1]\"\ndeclare -au target=([0]=\"zero\" [1]=\"\")\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -x a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -irx target=\"7\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -x a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -x a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -r a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -r a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -r a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -r a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -i a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -i a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -i a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -i a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -u a; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -iru target=\"7\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -u a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -u a=; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target;declare +n -x a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -x target\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target;declare +n -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -x target=\"new\"\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target;declare +n +x a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -- target\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target;declare +n +x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -- target=\"new\"\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target;declare +n -t a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -t target\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target;declare +n -t a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -t target=\"new\"\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target;declare +n +i a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -- target\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target;declare +n +i a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -- target=\"new\"\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target;declare +n +u a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -- target\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target;declare +n +u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -- target=\"new\"\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target;declare +n -a a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -a target\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target;declare +n -a a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -a target=([0]=\"new\")\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -n target=last; last=old;declare +n -x a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -n a=\"target\"\ndeclare -- target=\"last\"\ndeclare -x last=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -n target=last; last=old;declare +n -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -n a=\"target\"\ndeclare -- target=\"last\"\ndeclare -x last=\"new\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -n target=last; last=old;declare +n +x a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -n a=\"target\"\ndeclare -- target=\"last\"\ndeclare -- last=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -n target=last; last=old;declare +n +x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -n a=\"target\"\ndeclare -- target=\"last\"\ndeclare -- last=\"new\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -n target=last; last=old;declare +n -t a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -n a=\"target\"\ndeclare -- target=\"last\"\ndeclare -t last=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -n target=last; last=old;declare +n -t a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -n a=\"target\"\ndeclare -- target=\"last\"\ndeclare -t last=\"new\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -n target=last; last=old;declare +n +i a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -n a=\"target\"\ndeclare -- target=\"last\"\ndeclare -- last=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -n target=last; last=old;declare +n +i a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -n a=\"target\"\ndeclare -- target=\"last\"\ndeclare -- last=\"new\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -n target=last; last=old;declare +n +u a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -n a=\"target\"\ndeclare -- target=\"last\"\ndeclare -- last=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -n target=last; last=old;declare +n +u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -n a=\"target\"\ndeclare -- target=\"last\"\ndeclare -- last=\"new\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -n target=last; last=old;declare +n -a a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -n a=\"target\"\ndeclare -- target=\"last\"\ndeclare -a last=([0]=\"old\")\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -n target=last; last=old;declare +n -a a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -n a=\"target\"\ndeclare -- target=\"last\"\ndeclare -a last=([0]=\"new\")\n","stderr":"","status":0},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -x a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -irx target=\"7\"\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\ndeclare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -ir target=7;declare +n +x a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -ir target=7;declare +n +x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\ndeclare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -t a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -irt target=\"7\"\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -t a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\ndeclare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -ir target=7;declare +n +i a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -r target=\"7\"\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -ir target=7;declare +n +i a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\ndeclare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -ir target=7;declare +n +u a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -ir target=7;declare +n +u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\ndeclare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -a a; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:0\ndeclare -- a=\"target\"\ndeclare -air target=([0]=\"7\")\n","stderr":"declare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -ir target=7;declare +n -a a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target last","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -ir target=\"7\"\n","stderr":"declare: a: readonly variable\ndeclare: last: not found\n","status":1},
  {"source":"declare -n a=target; declare -r target=old;declare -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -r target=\"old\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -r target=old;declare -x a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -r target=\"old\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -r target=old;declare +n -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -r target=\"old\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -r target=old;declare +n -x a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -r target=\"old\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -r target=old;declare -u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -r target=\"old\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -r target=old;declare -u a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -r target=\"old\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -r target=old;declare +n -u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -r target=\"old\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=target; declare -r target=old;declare +n -u a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target\"\ndeclare -r target=\"old\"\n","stderr":"declare: a: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[1]\"; declare -ar target=(zero old);declare -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target[1]\"\ndeclare -ar target=([0]=\"zero\" [1]=\"old\")\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[1]\"; declare -ar target=(zero old);declare -x a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target[1]\"\ndeclare -ar target=([0]=\"zero\" [1]=\"old\")\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[1]\"; declare -ar target=(zero old);declare +n -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -- a=\"target[1]\"\ndeclare -ar target=([0]=\"zero\" [1]=\"old\")\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[1]\"; declare -ar target=(zero old);declare +n -x a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -- a=\"target[1]\"\ndeclare -ar target=([0]=\"zero\" [1]=\"old\")\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[1]\"; declare -ar target=(zero old);declare -u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target[1]\"\ndeclare -ar target=([0]=\"zero\" [1]=\"old\")\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[1]\"; declare -ar target=(zero old);declare -u a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target[1]\"\ndeclare -ar target=([0]=\"zero\" [1]=\"old\")\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[1]\"; declare -ar target=(zero old);declare +n -u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -- a=\"target[1]\"\ndeclare -ar target=([0]=\"zero\" [1]=\"old\")\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[1]\"; declare -ar target=(zero old);declare +n -u a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -- a=\"target[1]\"\ndeclare -ar target=([0]=\"zero\" [1]=\"old\")\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[k]\"; declare -Ar target=([k]=old);declare -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target[k]\"\ndeclare -Ar target=([k]=\"old\" )\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[k]\"; declare -Ar target=([k]=old);declare -x a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target[k]\"\ndeclare -Ar target=([k]=\"old\" )\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[k]\"; declare -Ar target=([k]=old);declare +n -x a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -- a=\"target[k]\"\ndeclare -Ar target=([k]=\"old\" )\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[k]\"; declare -Ar target=([k]=old);declare +n -x a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -- a=\"target[k]\"\ndeclare -Ar target=([k]=\"old\" )\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[k]\"; declare -Ar target=([k]=old);declare -u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target[k]\"\ndeclare -Ar target=([k]=\"old\" )\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[k]\"; declare -Ar target=([k]=old);declare -u a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -n a=\"target[k]\"\ndeclare -Ar target=([k]=\"old\" )\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[k]\"; declare -Ar target=([k]=old);declare +n -u a=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -- a=\"target[k]\"\ndeclare -Ar target=([k]=\"old\" )\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=\"target[k]\"; declare -Ar target=([k]=old);declare +n -u a+=new; printf \"status:%s\\n\" \"$?\"; declare -p a target","stdout":"status:1\ndeclare -- a=\"target[k]\"\ndeclare -Ar target=([k]=\"old\" )\n","stderr":"declare: target: readonly variable\n","status":0},
  {"source":"declare -n a=target; target=old;f(){ local -n a=target; local +n -x a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -x a=\"target\"\ndeclare -- target=\"old\"\ndeclare -n a=\"target\"\ndeclare -- target=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;f(){ local -n a=target; local +n -i a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -i a=\"target\"\ndeclare -- target=\"old\"\ndeclare -n a=\"target\"\ndeclare -- target=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;f(){ local -n a=target; local +n -u a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -u a=\"target\"\ndeclare -- target=\"old\"\ndeclare -n a=\"target\"\ndeclare -- target=\"old\"\n","stderr":"","status":0},
  {"source":"shopt -s localvar_inherit; declare -n a=target; target=old;f(){ local +n -x a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -x a=\"target\"\ndeclare -- target=\"old\"\ndeclare -n a=\"target\"\ndeclare -- target=\"old\"\n","stderr":"","status":0},
  {"source":"shopt -s localvar_inherit; declare -n a=target; target=old;f(){ local +n -i a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -i a=\"target\"\ndeclare -- target=\"old\"\ndeclare -n a=\"target\"\ndeclare -- target=\"old\"\n","stderr":"","status":0},
  {"source":"shopt -s localvar_inherit; declare -n a=target; target=old;f(){ local +n -u a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -u a=\"target\"\ndeclare -- target=\"old\"\ndeclare -n a=\"target\"\ndeclare -- target=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;f(){ local a=local; declare -g +n -x a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -- a=\"local\"\ndeclare -x target=\"old\"\ndeclare -- a=\"target\"\ndeclare -x target=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;f(){ local a=local; declare -g +n -i a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -- a=\"local\"\ndeclare -i target=\"old\"\ndeclare -- a=\"target\"\ndeclare -i target=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=target; target=old;f(){ local a=local; declare -g +n -u a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -- a=\"local\"\ndeclare -u target=\"old\"\ndeclare -- a=\"target\"\ndeclare -u target=\"old\"\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[i++]\"; target=(old); i=0;f(){ local -n a=target; local +n -x a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -x a=\"target\"\ndeclare -a target=([0]=\"old\")\ndeclare -n a=\"target[i++]\"\ndeclare -a target=([0]=\"old\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[i++]\"; target=(old); i=0;f(){ local -n a=target; local +n -i a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -i a=\"target\"\ndeclare -a target=([0]=\"old\")\ndeclare -n a=\"target[i++]\"\ndeclare -a target=([0]=\"old\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[i++]\"; target=(old); i=0;f(){ local -n a=target; local +n -u a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -u a=\"target\"\ndeclare -a target=([0]=\"old\")\ndeclare -n a=\"target[i++]\"\ndeclare -a target=([0]=\"old\")\n","stderr":"","status":0},
  {"source":"shopt -s localvar_inherit; declare -n a=\"target[i++]\"; target=(old); i=0;f(){ local +n -x a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -x a=\"target[i++]\"\ndeclare -a target=([0]=\"old\")\ndeclare -n a=\"target[i++]\"\ndeclare -a target=([0]=\"old\")\n","stderr":"","status":0},
  {"source":"shopt -s localvar_inherit; declare -n a=\"target[i++]\"; target=(old); i=0;f(){ local +n -i a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -i a=\"target[i++]\"\ndeclare -a target=([0]=\"old\")\ndeclare -n a=\"target[i++]\"\ndeclare -a target=([0]=\"old\")\n","stderr":"","status":0},
  {"source":"shopt -s localvar_inherit; declare -n a=\"target[i++]\"; target=(old); i=0;f(){ local +n -u a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -u a=\"target[i++]\"\ndeclare -a target=([0]=\"old\")\ndeclare -n a=\"target[i++]\"\ndeclare -a target=([0]=\"old\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[i++]\"; target=(old); i=0;f(){ local a=local; declare -g +n -x a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -- a=\"local\"\ndeclare -ax target=([0]=\"old\")\ndeclare -- a=\"target[i++]\"\ndeclare -ax target=([0]=\"old\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[i++]\"; target=(old); i=0;f(){ local a=local; declare -g +n -i a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -- a=\"local\"\ndeclare -ai target=([0]=\"old\")\ndeclare -- a=\"target[i++]\"\ndeclare -ai target=([0]=\"old\")\n","stderr":"","status":0},
  {"source":"declare -n a=\"target[i++]\"; target=(old); i=0;f(){ local a=local; declare -g +n -u a; printf \"status:%s index:%s\\n\" \"$?\" \"${i-0}\"; declare -p a target; }; f; declare -p a target","stdout":"status:0 index:0\ndeclare -- a=\"local\"\ndeclare -au target=([0]=\"old\")\ndeclare -- a=\"target[i++]\"\ndeclare -au target=([0]=\"old\")\n","stderr":"","status":0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`nameref removal attributes ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let steps = 0; steps < 1600 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands,
        invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings,
        descriptorResolutions: execution.descriptorResolutions, directories: execution.directories, directoryOpenings: execution.directoryOpenings, globStats: execution.globStats });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.deepEqual(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

for (const array of [false, true]) for (const rawSource of [false, true]) test(`nameref removal keeps its selected reference through a signal: array=${array}, rawSource=${rawSource}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const text = array
    ? `declare -n a='items[i++]'; items=(old); i=0; trap 'declare -n a=other; record signal' USR1; record before; declare +n a=new; record observed "\${items[0]}" "$i"; declare -p a; record after`
    : `declare -n a=b; declare -n b=c; declare -i c=7; i=0; trap 'declare -n a=other; record signal' USR1; record before; declare +n a='i++ + 5'; record observed "$b" "$c" "$i"; declare -p a b; record after`;
  const source = rawSource ? new TextEncoder().encode(text) : text;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let steps = 0; steps < 1200 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      const saved = execution.snapshot(), state = JSON.parse(saved) as { frames: { kind: string; namerefRemoval?: { name: string; applied: boolean } }[] };
      const declaration = state.frames.find(frame => frame.kind === 'declaration' && frame.namerefRemoval);
      execution = DurableExecution.restore(source, saved, { fs, commands, invocations: execution.invocations });
      if (!signalled && declaration) {
        assert.deepEqual(rows, [['before']]);
        assert.deepEqual(declaration.namerefRemoval, { name: array ? 'a' : 'b', applied: array });
        execution.deliverSignal('USR1'); signalled = true;
      }
    }
    assert.equal(signalled, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['before'], ['signal'], array ? ['observed', 'new', '1'] : ['observed', 'c', '5', '1'], ['after']]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -n a="other"\n' + (array ? '' : 'declare -- b="c"\n'));
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const mutation of ['missing', 'owner', 'binding', 'name', 'applied', 'repeated', 'flags', 'extra']) test(`nameref removal rejects malformed selection: ${mutation}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute() { calls++; return { exitCode: 0 }; } }]);
  const source = 'declare -n a=b; declare -n b=c; declare -i c=7; declare +n a=2+3; record after';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let state: { frames: Record<string, unknown>[] } | undefined;
    for (let steps = 0; steps < 400; steps++) {
      await execution.step(); state = JSON.parse(execution.snapshot()) as typeof state;
      if (state?.frames.some(frame => frame.namerefRemoval)) break;
    }
    const frame = state?.frames.find(frame => frame.namerefRemoval); assert.ok(frame); assert.ok(state);
    const selection = frame.namerefRemoval as Record<string, unknown>;
    if (mutation === 'missing') delete frame.namerefRemoval;
    else if (mutation === 'owner') { state.frames[0]!.namerefRemoval = selection; delete frame.namerefRemoval; }
    else if (mutation === 'binding') delete frame.binding;
    else if (mutation === 'name') selection.name = 'bad-name';
    else if (mutation === 'applied') selection.applied = 0;
    else if (mutation === 'repeated') selection.applied = true;
    else if (mutation === 'flags') frame.namerefUnset = false;
    else selection.extra = true;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});

for (const capacity of [1, 3]) for (const readonly of [false, true]) test(`nameref removal streams selected attributes and diagnostics: capacity=${capacity}, readonly=${readonly}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `{ declare -n a=target; ${readonly ? 'readonly' : ''} target=old; declare +n -x ${readonly ? 'a=new' : 'a'}; printf "%s\\n" "$?"; declare -p a target; } 2>&1 | while IFS= read -r line; do printf "<%s>" "$line"; done`;
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: capacity } });
    for (let steps = 0; steps < 3000 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), readonly ? '<declare: a: readonly variable><1><declare -n a="target"><declare -r target="old">' : '<0><declare -- a="target"><declare -x target="old">');
    assert.equal(execution.result.stderr.length, 0); assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
