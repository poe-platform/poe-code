import {afterEach,expect,it,vi} from "vitest";
afterEach(()=>{vi.restoreAllMocks();vi.resetModules();});

it.each(["transfer","transferToFixedLength"])("resumes %s on a host without native transfer",async method=>{
  vi.resetModules();
  const descriptor=Object.getOwnPropertyDescriptor;
  vi.spyOn(Object,"getOwnPropertyDescriptor").mockImplementation((value,key)=>
    value===ArrayBuffer.prototype && key==="transfer"?undefined:descriptor(value,key));
  const {Budget,dump,run}=await import("./index.js");
  const source=`const b=new ArrayBuffer(3);const c=b.${method}(0);return [b.detached,c.byteLength];`;
  let snapshot,result;
  for(let slice=0;slice<90;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[true,0]});
});
