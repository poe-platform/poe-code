import {expect,it,vi} from 'vitest';
import {dump,run} from './index.js';

it.each(['detach','shrink'])('rejects a subarray species result after %s, including restoration',async change=>{
  const source=`const source=new Uint8Array(4);const buffer=new ArrayBuffer(4,{maxByteLength:8});const target=new Uint8Array(buffer,0,4);source.constructor={[Symbol.species]:function(){${change==='detach'?'buffer.transfer();':'buffer.resize(2);'}mark();return target;}};try{source.subarray(0,1);return 'accepted';}catch(e){return e.name;}`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:'TypeError'});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:'TypeError'});}
});

it.each(['subarray(0,0)','slice(0,0)'])('requires the same Number/BigInt content type for %s',async call=>{
  expect(await run(`const a=new Uint8Array(4);a.constructor={[Symbol.species]:function(){return new BigInt64Array(0);}};try{a.${call};return 'accepted';}catch(e){return e.name;}`))
    .toMatchObject({ok:true,returnValue:'TypeError'});
});

it('allows a shorter valid species result for subarray',async()=>{
  expect(await run('const a=new Uint8Array(4);const target=new Int16Array(0);a.constructor={[Symbol.species]:function(){return target;}};return a.subarray(0,4)===target;'))
    .toMatchObject({ok:true,returnValue:true});
});

it.each([0,4])('validates a length-tracking species result at byte offset %s',async offset=>{
  expect(await run(`const a=new Uint8Array(4);a.constructor={[Symbol.species]:function(){const buffer=new ArrayBuffer(8,{maxByteLength:16});const result=new Uint8Array(buffer,${offset});buffer.resize(2);return result;}};try{return a.subarray().length;}catch(e){return e.name;}`))
    .toMatchObject({ok:true,returnValue:offset===0?2:'TypeError'});
});
