import { expect, it } from "vitest";
import { PythonFileSystem } from "../src/python/index.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";

it("cancels Python close publication and drains it before the next interpreter filesystem call (#4136)", async () => {
  const client=new MockS3Client({buckets:['publication']});
  const controller=new AbortController(),reason=new Error('large publication deadline');
  let entered!:()=>void,settled=false,largeWrites=0;
  const publishing=new Promise<void>(resolve=>{entered=resolve;});
  const transport=new Proxy(client,{get(target,key){
    if(key==='putObject')return async(...args:Parameters<typeof target.putObject>)=>{
      if(args[0].Body.length){
        largeWrites++;entered();
        if(largeWrites>1)throw new Error('cancelled publication was retried without cancellation');
        try{await new Promise<void>((_resolve,reject)=>{args[1]?.abortSignal?.addEventListener('abort',()=>reject(args[1]!.abortSignal!.reason),{once:true});});}
        finally{settled=true;}
      }
      return target.putObject(...args);
    };
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  const fs=createS3FuseFileSystem({bucket:'publication',transport});
  const first=new PythonFileSystem(fs,{cwd:'/',signal:controller.signal});
  const handle=await first.dispatch({op:'open',args:['/large',65]}) as number;
  for(let index=0;index<2;index++)await first.dispatch({op:'write',args:[handle,new Uint8Array(65536).fill(42),null]});
  const closing=first.dispatch({op:'close',args:[handle]});void closing.catch(()=>{});
  await publishing;controller.abort(reason);
  await expect(closing).rejects.toBe(reason);await first.close();
  expect(settled).toBe(true);expect(largeWrites).toBe(1);
  const second=new PythonFileSystem(fs,{cwd:'/'});
  const next=await second.dispatch({op:'open',args:['/next',65]}) as number;
  await second.dispatch({op:'close',args:[next]});await second.close();
  expect((await client.headObject({Bucket:'publication',Key:'large'})).ContentLength).toBe(0);
  await fs.destroy();
});
