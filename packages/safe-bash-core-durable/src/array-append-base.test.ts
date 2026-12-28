import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Compact Bash stdin results; the executable name and line prefix are removed.
const cases = [
  {"source":"declare -A a; a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,32,97,61,40,91,107,101,121,93,61,34,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a; a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a; a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,32,97,61,40,91,107,101,121,93,61,34,51,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a; a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,53,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a=([key]=7); a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,32,97,61,40,91,107,101,121,93,61,34,55,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,57,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a=([key]=7); a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,32,97,61,40,91,107,101,121,93,61,34,51,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,53,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a; declare -A a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,32,97,61,40,91,107,101,121,93,61,34,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a; declare -A a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a; declare -A a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,32,97,61,40,91,107,101,121,93,61,34,51,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a; declare -A a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,53,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a=([key]=7); declare -A a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,32,97,61,40,91,107,101,121,93,61,34,55,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); declare -A a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,57,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a=([key]=7); declare -A a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,32,97,61,40,91,107,101,121,93,61,34,51,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); declare -A a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,53,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a; export -A a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,120,32,97,61,40,91,107,101,121,93,61,34,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a; export -A a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,107,101,121,93,61,34,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a; export -A a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,120,32,97,61,40,91,107,101,121,93,61,34,51,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a; export -A a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,107,101,121,93,61,34,53,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a=([key]=7); export -A a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,120,32,97,61,40,91,107,101,121,93,61,34,55,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); export -A a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,107,101,121,93,61,34,57,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a=([key]=7); export -A a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,120,32,97,61,40,91,107,101,121,93,61,34,51,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); export -A a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,107,101,121,93,61,34,53,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a; readonly -A a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,114,32,97,61,40,91,107,101,121,93,61,34,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a; readonly -A a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,32,97,61,40,91,107,101,121,93,61,34,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a; readonly -A a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,114,32,97,61,40,91,107,101,121,93,61,34,51,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a; readonly -A a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,32,97,61,40,91,107,101,121,93,61,34,53,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a=([key]=7); readonly -A a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,114,32,97,61,40,91,107,101,121,93,61,34,55,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); readonly -A a=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,32,97,61,40,91,107,101,121,93,61,34,57,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -A a=([key]=7); readonly -A a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,114,32,97,61,40,91,107,101,121,93,61,34,51,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); readonly -A a+=([key]=3 [key]+=2); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,32,97,61,40,91,107,101,121,93,61,34,53,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a=([key]=3 [key]+='a[key]' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,49,49,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a=([key]=3 [key]+='a[key]++' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,49,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a=([key]=3 [key]+='a[key]+=2' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,49,51,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a=([key]=3 [key]+='a[key]=19' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,50,51,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a=([key]=3 [key]+='1/0' [key]+=4); declare -p a","stdout":[],"stderr":[49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"declare -Ai a=([key]=7); a+=([key]=3 [key]+='a[key]' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,49,48,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a+=([key]=3 [key]+='a[key]++' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,49,48,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a+=([key]=3 [key]+='a[key]+=2' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,49,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a+=([key]=3 [key]+='a[key]=19' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,50,54,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); a+=([key]=3 [key]+='1/0' [key]+=4); declare -p a","stdout":[],"stderr":[49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"declare -Ai a=([key]=7); declare -Ai a=([key]=3 [key]+='a[key]' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,49,49,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); declare -Ai a=([key]=3 [key]+='a[key]++' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,49,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); declare -Ai a=([key]=3 [key]+='a[key]+=2' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,49,51,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); declare -Ai a=([key]=3 [key]+='a[key]=19' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,50,51,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); declare -Ai a=([key]=3 [key]+='1/0' [key]+=4); declare -p a","stdout":[],"stderr":[49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"declare -Ai a=([key]=7); declare -Ai a+=([key]=3 [key]+='a[key]' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,49,48,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); declare -Ai a+=([key]=3 [key]+='a[key]++' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,49,48,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); declare -Ai a+=([key]=3 [key]+='a[key]+=2' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,49,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); declare -Ai a+=([key]=3 [key]+='a[key]=19' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,32,97,61,40,91,107,101,121,93,61,34,50,54,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); declare -Ai a+=([key]=3 [key]+='1/0' [key]+=4); declare -p a","stdout":[],"stderr":[49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"declare -Ai a=([key]=7); export -A a=([key]=3 [key]+='a[key]' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,107,101,121,93,61,34,49,49,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); export -A a=([key]=3 [key]+='a[key]++' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,107,101,121,93,61,34,49,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); export -A a=([key]=3 [key]+='a[key]+=2' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,107,101,121,93,61,34,49,51,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); export -A a=([key]=3 [key]+='a[key]=19' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,107,101,121,93,61,34,50,51,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); export -A a=([key]=3 [key]+='1/0' [key]+=4); declare -p a","stdout":[],"stderr":[49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"declare -Ai a=([key]=7); export -A a+=([key]=3 [key]+='a[key]' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,107,101,121,93,61,34,49,48,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); export -A a+=([key]=3 [key]+='a[key]++' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,107,101,121,93,61,34,49,48,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); export -A a+=([key]=3 [key]+='a[key]+=2' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,107,101,121,93,61,34,49,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); export -A a+=([key]=3 [key]+='a[key]=19' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,120,32,97,61,40,91,107,101,121,93,61,34,50,54,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); export -A a+=([key]=3 [key]+='1/0' [key]+=4); declare -p a","stdout":[],"stderr":[49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"declare -Ai a=([key]=7); readonly -A a=([key]=3 [key]+='a[key]' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,32,97,61,40,91,107,101,121,93,61,34,49,49,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); readonly -A a=([key]=3 [key]+='a[key]++' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,32,97,61,40,91,107,101,121,93,61,34,49,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); readonly -A a=([key]=3 [key]+='a[key]+=2' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,32,97,61,40,91,107,101,121,93,61,34,49,51,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); readonly -A a=([key]=3 [key]+='a[key]=19' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,32,97,61,40,91,107,101,121,93,61,34,50,51,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); readonly -A a=([key]=3 [key]+='1/0' [key]+=4); declare -p a","stdout":[],"stderr":[49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1},
  {"source":"declare -Ai a=([key]=7); readonly -A a+=([key]=3 [key]+='a[key]' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,32,97,61,40,91,107,101,121,93,61,34,49,48,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); readonly -A a+=([key]=3 [key]+='a[key]++' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,32,97,61,40,91,107,101,121,93,61,34,49,48,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); readonly -A a+=([key]=3 [key]+='a[key]+=2' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,32,97,61,40,91,107,101,121,93,61,34,49,50,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); readonly -A a+=([key]=3 [key]+='a[key]=19' [key]+=4); declare -p a","stdout":[100,101,99,108,97,114,101,32,45,65,105,114,32,97,61,40,91,107,101,121,93,61,34,50,54,34,32,41,10],"stderr":[],"status":0},
  {"source":"declare -Ai a=([key]=7); readonly -A a+=([key]=3 [key]+='1/0' [key]+=4); declare -p a","stdout":[],"stderr":[49,47,48,58,32,100,105,118,105,115,105,111,110,32,98,121,32,48,32,40,101,114,114,111,114,32,116,111,107,101,110,32,105,115,32,34,48,34,41,10],"status":1}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`associative append base ${index}, restore=${restore}`, async () => {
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

for (const mode of ['assignment', 'declare', 'export', 'readonly', 'local', 'global']) for (const bytes of [false, true]) test(`associative replacement retains prior values through a signal: ${mode}, bytes=${bytes}`, async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', async execute(context) {
    calls.push(context.args[0]!);
    if (context.args[0] === 'seed' || context.args[0] === 'value') await context.stdout.write(Uint8Array.from(bytes ? [255] : [88]));
    return { exitCode: 0 };
  } }]);
  const assignment = `${mode === 'assignment' ? '' : mode === 'global' ? 'declare -gA ' : mode + ' -A '}a=([key]=first [key]+=$(record value) [key]+=tail)`;
  const initialize = 'declare -A a=([key]=$(record seed))';
  const source = `record before; trap 'record signal' USR1; ${mode === 'local'
    ? `f(){ local -A a=([key]=$(record seed)); ${assignment}; printf '%s' "\${a[key]}"; }; f`
    : `${initialize}; ${mode === 'global' ? `f(){ local a=hidden; ${assignment}; }; f` : assignment}; printf '%s' "\${a[key]}"`}; record after`;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let steps = 0; steps < 1200 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step(), frame = JSON.parse(execution.snapshot()).frames.at(-1);
      if (!signalled && event.kind === 'before-array-assignment' && frame?.index === 2 && frame.pending) {
        assert.deepEqual(calls, ['before', 'seed', 'value']);
        const old = JSON.parse(execution.snapshot()); old.version = 320;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(old), { fs, commands }), /snapshot/i);
        for (const change of ['missing', 'extra', 'destination', 'kind', 'element']) {
          const changed = JSON.parse(execution.snapshot()), selected = changed.frames.at(-1);
          if (change === 'missing') delete selected.pending;
          else if (change === 'extra') selected.pending.other = 'forged';
          else if (change === 'destination') { selected.pending.other = selected.pending.a; delete selected.pending.a; }
          else if (change === 'kind') selected.pending.a.kind = 'indexed';
          else selected.pending.a.elements[0][1] = [256];
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands }), /snapshot/i, change);
        }
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(signalled, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(calls, ['before', 'seed', 'value', 'signal', 'after']);
    assert.deepEqual([...execution.result.stdout], [bytes ? 255 : 88, ...new TextEncoder().encode('tail')]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const capacity of [1, 3]) test(`associative replacement survives bounded pipeline recovery, capacity=${capacity}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = '{ declare -A a=([key]=old); declare -A a=([key]=first [key]+=tail); printf "%s\\n" "${a[key]}"; } | while IFS= read -r line; do printf "<%s>" "$line"; done';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: capacity } });
    for (let steps = 0; steps < 2000 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '<oldtail>');
    assert.equal(execution.result.stderr.length, 0); assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
