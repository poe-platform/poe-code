import assert from 'node:assert/strict';
import test from 'node:test';
import {createVegaView} from '../dist/index.js';
import fixture from './number-text-reference.json' with {type:'json'};

test('number text retains JavaScript notation through strings and arrays',async()=>{
  const expressions=['toString(input)',"input + ''",'toString([input])',"join([input], ',')",'toString([[input]])'];
  const view=createVegaView({signals:[{name:'input',value:0},...expressions.map((update,i)=>({name:'r'+i,update}))]});
  const buffer=new ArrayBuffer(8),bits=new DataView(buffer);
  for(const entry of fixture.cases){
    bits.setBigUint64(0,BigInt('0x'+entry.bits));
    const input=bits.getFloat64(0);view.signal('input',input);await view.render();
    assert.equal(view.signal('input'),input);
    for(let i=0;i<expressions.length;i++)assert.equal(view.signal('r'+i),entry.expected,entry.input+' '+expressions[i]);
  }
});
