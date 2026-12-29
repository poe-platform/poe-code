import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['exec','test'])('retains RegExp.%s matching progress across one-step checkpoints',async method=>{
 const source=`const r=/(a|ab)c/g;let calls=0;const input={toString(){calls++;return 'abc'}};await 0;const result=r.${method}(input);return [${method==='test'?'result':'result[0]'},r.lastIndex,calls]`;
 const initial=run(source),expected={ok:true,returnValue:[method==='test'?true:'abc',3,1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 {name:'lazy backtracking',setup:'const r=/a+?b/g',body:'const m=r.exec("aaab");return [m[0],r.lastIndex]',expected:['aaab',4]},
 {name:'empty minimum',setup:'const r=/(a?){3}b/g',body:'const m=r.exec("b");return [m[0],m[1],r.lastIndex]',expected:['b','',1]},
 {name:'capture clearing',setup:'const r=/(a(b)?)+/g',body:'const m=r.exec("aba");return [m[0],m[1],m[2],r.lastIndex]',expected:['aba','a',undefined,3]},
 {name:'named backreference',setup:'const r=/(?<x>a|ab)\\k<x>/dg',body:'const m=r.exec("abab");return [m[0],m.groups.x,m.indices.groups.x,r.lastIndex]',expected:['abab','ab',[0,2],4]},
 {name:'lookbehind',setup:'const r=/(?<=(a+))b/g',body:'const m=r.exec("aab");return [m[0],m[1],m.index,r.lastIndex]',expected:['b','aa',2,3]},
 {name:'negative assertion',setup:'const r=/(?!(a))b/g',body:'const m=r.exec("b");return [m[0],m[1],r.lastIndex]',expected:['b',undefined,1]},
 {name:'Unicode set intersection',setup:'const r=/[[a-z]&&[^aeiou]]+/vg',body:'const m=r.exec("abcd");return [m[0],m.index,r.lastIndex]',expected:['bcd',1,4]},
 {name:'Unicode string alternatives',setup:'const r=/[\\q{ab|a|}]b/vg',body:'const m=r.exec("ab");return [m[0],r.lastIndex]',expected:['ab',2]},
 {name:'Unicode string property subtraction',setup:'const r=/[\\p{RGI_Emoji}--\\q{😀}]/vg',body:'const m=r.exec("👨‍👩‍👧‍👦");return [m[0],r.lastIndex]',expected:['👨‍👩‍👧‍👦',11]},
 {name:'sticky failure',setup:'const r=/a/y;r.lastIndex=1',body:'return [r.exec("ab"),r.lastIndex]',expected:[null,0]},
 {name:'cursor coercion',setup:'let calls=0;const r=/a/g;r.lastIndex={valueOf(){calls++;return 1}}',body:'const m=r.exec("aa");return [m.index,r.lastIndex,calls]',expected:[1,2,1]},
 {name:'nonwritable cursor',setup:'const r=/a/g;Object.defineProperty(r,"lastIndex",{writable:false})',body:'try{r.exec("a")}catch(e){return [e instanceof TypeError,r.lastIndex]}',expected:[true,0]},
 {name:'custom exec getter',setup:'let log="";const r={get exec(){log+="g";return function(input){log+=input;return {}}}}',body:'return [RegExp.prototype.test.call(r,"x"),log]',expected:[true,'gx']},
 {name:'reentrant input',setup:'let calls=0;const r=/a/g,input={toString(){calls++;r.exec("a");return "aa"}}',body:'const m=r.exec(input);return [m.index,r.lastIndex,calls]',expected:[1,2,1]}
])('retains $name across restored matching slices',async({setup,body,expected})=>{
 const source=`${setup};await 0;${body}`,initial=run(source),outcome={ok:true,returnValue:expected};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(outcome);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:5})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(outcome);
});

it('independently restores saved backtracking and capture positions',async()=>{
 const source='const r=/(a|ab)c/g;await 0;const m=r.exec("abc");return [m[0],m[1],r.lastIndex]',initial=run(source),expected={ok:true,returnValue:['abc','ab',3]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(n=>n.kind==='reflection-frame'&&n.operation==='RegExp.exec'&&heap[n.state.id]?.entries?.phase==='match');
  if(frame===undefined)continue;
  const state=heap[frame.state.id].entries,matcher=heap[state.matcher.id].entries;
  if((heap[matcher.active.id]?.items?.length??0)<3)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No backtracking checkpoint');
});
