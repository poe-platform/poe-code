import {expect, it} from "vitest";
import {Budget, createRealm, dump} from "./index.js";

it.each([false,true])("releases consumed generator inputs across repeated checkpoints (async=%s)",async async=>{
  let realm=createRealm({budget:new Budget({dataSize:10000})});
  try{
    expect(await realm.evaluate(`${async?'async ':''}function* values(){let total=0;while(true){const value=yield total;total+=value.n}}globalThis.iterator=values();await iterator.next();`))
      .toMatchObject({ok:true});
    for(let cycle=0;cycle<3;cycle++){
      expect(await realm.evaluate(`{let last;for(let i=0;i<60;i++)last=await iterator.next({n:1,discard:'x'.repeat(200)});return last.value;}`))
        .toMatchObject({ok:true,returnValue:(cycle+1)*60});
      const snapshot=JSON.parse(await dump(realm));
      await realm.close();
      realm=createRealm({snapshot,budget:new Budget({dataSize:10000})});
    }
    expect(await realm.evaluate(`return (await iterator.next({n:7})).value;`)).toMatchObject({ok:true,returnValue:187});
  }finally{await realm.close();}
});

it("restores older delegated generator histories and stops retaining them after resumption",async()=>{
  let realm=createRealm();
  try{
    expect(await realm.evaluate(`function* values(){let total=0;while(true){total+=yield total}}function* outer(){return yield* values()}globalThis.iterator=outer();iterator.next();iterator.next(2);iterator.next(3);`)).toMatchObject({ok:true});
    const snapshot=JSON.parse(await dump(realm));
    for(const node of Object.values(snapshot.heap) as Array<{kind:string;sent:unknown[]}>)
      if(node.kind==='guest-generator')node.sent=[{type:'normal',value:{kind:'undefined'}},{type:'normal',value:2},{type:'normal',value:3}];
    await realm.close();
    realm=createRealm({snapshot});
    expect(await realm.evaluate(`return iterator.next(4).value;`)).toMatchObject({ok:true,returnValue:9});
    const next=JSON.parse(await dump(realm));
    for(const node of Object.values(next.heap) as Array<{kind:string;sent:unknown[]}>)
      if(node.kind==='guest-generator')expect(node.sent).toEqual([]);
  }finally{await realm.close();}
});
