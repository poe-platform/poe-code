import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createVegaView} from "../dist/index.js";

// Full geometry/role coverage is recorded in the native renderer matrix. This
// sequence also crosses public dispatch, forced setters and live graph hydration.
test("hover directives preserve live items across setters, reset and keyed replacement", async()=>{
  const fixture=JSON.parse(await readFile(new URL("./hover-encoding-reference.json",import.meta.url),"utf8"));
  const {spec,states}=fixture.cases.find(c=>c.kind==="rect");
  const view=createVegaView(spec);
  await view.render();
  await view.dispatch({type:"click",item:{id:"$/0:0"}});
  const first=view.signal("selected").mark.items.slice();
  const stamps=first.map(()=>[undefined,undefined]),counts=first.map(()=>[0,0]);
  for(const [step,action] of fixture.actions.entries()){
    if(action.signal)view.signal(action.signal,structuredClone(action.value),{force:Boolean(action.force)});
    if(action.event)await view.dispatch({type:action.event,item:{id:first[action.target].id}});
    else await view.render();
    const actual=view.signal("selected").mark.items.map((item,index)=>{
      for(const [j,field] of ["stamp","hoverStamp"].entries()){
        if(item[field]!==undefined&&item[field]!==stamps[index][j])counts[index][j]++;
        stamps[index][j]=item[field];
      }
      return [item===first[index],item.selfRef===item,item.datum.k??item.datum.value??null,item.counter,item.hoverCount,item.hoverOnly??null,item.opacity,item.fill??null,...counts[index]];
    });
    assert.deepEqual(actual,states[step],action.name);
  }
});
