import {expect,it} from "vitest";
import {Budget,dump,restore,run,type RunSnapshot} from "./index.js";

it.each([
  {name:"addition",source:"let calls=0;const a=15n;const b=2n;calls++;return [a+b,calls]",expected:[17n,1]},
  {name:"multiplication",source:"let calls=0;function value(){calls++;return 15n}return [value()*2n,calls]",expected:[30n,1]},
  {name:"converted operands",source:"const log=[];const a={valueOf(){log.push('left');return 15n}},b={valueOf(){log.push('right');return 2n}};return [a**b,log]",expected:[225n,['left','right']]},
  {name:"compound assignment",source:"let calls=0,x=15n;function value(){calls++;return 2n}x*=value();return [x,calls]",expected:[30n,1]},
  ...[
    ['-',13n],['/',7n],['%',1n],['&',2n],['|',15n],['^',13n],['<<',60n],['>>',3n]
  ].map(([operator,expected])=>({name:String(operator),source:`return 15n ${operator} 2n`,expected})),
  {name:"constant exponent",source:"return 1n**255n",expected:1n},
  {name:"zero shift",source:"return 0n<<255n",expected:0n},
  {name:"member compound assignment",source:"let calls=0;const o={x:15n};function key(){calls++;return 'x'}o[key()]*=2n;return [o.x,calls]",expected:[30n,1]},
  {name:"mixed string addition",source:"return ['x'+15n,15n+'x']",expected:['x15','15x']},
  {name:"division error",source:"try{return 15n/0n}catch(e){return e.name}",expected:'RangeError'},
])("retains BigInt $name across step budgets",async({source,expected})=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it("restores BigInt arithmetic progress independently",async()=>{
  const source='let calls=0;function value(){calls++;return 15n}return [value()*2n,calls]';
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const states=Object.values(snapshot!.heap as Record<string,any>).flatMap(node=>Object.values(node.expressionStates??{})) as any[];
    if(!states.some(state=>state.phase==='compute'&&state.index>0))continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[30n,1]});
    for(const changes of [{index:-1},{right:1},{value:{kind:'undefined'}},{conversion:{phase:'exotic-get',index:0,hook:{kind:'undefined'}}}]){
      const changed=structuredClone(snapshot!);
      const state=(Object.values(changed.heap as Record<string,any>).flatMap(node=>Object.values(node.expressionStates??{})) as any[]).find(state=>state.phase==='compute');
      Object.assign(state,changes);
      expect(()=>restore(changed,{source})).toThrow();
    }
    return;
  }
  throw new Error('No BigInt arithmetic checkpoint');
});
