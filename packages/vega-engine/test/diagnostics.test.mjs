import {test} from "node:test";
import assert from "node:assert/strict";
import {createVegaView,renderVega} from "../dist/index.js";

const spec={width:20,height:10,padding:0,data:[{name:"t",values:[]}],scales:[{name:"x",domain:{data:"t",field:"x"},range:"width"}]};
const warning='WARN Infinite extent for field "x": [Infinity, -Infinity]';

test("extent diagnostics respect loglevel while preserving each output format",async()=>{
  for(const loglevel of ["error","warn","info","debug"]){
    const messages=[];
    const output=await renderVega(spec,{loglevel,onDiagnostic:message=>messages.push(message)});
    assert.ok(new TextDecoder().decode(output).startsWith("<svg"));
    assert.deepEqual(messages,loglevel==="error"?[]:[warning]);
  }
  for(const format of ["png","pdf","html"]){
    const messages=[];
    const bytes=await renderVega(spec,{format,onDiagnostic:message=>messages.push(message)});
    assert.ok(bytes.length>0);assert.deepEqual(messages,[warning]);
  }
});

test("extent diagnostics follow source revisions and survive resource continuation once",async()=>{
  const messages=[];
  const view=createVegaView({...spec,signals:[{name:"rows",value:[]}],data:[{name:"t",values:{signal:"rows"}}]},
    {onDiagnostic:message=>messages.push(message)});
  await view.render();await view.render();assert.deepEqual(messages,[warning]);
  view.signal("rows",[{x:null}]);await view.render();assert.deepEqual(messages,[warning,warning]);
  const loaded=[];
  const pixel=await renderVega({width:1,height:1,padding:0},{format:"png"});
  await renderVega({...spec,marks:[{type:"image",encode:{enter:{url:{value:"pixel.png"}}}}]},
    {onDiagnostic:message=>loaded.push(message),readFile:async()=>pixel});
  assert.deepEqual(loaded,[warning]);
});

test("diagnostic callbacks run outside WASM and preserve exact failures and output budgets",async()=>{
  const reason=new Error("diagnostic sink rejected");
  await assert.rejects(renderVega(spec,{onDiagnostic(){throw reason;}}),error=>error===reason);
  const quiet=await renderVega(spec,{loglevel:"error"});
  await assert.rejects(renderVega(spec,{limits:{maxOutputBytes:quiet.length},onDiagnostic(){}}),/output byte limit/);
  let recovery;
  const view=createVegaView(spec,{onDiagnostic(){recovery=view.render();}});
  await view.render();await recovery;
  assert.ok(recovery instanceof Promise);
});

test("a rejected diagnostic still acknowledges committed state, input identity and event consumption",async()=>{
  const reason=new Error("diagnostic sink rejected");let reject=false,consumed=0;
  const view=createVegaView({...spec,signals:[{name:"rows",value:[{x:1}]},{name:"count",value:0,on:[{events:"click!",update:"count+1"}]}],data:[{name:"t",values:{signal:"rows"}}]},
    {onDiagnostic(){if(reject)throw reason;}});
  await view.render();const rows=[];reject=true;
  view.signal("rows",rows);
  await assert.rejects(view.dispatch({type:"click",preventDefault(){consumed++;}}),error=>error===reason);
  assert.equal(view.signal("count"),1);assert.equal(view.signal("rows"),rows);assert.equal(consumed,1);
  reject=false;await view.render();
  assert.equal(view.signal("rows"),rows);assert.equal(consumed,1);
});
