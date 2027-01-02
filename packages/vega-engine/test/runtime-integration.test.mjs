import {test} from "node:test";
import assert from "node:assert/strict";
import {createVegaView,renderVega} from "../dist/index.js";

test("internal tuple identities do not publish unexposed data rows to JavaScript",async()=>{
  const runtime={};
  const view=createVegaView({signals:[{name:"show",value:false},{name:"rows",update:"show ? data('t') : null"}],data:[{name:"t",values:Array.from({length:200},(_,x)=>({x})),transform:[{type:"bin",field:"x",extent:[0,200],step:10,as:["lo","hi"]}]}]},{runtime});
  await view.render();
  assert.ok(runtime.transport.live.size>=200);
  assert.ok(runtime.transport.values.size<20,`published ${runtime.transport.values.size} nodes for unexposed rows`);
  view.signal("show",true);await view.render();
  const row=view.signal("rows")[0];row.self=row;
  view.signal("show",false);await view.render();
  assert.equal(row.self,row);
  view.signal("show",true);await view.render();
  assert.equal(view.signal("rows")[0],row);
});

test("constant views do not exhaust graph limits through transient render envelopes",async()=>{
  const view=createVegaView({signals:[{name:"n",value:1}]},{limits:{maxItems:100}});
  for(let i=0;i<100;i++)await view.render();
  assert.equal(view.signal("n"),1);
});

test("native retained values recover their JS identity after disappearing from signal output",async()=>{
  const view=createVegaView({signals:[{name:"show",value:true},{name:"drop",value:false},{name:"row",update:"show ? data('t')[0] : null"},{name:"saved",value:null}],data:[{name:"t",values:[{x:1}],on:[{trigger:"drop",remove:"true"}]}]});
  await view.render();const row=view.signal("row");
  view.signal("show",false);await view.render();
  row.x=7;row.self=row;
  view.signal("show",true);await view.render();assert.equal(view.signal("row"),row);assert.equal(row.x,7);assert.equal(row.self,row);
  view.signal("show",false).signal("drop",true);await view.render();
  view.signal("saved",row);await view.render();assert.equal(view.signal("saved"),row);
});

test("resource continuations share one operation budget",async()=>{
  const rows=Array.from({length:100},(_,x)=>({x}));
  const data=["a","b","c"].map(name=>({name,url:name+".json",transform:[{type:"formula",expr:"datum.x * datum.x + datum.x",as:"y"}]}));
  await assert.rejects(renderVega({width:1,height:1,data},{limits:{maxOperations:10000},readFile:async()=>new TextEncoder().encode(JSON.stringify(rows))}),/operation limit/);
});

test("native updates refresh retained rows while their signal is hidden",async()=>{
  const view=createVegaView({signals:[{name:"show",value:true},{name:"tick",value:0},{name:"rows",update:"show ? data('t') : null"}],data:[{name:"t",values:[{x:1}],transform:[{type:"formula",expr:"tick",as:"derived"}]}]});
  await view.render();const row=view.signal("rows")[0];
  view.signal("show",false).signal("tick",1);await view.render();
  assert.equal(view.signal("rows"),null);assert.equal(row.derived,1);
  row.x=7;view.signal("show",true);await view.render();
  assert.equal(view.signal("rows")[0],row);assert.equal(row.derived,1);assert.equal(row.x,7);
});

test("resource pauses synchronize native updates and in-flight host mutations",async()=>{
  let release,loading;
  const view=createVegaView({signals:[{name:"obj",value:{x:1}},{name:"tick",value:0},{name:"seen",update:"tick+10"},{name:"path",value:"a.json"},{name:"rows",update:"data('t')"}],data:[{name:"t",values:[{x:1}],transform:[{type:"formula",expr:"tick",as:"derived"}]},{name:"loaded",url:{signal:"path"}}]},
    {readFile:path=>path==="/a.json"?new TextEncoder().encode("[]"):new Promise(resolve=>{release=()=>resolve(new TextEncoder().encode("[]"));loading();})});
  await view.render();const obj=view.signal("obj"),row=view.signal("rows")[0];
  const started=new Promise(resolve=>{loading=resolve;});
  view.signal("path","b.json").signal("tick",1);const pending=view.render();await started;
  try{assert.equal(row.derived,1);assert.equal(view.signal("seen"),11);obj.x=7;row.x=9;}finally{release();}
  await pending;
  assert.equal(view.signal("obj"),obj);assert.equal(obj.x,7);assert.equal(view.signal("rows")[0],row);assert.equal(row.x,9);assert.equal(row.derived,1);
});

test("bin field arrays retain shared JS identity through mutations and function replacement",async()=>{
  const spec={signals:[{name:"step",value:1}],data:[{name:"rows",values:[{x:1}],transform:[
    {type:"bin",field:"x",extent:[0,4],step:{signal:"step"},signal:"a"},
    {type:"bin",field:"x",extent:[0,4],step:{signal:"step"},signal:"b"}
  ]}]};
  const view=createVegaView(spec);await view.render();
  const first=view.signal("a"),second=view.signal("b"),fields=first.fields;
  assert.equal(second.fields,fields);
  fields[0]="edited";fields.self=fields;
  second.fields=["replacement"];
  await view.render();
  assert.equal(first.fields,fields);assert.equal(first.fields.self,fields);
  assert.deepEqual(second.fields,["replacement"]);
  view.signal("step",2);await view.render();
  assert.notEqual(view.signal("a"),first);assert.notEqual(view.signal("b"),second);
  assert.equal(view.signal("a").fields,fields);assert.equal(view.signal("b").fields,fields);
  assert.equal(view.signal("a")({x:3}),2);
  const other=createVegaView(spec);await other.render();
  assert.notEqual(other.signal("a").fields,fields);
  assert.deepEqual(other.signal("a").fields,["x"]);
});

test("generic scale values cross the WASM graph boundary and update dependents",async()=>{
  const view=createVegaView({signals:[{name:"x",value:0.5},
    {name:"object",update:"scale('objects',x)"},
    {name:"string",update:"scale('strings',x)"}],scales:[
    {name:"objects",domain:[0,1],range:{signal:"[{n:0,nested:[10]},{n:20,nested:[30],constant:true}]"}},
    {name:"strings",type:"utc",domain:[0,1],range:["translate(0,10)","translate(20,30)"]}
  ]});
  await view.render();
  assert.deepEqual(view.signal("object"),{n:10,nested:[20],constant:true});
  assert.equal(view.signal("string"),"translate(10,20)");
  view.signal("x",1);await view.render();
  assert.deepEqual(view.signal("object"),{n:20,nested:[30],constant:true});
  assert.equal(view.signal("string"),"translate(20,30)");
});

test("resuming a resource request acknowledges caller graph identities once",async()=>{
  const paths=[];
  const view=createVegaView({signals:[
    {name:"input",value:null},{name:"alias",update:"input"},
    {name:"path",value:"a.json",on:[{events:"click",update:"'b.json'"}]}
  ],data:[{name:"rows",url:{signal:"path"}}]},
  {readFile:async path=>{paths.push(path);return new TextEncoder().encode("[]");}});
  await view.render();const input={nested:{x:1}};input.self=input;
  view.signal("input",input);await view.dispatch({type:"click"});
  assert.deepEqual(paths,["/a.json","/b.json"]);
  assert.equal(view.signal("input"),input);assert.equal(view.signal("alias"),input);
  assert.equal(view.signal("alias").self,input);
  await view.render();assert.equal(view.signal("input"),input);
});
