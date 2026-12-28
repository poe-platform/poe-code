import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Compact Bash stdin results; the executable name and line prefix are removed.
const cases = [
  {"source":"x=2; declare -i a=7; a=2+3 export a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,53,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=2+3 export -n a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,32,97,61,34,55,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=2+3 export a=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,57,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=2+3 export a+=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,57,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=2+3 readonly a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,114,120,32,97,61,34,53,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=2+3 declare a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,32,97,61,34,55,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=x++ export a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,50,34,10,51],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=x++ export -n a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,32,97,61,34,55,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=x++ export a=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,57,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=x++ export a+=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,57,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=x++ readonly a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,114,120,32,97,61,34,50,34,10,51],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=x++ declare a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,32,97,61,34,55,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=1/0 export a; declare -p a; printf \"%s\" \"$x\"","stdout":[],"stderr":[101,120,112,111,114,116,58,32,49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"x=2; declare -i a=7; a=1/0 export -n a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,32,97,61,34,55,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=1/0 export a=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,57,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=1/0 export a+=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,57,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=1/0 readonly a; declare -p a; printf \"%s\" \"$x\"","stdout":[],"stderr":[114,101,97,100,111,110,108,121,58,32,49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"x=2; declare -i a=7; a=1/0 declare a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,32,97,61,34,55,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=2+3 export a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,53,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=2+3 export -n a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,32,97,61,40,91,48,93,61,34,55,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=2+3 export a=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,57,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=2+3 export a+=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,57,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=2+3 readonly a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,114,120,32,97,61,40,91,48,93,61,34,53,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=2+3 declare a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,32,97,61,40,91,48,93,61,34,55,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=x++ export a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,50,34,41,10,51],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=x++ export -n a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,32,97,61,40,91,48,93,61,34,55,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=x++ export a=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,57,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=x++ export a+=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,57,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=x++ readonly a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,114,120,32,97,61,40,91,48,93,61,34,50,34,41,10,51],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=x++ declare a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,32,97,61,40,91,48,93,61,34,55,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=1/0 export a; declare -p a; printf \"%s\" \"$x\"","stdout":[],"stderr":[101,120,112,111,114,116,58,32,49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"x=2; declare -ai a=7; a=1/0 export -n a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,32,97,61,40,91,48,93,61,34,55,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=1/0 export a=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,57,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=1/0 export a+=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,57,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=1/0 readonly a; declare -p a; printf \"%s\" \"$x\"","stdout":[],"stderr":[114,101,97,100,111,110,108,121,58,32,49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"x=2; declare -ai a=7; a=1/0 declare a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,32,97,61,40,91,48,93,61,34,55,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=2+3 export a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,53,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=2+3 export -n a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,48,93,61,34,55,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=2+3 export a=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,57,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=2+3 export a+=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,57,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=2+3 readonly a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,120,32,97,61,40,91,48,93,61,34,53,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=2+3 declare a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,48,93,61,34,55,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=x++ export a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,50,34,32,41,10,51],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=x++ export -n a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,48,93,61,34,55,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=x++ export a=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,57,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=x++ export a+=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,57,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=x++ readonly a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,120,32,97,61,40,91,48,93,61,34,50,34,32,41,10,51],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=x++ declare a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,48,93,61,34,55,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=1/0 export a; declare -p a; printf \"%s\" \"$x\"","stdout":[],"stderr":[101,120,112,111,114,116,58,32,49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"x=2; declare -Ai a=7; a=1/0 export -n a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,48,93,61,34,55,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=1/0 export a=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,57,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=1/0 export a+=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,57,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=1/0 readonly a; declare -p a; printf \"%s\" \"$x\"","stdout":[],"stderr":[114,101,97,100,111,110,108,121,58,32,49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"x=2; declare -Ai a=7; a=1/0 declare a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,48,93,61,34,55,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a=prefix export -A a=([key]=3 [key]+=2 [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,48,34,32,91,107,101,121,93,61,34,49,49,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a=prefix export -A a+=([key]=3 [key]+=2 [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,48,34,32,91,107,101,121,93,61,34,57,34,32,41,10],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=x++ export -n a=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,32,97,61,34,57,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=x++ export -n a+=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,32,97,61,34,49,54,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=x++ export a a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,51,34,10,52],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=x++ export a=x++ a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,52,34,10,53],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=x++ export a a=x++; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,52,34,10,53],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=x++ export -n a=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,32,97,61,40,91,48,93,61,34,57,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=x++ export -n a+=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,32,97,61,40,91,48,93,61,34,49,54,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=x++ export a a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,51,34,41,10,52],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=x++ export a=x++ a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,52,34,41,10,53],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=x++ export a a=x++; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,52,34,41,10,53],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=x++ export -n a=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,48,93,61,34,57,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=x++ export -n a+=4+5; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,48,93,61,34,49,54,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=x++ export a a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,51,34,32,41,10,52],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=x++ export a=x++ a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,52,34,32,41,10,53],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=x++ export a a=x++; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,52,34,32,41,10,53],"stderr":[],"status":0},
  {"source":"x=2; declare a=7; a=prefix export a=x++; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,120,32,97,61,34,120,43,43,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare a=7; a=prefix export a=x++ a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,120,32,97,61,34,120,43,43,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare a=7; a=prefix export a=4+5 a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,120,32,97,61,34,52,43,53,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare a=7; a=prefix export -n a=x++; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,45,32,97,61,34,120,43,43,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare a=7; a=prefix export a=1/0; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,120,32,97,61,34,49,47,48,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare a=7; a=prefix export a=a+1; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,120,32,97,61,34,97,43,49,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare a=7; a=prefix export a=1 a=a+1; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,120,32,97,61,34,97,43,49,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=prefix export a=x++; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,51,34,10,52],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=prefix export a=x++ a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,52,34,10,53],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=prefix export a=4+5 a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,57,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=prefix export -n a=x++; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,32,97,61,34,50,34,10,51],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=prefix export a=1/0; declare -p a; printf \"%s\" \"$x\"","stdout":[],"stderr":[101,120,112,111,114,116,58,32,49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"x=2; declare -ai a=7; a=prefix export a=x++; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,51,34,41,10,52],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=prefix export a=x++ a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,52,34,41,10,53],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=prefix export a=4+5 a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,57,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=prefix export -n a=x++; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,32,97,61,40,91,48,93,61,34,50,34,41,10,51],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=prefix export a=1/0; declare -p a; printf \"%s\" \"$x\"","stdout":[],"stderr":[101,120,112,111,114,116,58,32,49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"x=2; declare -Ai a=7; a=prefix export a=x++; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,51,34,32,41,10,52],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=prefix export a=x++ a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,52,34,32,41,10,53],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=prefix export a=4+5 a; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,57,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=prefix export -n a=x++; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,48,93,61,34,50,34,32,41,10,51],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=prefix export a=1/0; declare -p a; printf \"%s\" \"$x\"","stdout":[],"stderr":[101,120,112,111,114,116,58,32,49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"x=2; declare -i a=7; a=prefix export \"a=(a=1)\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,49,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=prefix export \"a=(a=1)+a\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,49,34,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=prefix export \"a=(x=5)+x\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,105,120,32,97,61,34,49,48,34,10,53],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=prefix export \"a=a[0]=2\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,50,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=prefix export \"a=(a=1)\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,49,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=prefix export \"a=(a=1)+a\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,49,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=prefix export \"a=(x=5)+x\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,49,48,34,41,10,53],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=prefix export \"a=a[0]=2\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,50,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=prefix export \"a=(a=1)\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,49,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=prefix export \"a=(a=1)+a\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,49,34,32,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=prefix export \"a=(x=5)+x\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,48,93,61,34,49,48,34,32,41,10,53],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=prefix export \"a=a[0]=2\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,50,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=prefix export \"a=(a[2]=2)+1\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,51,34,32,91,50,93,61,34,50,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=prefix export \"a=(a[0]=2)+1\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,51,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=prefix export \"a=(a[2]=2)+a[2]\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,50,34,32,91,50,93,61,34,50,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -i a=7; a=prefix export \"a=(a[0]=x++)+1\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,52,34,41,10,52],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=prefix export \"a=(a[2]=2)+1\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,51,34,32,91,50,93,61,34,50,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=prefix export \"a=(a[0]=2)+1\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,51,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=prefix export \"a=(a[2]=2)+a[2]\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,50,34,32,91,50,93,61,34,50,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -ai a=7; a=prefix export \"a=(a[0]=x++)+1\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,52,34,41,10,52],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=prefix export \"a=(a[2]=2)+1\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,51,34,32,91,50,93,61,34,50,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=prefix export \"a=(a[0]=2)+1\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,51,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=prefix export \"a=(a[2]=2)+a[2]\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,50,34,32,91,50,93,61,34,50,34,41,10,50],"stderr":[],"status":0},
  {"source":"x=2; declare -Ai a=7; a=prefix export \"a=(a[0]=x++)+1\"; declare -p a; printf \"%s\" \"$x\"","stdout":[100,101,99,108,97,114,101,32,45,97,105,120,32,97,61,40,91,48,93,61,34,52,34,41,10,52],"stderr":[],"status":0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`integer export prefix ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    await mkdirFusePath(fs, '/dev'); await writeFuseFile(fs, '/dev/null', new Uint8Array());
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let steps = 0; steps < 1600 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands,
        invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings,
        descriptorResolutions: execution.descriptorResolutions, directories: execution.directories, directoryOpenings: execution.directoryOpenings, globStats: execution.globStats });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual([...execution.result.stdout], fixture.stdout);
    assert.deepEqual([...execution.result.stderr], fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

// Bash reaches its recursion ceiling for these inputs; the durable core must
// enforce its smaller retained resource budget before publishing a value.
for (const source of ["x=2; declare -i a=7; a=prefix export a=a+1; declare -p a; printf \"%s\" \"$x\"", "x=2; declare -i a=7; a=prefix export a=1 a=a+1; declare -p a; printf \"%s\" \"$x\"", "x=2; declare -ai a=7; a=prefix export a=a+1; declare -p a; printf \"%s\" \"$x\"", "x=2; declare -ai a=7; a=prefix export a=1 a=a+1; declare -p a; printf \"%s\" \"$x\"", "x=2; declare -Ai a=7; a=prefix export a=a+1; declare -p a; printf \"%s\" \"$x\"", "x=2; declare -Ai a=7; a=prefix export a=1 a=a+1; declare -p a; printf \"%s\" \"$x\""]) for (const restore of [false, true]) test(`export recursion respects its retained budget: ${source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands, limits: { maxArithmeticDepth: 4 } });
  try {
    await assert.rejects(async () => {
      for (let steps = 0; steps < 500 && execution.executionState !== 'finished'; steps++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, limits: { maxArithmeticDepth: 1000 } });
      }
    }, /Arithmetic depth limit/);
  } finally { await fs.destroy(); }
});

for (const array of [false, true]) for (const rawSource of [false, true]) test(`export promotion resumes between arithmetic passes: array=${array}, rawSource=${rawSource}`, async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', async execute(context) {
    calls.push(context.args[0]!);
    if (context.args[0] === 'index') await context.stdout.write(new TextEncoder().encode('0'));
    return { exitCode: 0 };
  } }]);
  const text = `record before; x=2; values=(5); declare -${array ? 'ai' : 'i'} a=7; trap 'x=10; record signal' USR1; a=prefix export 'a=x++ + values[$(record index)]'; record after; printf '%s:%s' "$a" "$x"`;
  const source = rawSource ? new TextEncoder().encode(text) : text;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let steps = 0; steps < 1400 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step(), snapshot = JSON.parse(execution.snapshot()), owner = snapshot.frames.at(-2);
      if (!signalled && event.kind === 'before-integer-value' && owner?.kind === 'export' && owner.retaining?.remaining === 1) {
        assert.equal(snapshot.variables.x, '3'); assert.deepEqual(calls, ['before', 'index']);
        const old = JSON.parse(execution.snapshot()); old.version = 321;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(old), { fs, commands }), /snapshot/i);
        for (const change of ['missing', 'count', 'operand', 'mode', 'binding']) {
          const changed = JSON.parse(execution.snapshot()), selected = changed.frames.at(-2);
          if (change === 'missing') delete selected.retaining;
          else if (change === 'count') selected.retaining.remaining = 0;
          else if (change === 'operand') selected.retaining.value = '99';
          else if (change === 'mode') selected.remove = true;
          else delete selected.assignments.a;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands }), /snapshot/i, change);
        }
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(signalled, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(calls, ['before', 'index', 'signal', 'index', 'after']);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '15:11'); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const capacity of [1, 3]) test(`export promotion resumes in bounded pipelines: capacity=${capacity}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = '{ x=2; declare -i a=7; a=prefix export a=x++; printf "%s:%s\\n" "$a" "$x"; } | while IFS= read -r line; do printf "<%s>" "$line"; done';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: capacity } });
    for (let steps = 0; steps < 1600 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '<3:4>'); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
