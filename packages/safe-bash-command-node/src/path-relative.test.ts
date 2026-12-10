import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

test('path.relative matches Node POSIX paths using the current virtual working directory', async () => {
  const pairs = [
    ['/a/b','/a/c'],['/','/a/b'],['/a/b','/'],['a','abc'],['',''],['','child'],
    ['../','../../target'],['//a///b/.','/a/c/../b/'],['日本語/a','日本語/é'],
    ['/work','child'],['a\\b','a/b'],['/a','/a'],['','\0'],
  ];
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    await mkdirFusePath(fs, '/work/deep', { recursive: true });
    const result = await createNodeCommand().execute({
      command: 'node', args: ['--input-type=module', '-e', `
        import {relative,posix} from 'node:path';
        if(relative!==posix.relative || relative!==require('path').relative)throw new Error('path identity');
        const pairs=${JSON.stringify(pairs)};
        for(const cwd of ['/work','/work/deep']){
          process.chdir(cwd);console.log(JSON.stringify(pairs.map(([from,to])=>relative(from,to))));
        }
        for(const value of [undefined,null,42,{},[],true])for(const pair of [[value,'a'],['a',value]]){
          let failed=false;try{relative(...pair);}catch(error){if(error.name!=='TypeError')throw error;failed=true;}
          if(!failed)throw new Error('invalid path accepted');
        }
      `], fs, cwd: '/work', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    const expected = ['/work','/work/deep'].map(cwd => JSON.stringify(pairs.map(([from,to]) => posix.relative(posix.resolve(cwd,from!),posix.resolve(cwd,to!))))).join('\n')+'\n';
    assert.equal(stdout, expected);
  } finally { await fs.destroy(); }
});
