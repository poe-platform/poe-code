import {expect,it} from 'vitest';
import {Budget,dump,run} from './index.js';
import {isSandboxClosure} from './interp/values.js';

it.each(['proxy','proxy.bind(null)'])("retains a native thenable rejection through repeated checkpoints (%s)",async then=>{
  const source=`const {proxy,revoke}=Proxy.revocable(()=>{},{});const p=Promise.resolve({then:${then}});revoke();
    let caught;try{await p}catch(e){caught=e}return ()=>[caught instanceof TypeError,caught.name]`;
  let result=await run(source);
  for(let cycle=0;cycle<3;cycle++){
    expect(result.ok).toBe(true);
    if(!isSandboxClosure(result.returnValue))throw new Error('Expected guest callback');
    expect(await result.returnValue.call([],{stack:[],thisValue:undefined})).toEqual([true,'TypeError']);
    const snapshot=JSON.parse(await dump(result));
    result=await run(source,{snapshot});
  }
});

it.each(['undefined','{value:7}','new TypeError("guest")'])("preserves a guest rejection's identity (%s)",async value=>{
  const source=`const reason=${value};const p=Promise.resolve({then(){throw reason}});
    let caught;try{await p}catch(e){caught=e}return ()=>caught===reason`;
  let result=await run(source);
  for(let cycle=0;cycle<3;cycle++){
    expect(result.ok).toBe(true);
    if(!isSandboxClosure(result.returnValue))throw new Error('Expected guest callback');
    expect(await result.returnValue.call([],{stack:[],thisValue:undefined})).toBe(true);
    result=await run(source,{snapshot:JSON.parse(await dump(result))});
  }
});

it("does not turn a fatal thenable budget failure into a catchable rejection",async()=>{
  let entered=0;
  await expect(run('try{await Promise.resolve({then(){entered();while(true){}}})}catch{return "caught"}',{
    budget:new Budget({maxSteps:1000}),bindings:{entered:()=>{entered++}}
  })).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
  expect(entered).toBe(1);
});
