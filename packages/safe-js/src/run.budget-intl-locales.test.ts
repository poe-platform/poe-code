import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
  ['keyword aliases',`return Intl.getCanonicalLocales('und-u-kf-yes-kn-yes');`,['und-u-kf-yes-kn']],
  ['primitive string',`return Intl.getCanonicalLocales('EN-us');`,['en-US']],
  ['length coercion',`let log='';const list={get length(){log+='l';return {valueOf(){log+='n';return 1}}},get 0(){log+='v';return 'fr'}};return [Intl.getCanonicalLocales(list),log];`,[['fr'],'lnv']],
  ['proxy membership',`let log='';const list=new Proxy({length:1,0:'EN'},{get(t,k){log+='g'+k+';';return t[k]},has(t,k){log+='h'+k+';';return true}});return [Intl.getCanonicalLocales(list),log];`,[['en'],'glength;h0;g0;']],
  ['deleted later locale',`let log='';const list={length:2,0:{toString(){log+='s';delete list[1];return 'EN'}},1:'fr'};return [Intl.getCanonicalLocales(list),log];`,[['en'],'s']],
  ['abrupt getter identity',`const reason={};let calls=0;try{Intl.getCanonicalLocales({length:1,get 0(){calls++;throw reason}})}catch(e){return [e===reason,calls]}`,[true,1]],
  ['invalid locale stops iteration',`let calls=0;try{Intl.getCanonicalLocales({length:2,0:'bad_tag',get 1(){calls++;return 'en'}})}catch(e){return [e.name,calls]}` ,['RangeError',0]],
  ['invalid value stops iteration',`let calls=0;try{Intl.getCanonicalLocales({length:2,0:7,get 1(){calls++;return 'en'}})}catch(e){return [e.name,calls]}` ,['TypeError',0]],
  ['bound call',`return Intl.getCanonicalLocales.bind(null)('FR');`,['fr']],
  ['promise callback',`return await Promise.resolve('EN').then(Intl.getCanonicalLocales);`,['en']],
  ['deduplication',`return Intl.getCanonicalLocales(['EN','en','fr']);`,['en','fr']],
  ['property and conversion order',`let log='';const list={get length(){log+='l';return 1},get 0(){log+='v';return {toString(){log+='s';return 'en-US'}}}};return [Intl.getCanonicalLocales(list),log];`,[['en-US'],'lvs']],
  ['sparse list',`return Intl.getCanonicalLocales({length:3,1:'FR'});`,['fr']]
] as const)('preserves Intl locale %s through one-step checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<160;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it('restores duplicate scanning independently and rejects invalid positions',async()=>{
  const source=`return Intl.getCanonicalLocales(['EN','en']);`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Intl.getCanonicalLocales'&&heap[node.state.id].entries.phase==='scan');
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['en']});
    for(const change of [{phase:'invalid'},{cursor:100},{index:0},{found:{kind:'undefined'}}]){
      const invalid=JSON.parse(JSON.stringify(snapshot));
      Object.assign(invalid.heap[frame.state.id].entries,change);
      await expect(run(source,{snapshot:invalid})).rejects.toThrow('Intl locale');
    }
    return;
  }
  throw new Error('No Intl duplicate checkpoint');
});
