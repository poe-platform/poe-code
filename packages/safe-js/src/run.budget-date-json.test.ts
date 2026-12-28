import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
  ['invalid Date skips method lookup',`const d=new Date(NaN);let calls=0;Object.defineProperty(d,'toISOString',{get(){calls++;throw 'wrong'}});return [d.toJSON(),calls];`,[null,0]],
  ['infinite primitive skips method lookup',`let calls=0;return [Date.prototype.toJSON.call({valueOf(){calls++;return Infinity},get toISOString(){throw 'wrong'}}),calls];`,[null,1]],
  ['conversion changes method',`let log='';const d={valueOf(){log+='v';this.toISOString=function(){log+='m';return 'ok'};return 0}};return [Date.prototype.toJSON.call(d),log];`,['ok','vm']],
  ['boxed number receiver',`Number.prototype.toISOString=function(){return this.valueOf()};return Date.prototype.toJSON.call(7);`,7],
  ['boxed symbol receiver',`const s=Symbol();Symbol.prototype.toISOString=function(){return this.valueOf()===s};return Date.prototype.toJSON.call(s);`,true],
  ['abrupt conversion',`const reason={};let calls=0;try{Date.prototype.toJSON.call({valueOf(){calls++;throw reason}})}catch(e){return [e===reason,calls]}`,[true,1]],
  ['abrupt method',`const reason={};let calls=0;try{Date.prototype.toJSON.call({valueOf(){return 0},toISOString(){calls++;throw reason}})}catch(e){return [e===reason,calls]}`,[true,1]],
  ['arbitrary method result',`const value={};const result=Date.prototype.toJSON.call({valueOf(){return 0},toISOString(){return value}});return result===value;`,true],
  ['async method result',`const d={valueOf(){return 0},async toISOString(){await 0;return 'ok'}};return await Date.prototype.toJSON.call(d);`,'ok'],
  ['native Date',`return new Date(0).toJSON();`,'1970-01-01T00:00:00.000Z'],
  ['primitive conversion',`let calls=0;const d={valueOf(){calls++;return 0},toISOString(){return 'ok'}};return [Date.prototype.toJSON.call(d),calls];`,['ok',1]],
  ['method lookup and call',`let log='';const d={valueOf(){return 0},get toISOString(){log+='g';return function(){log+='m';return this===d?'ok':'wrong'}}};return [Date.prototype.toJSON.call(d),log];`,['ok','gm']]
] as const)('retains Date JSON %s across checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<120;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});


it('restores JSON method lookup without repeating primitive conversion',async()=>{
  const source=`let log='';const d={valueOf(){log+='v';return 0},get toISOString(){log+='g';return function(){log+='m';return 'ok'}}};return [Date.prototype.toJSON.call(d),log];`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<120;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Date.toJSON'&&heap[node.state.id].entries.phase==='method');
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['ok','vgm']});
    heap[frame.state.id].entries.phase='invalid';
    await expect(run(source,{snapshot})).rejects.toThrow('Invalid Date JSON phase');
    return;
  }
  throw new Error('No Date JSON lookup checkpoint');
});

it.each(['convert','method','call','missing-method'] as const)('rejects incomplete Date JSON %s checkpoints',async(phase)=>{
  const source=`const d={valueOf(){return 0},get toISOString(){return function(){return 'ok'}}};return Date.prototype.toJSON.call(d);`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Date.toJSON'&&heap[node.state.id].entries.phase===(phase==='missing-method'?'call':phase));
    if(frame===undefined)continue;
    const progress=heap[frame.state.id].entries;
    if(frame.call?.frame)delete heap[frame.call.frame.id];
    delete frame.call;
    if(phase==='convert')delete frame.conversion;
    if(phase==='method')delete progress.property;
    if(phase==='missing-method')progress.method={kind:'undefined'};
    await expect(run(source,{snapshot})).rejects.toThrow('Invalid Date JSON');
    return;
  }
  throw new Error('No Date JSON checkpoint for '+phase);
});
