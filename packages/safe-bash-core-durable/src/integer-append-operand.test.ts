import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 behavior for separate integer append operands.
const cases = [
  {"source":"i=1; printf before; declare -i x=7; x+='5'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,50,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; x+='1+2'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; x+='(3)'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; x+='7)'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[55,41,58,32,115,121,110,116,97,120,32,101,114,114,111,114,32,105,110,32,101,120,112,114,101,115,115,105,111,110,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,41,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; x+='(7'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[40,55,58,32,109,105,115,115,105,110,103,32,96,41,39,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,55,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; x+='bad]'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[98,97,100,93,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,105,110,118,97,108,105,100,32,97,114,105,116,104,109,101,116,105,99,32,111,112,101,114,97,116,111,114,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,93,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; x+='2**'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[50,42,42,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,111,112,101,114,97,110,100,32,101,120,112,101,99,116,101,100,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,42,42,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; x+='i++'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,56,58,50,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; x+='i+=2'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,51,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; x+='missing'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,55,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; x+='x=4'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,49,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; x+='9223372036854775807'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,45,57,50,50,51,51,55,50,48,51,54,56,53,52,55,55,53,56,48,50,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; declare x+='5'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,50,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; declare x+='1+2'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; declare x+='(3)'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; declare x+='7)'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[100,101,99,108,97,114,101,58,32,55,41,58,32,115,121,110,116,97,120,32,101,114,114,111,114,32,105,110,32,101,120,112,114,101,115,115,105,111,110,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,41,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; declare x+='(7'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[100,101,99,108,97,114,101,58,32,40,55,58,32,109,105,115,115,105,110,103,32,96,41,39,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,55,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; declare x+='bad]'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[100,101,99,108,97,114,101,58,32,98,97,100,93,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,105,110,118,97,108,105,100,32,97,114,105,116,104,109,101,116,105,99,32,111,112,101,114,97,116,111,114,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,93,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; declare x+='2**'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[100,101,99,108,97,114,101,58,32,50,42,42,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,111,112,101,114,97,110,100,32,101,120,112,101,99,116,101,100,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,42,42,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; declare x+='i++'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,56,58,50,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; declare x+='i+=2'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,51,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; declare x+='missing'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,55,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; declare x+='x=4'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,49,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; declare x+='9223372036854775807'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,45,57,50,50,51,51,55,50,48,51,54,56,53,52,55,55,53,56,48,50,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; export x+='5'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,50,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; export x+='1+2'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; export x+='(3)'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; export x+='7)'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[101,120,112,111,114,116,58,32,55,41,58,32,115,121,110,116,97,120,32,101,114,114,111,114,32,105,110,32,101,120,112,114,101,115,115,105,111,110,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,41,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; export x+='(7'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[101,120,112,111,114,116,58,32,40,55,58,32,109,105,115,115,105,110,103,32,96,41,39,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,55,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; export x+='bad]'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[101,120,112,111,114,116,58,32,98,97,100,93,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,105,110,118,97,108,105,100,32,97,114,105,116,104,109,101,116,105,99,32,111,112,101,114,97,116,111,114,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,93,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; export x+='2**'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[101,120,112,111,114,116,58,32,50,42,42,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,111,112,101,114,97,110,100,32,101,120,112,101,99,116,101,100,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,42,42,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; export x+='i++'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,56,58,50,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; export x+='i+=2'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,51,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; export x+='missing'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,55,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; export x+='x=4'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,49,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; export x+='9223372036854775807'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,45,57,50,50,51,51,55,50,48,51,54,56,53,52,55,55,53,56,48,50,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; readonly x+='5'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,50,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; readonly x+='1+2'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; readonly x+='(3)'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; readonly x+='7)'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[114,101,97,100,111,110,108,121,58,32,55,41,58,32,115,121,110,116,97,120,32,101,114,114,111,114,32,105,110,32,101,120,112,114,101,115,115,105,111,110,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,41,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; readonly x+='(7'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[114,101,97,100,111,110,108,121,58,32,40,55,58,32,109,105,115,115,105,110,103,32,96,41,39,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,55,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; readonly x+='bad]'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[114,101,97,100,111,110,108,121,58,32,98,97,100,93,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,105,110,118,97,108,105,100,32,97,114,105,116,104,109,101,116,105,99,32,111,112,101,114,97,116,111,114,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,93,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; readonly x+='2**'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[114,101,97,100,111,110,108,121,58,32,50,42,42,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,111,112,101,114,97,110,100,32,101,120,112,101,99,116,101,100,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,42,42,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -i x=7; readonly x+='i++'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,56,58,50,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; readonly x+='i+=2'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,51,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; readonly x+='missing'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,55,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; readonly x+='x=4'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,49,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -i x=7; readonly x+='9223372036854775807'; printf '<%s:%s>' \"$x\" \"$i\"","stdout":[98,101,102,111,114,101,60,45,57,50,50,51,51,55,50,48,51,54,56,53,52,55,55,53,56,48,50,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -ai a=(7); a[0]+='5'; printf '<%s:%s>' \"${a[0]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,50,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -ai a=(7); a[0]+='1+2'; printf '<%s:%s>' \"${a[0]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -ai a=(7); a[0]+='(3)'; printf '<%s:%s>' \"${a[0]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -ai a=(7); a[0]+='7)'; printf '<%s:%s>' \"${a[0]}\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[55,41,58,32,115,121,110,116,97,120,32,101,114,114,111,114,32,105,110,32,101,120,112,114,101,115,115,105,111,110,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,41,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -ai a=(7); a[0]+='(7'; printf '<%s:%s>' \"${a[0]}\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[40,55,58,32,109,105,115,115,105,110,103,32,96,41,39,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,55,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -ai a=(7); a[0]+='bad]'; printf '<%s:%s>' \"${a[0]}\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[98,97,100,93,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,105,110,118,97,108,105,100,32,97,114,105,116,104,109,101,116,105,99,32,111,112,101,114,97,116,111,114,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,93,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -ai a=(7); a[0]+='2**'; printf '<%s:%s>' \"${a[0]}\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[50,42,42,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,111,112,101,114,97,110,100,32,101,120,112,101,99,116,101,100,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,42,42,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -ai a=(7); a[0]+='i++'; printf '<%s:%s>' \"${a[0]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,56,58,50,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -ai a=(7); a[0]+='i+=2'; printf '<%s:%s>' \"${a[0]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,51,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -ai a=(7); a[0]+='missing'; printf '<%s:%s>' \"${a[0]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,55,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -ai a=(7); a[0]+='x=4'; printf '<%s:%s>' \"${a[0]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,49,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -ai a=(7); a[0]+='9223372036854775807'; printf '<%s:%s>' \"${a[0]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,45,57,50,50,51,51,55,50,48,51,54,56,53,52,55,55,53,56,48,50,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -Ai a=([key]=7); a[key]+='5'; printf '<%s:%s>' \"${a[key]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,50,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -Ai a=([key]=7); a[key]+='1+2'; printf '<%s:%s>' \"${a[key]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -Ai a=([key]=7); a[key]+='(3)'; printf '<%s:%s>' \"${a[key]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -Ai a=([key]=7); a[key]+='7)'; printf '<%s:%s>' \"${a[key]}\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[55,41,58,32,115,121,110,116,97,120,32,101,114,114,111,114,32,105,110,32,101,120,112,114,101,115,115,105,111,110,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,41,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -Ai a=([key]=7); a[key]+='(7'; printf '<%s:%s>' \"${a[key]}\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[40,55,58,32,109,105,115,115,105,110,103,32,96,41,39,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,55,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -Ai a=([key]=7); a[key]+='bad]'; printf '<%s:%s>' \"${a[key]}\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[98,97,100,93,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,105,110,118,97,108,105,100,32,97,114,105,116,104,109,101,116,105,99,32,111,112,101,114,97,116,111,114,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,93,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -Ai a=([key]=7); a[key]+='2**'; printf '<%s:%s>' \"${a[key]}\" \"$i\"","stdout":[98,101,102,111,114,101],"stderr":[50,42,42,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,111,112,101,114,97,110,100,32,101,120,112,101,99,116,101,100,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,42,42,34,41,10],"status":1},
  {"source":"i=1; printf before; declare -Ai a=([key]=7); a[key]+='i++'; printf '<%s:%s>' \"${a[key]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,56,58,50,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -Ai a=([key]=7); a[key]+='i+=2'; printf '<%s:%s>' \"${a[key]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,48,58,51,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -Ai a=([key]=7); a[key]+='missing'; printf '<%s:%s>' \"${a[key]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,55,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -Ai a=([key]=7); a[key]+='x=4'; printf '<%s:%s>' \"${a[key]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,49,49,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; printf before; declare -Ai a=([key]=7); a[key]+='9223372036854775807'; printf '<%s:%s>' \"${a[key]}\" \"$i\"","stdout":[98,101,102,111,114,101,60,45,57,50,50,51,51,55,50,48,51,54,56,53,52,55,55,53,56,48,50,58,49,62],"stderr":[],"status":0},
  {"source":"i=1; x=\"i++\"; declare -i x; x+=\"i++\"; printf \"%s:%s\" \"$x\" \"$i\"","stdout":[51,58,51],"stderr":[],"status":0},
  {"source":"x=\"bad]\"; declare -i x; x+=\"5\"; printf after","stdout":[],"stderr":[98,97,100,93,58,32,115,121,110,116,97,120,32,101,114,114,111,114,58,32,105,110,118,97,108,105,100,32,97,114,105,116,104,109,101,116,105,99,32,111,112,101,114,97,116,111,114,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,93,34,41,10],"status":1},
  {"source":"set -u; declare -i x=7; x+=missing; printf after","stdout":[],"stderr":[109,105,115,115,105,110,103,58,32,117,110,98,111,117,110,100,32,118,97,114,105,97,98,108,101,10],"status":127},
  {"source":"declare -i x=9223372036854775807; x+=1; printf \"%s\" \"$x\"","stdout":[45,57,50,50,51,51,55,50,48,51,54,56,53,52,55,55,53,56,48,56],"stderr":[],"status":0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`integer append operand ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let steps = 0; steps < 900 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual([...execution.result.stdout], fixture.stdout);
    assert.deepEqual([...execution.result.stderr], fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});


for (const array of [false, true]) for (const declaration of [false, true]) test(`integer append retains its evaluated base across signals: array=${array}, declaration=${declaration}`, async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', execute(context) { calls.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const target = array ? 'a[0]' : 'x';
  const source = `record before; i=1; ${array ? "a=('i++'); declare -ai a" : "x='i++'; declare -i x"}; trap 'i=10; record signal' USR1; ${declaration ? 'declare ' : ''}${target}+='i++'; record after; printf '%s:%s' "\${${target}}" "$i"`;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false, finished = false;
  try {
    for (let steps = 0; steps < 600 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step(), state = JSON.parse(execution.snapshot()), frame = state.frames.at(-1);
      if (!signalled && event.kind === 'before-integer-value' && frame?.addend === '1') {
        assert.equal(state.variables.i, '2'); assert.deepEqual(calls, ['before']);
        const previous = JSON.parse(execution.snapshot()); previous.version = 316;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(previous), { fs, commands }), /snapshot/i);
        for (const change of ['number', 'base']) {
          const changed = JSON.parse(execution.snapshot());
          if (change === 'number') changed.frames.at(-1).addend = 'not-a-number';
          else delete changed.frames.at(-2).integer.base;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands }), /snapshot/i);
        }
        execution.deliverSignal('USR1'); signalled = true;
      }
      if (signalled && event.kind === 'before-integer-write' && frame?.addend === '1') {
        const changed = JSON.parse(execution.snapshot()); changed.frames.at(-2).integer.value = '99';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands }), /snapshot/i);
        finished = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(signalled, true); assert.equal(finished, true); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(calls, ['before', 'signal', 'after']);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '11:11');
  } finally { await fs.destroy(); }
});
