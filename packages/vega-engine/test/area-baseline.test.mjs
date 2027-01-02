import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {renderVega} from '../dist/index.js';

const cases=JSON.parse(await readFile(new URL('./area-baseline-reference.json',import.meta.url),'utf8'));

test('area baselines preserve recorded position, extent and explicit second-edge precedence',async()=>{
  for(const {name,spec,path} of cases){
    const svg=new TextDecoder().decode(await renderVega(spec));
    assert.ok(svg.includes(`d="${path}"`),name);
  }
});
