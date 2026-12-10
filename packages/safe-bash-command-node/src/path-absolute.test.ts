import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

test('path.isAbsolute matches POSIX Node semantics and rejects non-string paths', async () => {
  const paths = ['', '/', '//', '///a', '/a/../b', '.', '..', './a', 'a/b', '日本語/é', '/日本語', '\\root', 'C:\\root', 'C:/root', '\0', '/\0'];
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try {
    const result=await createNodeCommand().execute({
      command:'node',args:['--input-type=module','-e',`
        import {isAbsolute,posix} from 'node:path';const a=require('assert/strict');
        a.equal(isAbsolute,posix.isAbsolute);a.equal(isAbsolute,require('path').isAbsolute);
        console.log(JSON.stringify(${JSON.stringify(paths)}.map(isAbsolute)));
        for(const path of [undefined,null,42,{},[],true,new String('/'),new URL('file:///')]){
          let caught=false;try{isAbsolute(path);}catch(error){a.equal(error.name,'TypeError');a.equal(error.code,'ERR_INVALID_ARG_TYPE');caught=true;}
          a.ok(caught,'accepted invalid path');
        }
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);assert.equal(stdout,JSON.stringify(paths.map(posix.isAbsolute))+'\n');
  } finally {await fs.destroy();}
});
