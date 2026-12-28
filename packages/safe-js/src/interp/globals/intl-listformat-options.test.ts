import {expect,it} from 'vitest';
import {run} from '../../index.js';

it.each(['null','true','false',"'test'",'7','Symbol()','123n'])('rejects primitive ListFormat options %s',async options=>{
 expect(await run(`try{new Intl.ListFormat([],${options});return 'accepted'}catch(e){return e.name}`)).toMatchObject({ok:true,returnValue:'TypeError'});
});

it.each(['undefined','{}','Object(7)',"Object('test')",'function(){}'])('accepts object or omitted ListFormat options %s',async options=>{
 expect(await run(`return new Intl.ListFormat('en',${options}).format(['A','B'])`)).toMatchObject({ok:true,returnValue:'A and B'});
});

it('canonicalizes locales before rejecting primitive ListFormat options',async()=>{
 expect(await run(`const marker={};try{new Intl.ListFormat({get length(){throw marker}},true)}catch(e){return e===marker}`)).toMatchObject({ok:true,returnValue:true});
});
