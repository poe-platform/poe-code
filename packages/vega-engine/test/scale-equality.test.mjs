import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVegaView} from '../dist/index.js';
import fixture from './scale-equality-reference.json' with {type:'json'};

for(const target of ['domainRaw','domain','range'])for(const reverse of [false,true])test(`scale ${target} cached reads preserve retained zero signs (reverse=${reverse})`,async()=>{
 const getter=target==='range'?"range('s')":"domain('s')";
 const view=createVegaView({signals:[{name:'input',value:[2,8]},{name:'d',update:getter},{name:'read',value:0},{name:'observed',value:null,on:[{events:{signal:'read'},update:getter}]}],scales:[{name:'s',type:'linear',domain:[1,9],range:[0,100],zero:false,[target]:{signal:'input'}}]});
 const failures=[];
 for(const[index,frame]of fixture.frames.entries()){
  const expected=reverse?-Number(frame.zero):Number(frame.zero),input=frame.same?view.signal('input'):[expected,8];
  view.signal('input',input,{force:frame.force??false});await view.render();
  if(!Object.is(view.signal('d')[0],expected))failures.push(frame.name);
  const retained=view.signal('input');assert(Object.is(retained[0],expected));
  if(frame.same)assert.equal(retained,input);
  view.signal('read',index+1);await view.render();
  assert.deepEqual(view.signal('observed'),[expected,8],`${frame.name}: direct getter`);
  assert.equal(view.signal('input'),retained);
 }
 assert.deepEqual(failures,[]);
});
