import {test} from "node:test";
import assert from "node:assert/strict";
import {getEventListeners} from "node:events";
import {readFile} from "node:fs/promises";
import {renderVega,createVegaView} from "../dist/index.js";

test("SVG definitions stay local across views, standalone exports and retries",async()=>{
  const fill=gradient=>({gradient,stops:[{offset:0,color:"red"},{offset:1,color:"blue"}]});
  const spec={width:80,height:40,signals:[{name:"tick",value:0}],marks:[{type:"group",encode:{update:{clip:{value:true},width:{value:70},height:{value:30}}},marks:[{type:"rect",encode:{update:{width:{value:70},height:{value:20},fill:{value:fill("linear")}}}},{type:"rect",encode:{update:{y:{value:20},width:{value:70},height:{value:10},fill:{value:fill("radial")}}}}]}]};
  const decoder=new TextDecoder(),ids=svg=>[...svg.matchAll(/\bid="([^"]+)"/g)].map(match=>match[1]);
  const first=createVegaView(spec),second=createVegaView(spec),svg=decoder.decode(await first.render()),other=decoder.decode(await second.render());
  const defined=new Set(ids(svg));assert.ok(defined.size>=4);assert.equal(ids(other).some(id=>defined.has(id)),false,"separate views must not share defs IDs");
  for(const output of [svg,other]){const own=new Set(ids(output));for(const match of output.matchAll(/url\(#([^)]*)\)/g))assert.ok(own.has(match[1]),match[1]);}
  assert.equal(decoder.decode(await first.render()),svg);first.signal("tick",1);assert.equal(decoder.decode(await first.render()),svg);
  const standalone=decoder.decode(await renderVega(spec)),standalone2=decoder.decode(await renderVega(spec));assert.equal(ids(standalone).some(id=>defined.has(id)),false);assert.equal(ids(standalone2).some(id=>ids(standalone).includes(id)),false);
  const restored=createVegaView(spec,{state:first.getState()});assert.equal(ids(decoder.decode(await restored.render())).some(id=>defined.has(id)),false);
  const limits={maxOutputBytes:1000000},retry=createVegaView(spec,{limits});const before=decoder.decode(await retry.render());limits.maxOutputBytes=1;await assert.rejects(retry.render(),/limit/);limits.maxOutputBytes=1000000;assert.equal(decoder.decode(await retry.render()),before);
  for(const format of ["png","pdf"])assert.deepEqual(await renderVega(spec,{format}),await renderVega(spec,{format}));
});

test("bin signals expose bounded Rust callables with stable identity and mutable metadata",async()=>{
  const spec={signals:[{name:"step",value:1},{name:"rows",value:[{x:.7}]},{name:"alias",update:"bins"}],data:[{name:"t",values:{signal:"rows"},transform:[{type:"bin",field:"x",extent:[0,3],step:{signal:"step"},signal:"bins",name:"custom"}]}]};
  const view=createVegaView(spec);await view.render();
  const f=view.signal("bins");assert.equal(typeof f,"function");assert.equal(f.name,"f");assert.equal(f.length,1);assert.equal(view.signal("alias"),f);
  assert.deepEqual(Object.keys(f),["start","stop","step","fields","fname"]);assert.equal(f.fname,"custom");assert.deepEqual(f.fields,["x"]);
  assert.equal(f({x:1.7}),1);assert.equal(f({x:3}),2);assert.equal(f({x:-1}),-Infinity);assert.equal(f({x:4}),Infinity);assert.equal(f({}),null);assert.ok(Number.isNaN(f({x:"bad"})));assert.throws(()=>f(),/null or undefined/);
  f.start=100;f.step=100;f.fields[0]="other";f.self=f;
  assert.equal(f({x:1.7}),1);
  view.signal("alias",f).signal("rows",[{x:.7},{x:1.7}]);await view.render();
  assert.equal(view.signal("bins"),f);assert.equal(f.start,100);assert.equal(f.self,f);
  const snapshot=view.getState();assert.notEqual(snapshot.signals.$.bins,f);assert.equal(snapshot.signals.$.bins.self,snapshot.signals.$.bins);assert.equal(snapshot.signals.$.bins({x:1.7}),1);
  view.signal("step",.5);await view.render();const next=view.signal("bins");assert.notEqual(next,f);assert.equal(next({x:1.7}),1.5);assert.equal(f({x:1.7}),1);
  const restored=createVegaView(spec,{state:snapshot});await restored.render();assert.equal(typeof restored.signal("bins"),"function");assert.equal(restored.signal("bins")({x:1.7}),1);
  view.signal("rows",()=>1);await assert.rejects(view.render(),/Unsupported Vega runtime value/);
});

test("callable bin invocations retain host cancellation and bound argument graphs",async()=>{
  let failure;
  const view=createVegaView({data:[{name:"t",values:[{x:1}],transform:[{type:"bin",field:"x",extent:[0,3],step:1,signal:"bins"}]}]},{limits:{maxItems:1000},checkBudget(){if(failure)throw failure;}});
  await view.render();const f=view.signal("bins");assert.equal(f({x:1.5}),1);
  assert.throws(()=>f({x:1.5,extra:Array(1001).fill(0)}),/limit/);
  failure=new Error("accessor host cancellation");assert.throws(()=>f({x:1.5}),error=>error===failure);
  failure=undefined;assert.equal(f({x:1.5}),1);await view.render();assert.equal(view.signal("bins"),f);
});

test("live accessor metadata hydrates without acting as a signal setter",async()=>{
  const view=createVegaView({signals:[{name:"tick",value:0},{name:"rows",value:[{x:.7}]},{name:"seen",update:"tick + bins.start"},{name:"output",update:"data('t')"}],data:[{name:"t",values:{signal:"rows"},transform:[{type:"bin",field:"x",extent:[0,3],step:1,signal:"bins"}]}]});
  await view.render();const f=view.signal("bins");assert.equal(view.signal("seen"),0);
  f.start=100;f.step=100;f.fields[0]="other";f.custom={owner:f};delete f.stop;
  await view.render();assert.equal(view.signal("bins"),f);assert.equal(f.start,100);assert.equal(f.step,100);assert.equal(f.fields[0],"other");assert.equal(f.custom.owner,f);assert.equal(Object.hasOwn(f,"stop"),false);assert.equal(view.signal("seen"),0);assert.equal(view.signal("output")[0].bin1,1);
  view.signal("tick",1);await view.render();assert.equal(view.signal("seen"),101);
  view.signal("rows",[{x:.7},{x:1.7}]);await view.render();assert.deepEqual(view.signal("output").map(r=>[r.bin0,r.bin1]),[[0,100],[1,101]]);assert.equal(f({x:1.7}),1);
});

test("bin parameter identity crosses JS setters without conflating values and forced pulses",async()=>{
  const spec={signals:[{name:"extent",value:[0,3]},{name:"hi",value:3},{name:"rows",value:[{x:.7}]},{name:"output",update:"data('t')"}],data:[{name:"t",values:{signal:"rows"},transform:[{type:"bin",field:"x",extent:{signal:"extent"},step:1,signal:"bins"}]}]};
  const view=createVegaView(spec);await view.render();let f=view.signal("bins");f.start=100;f.step=100;
  const extent=view.signal("extent");view.signal("extent",extent,{force:true});await view.render();assert.equal(view.signal("bins"),f);assert.equal(view.signal("output")[0].bin1,1);
  extent[1]=5;view.signal("extent",extent,{force:true});await view.render();assert.equal(view.signal("bins"),f);assert.equal(f.stop,3);assert.equal(view.signal("output")[0].bin1,1);
  view.signal("extent",[0,3]);await view.render();assert.notEqual(view.signal("bins"),f);assert.equal(view.signal("bins").start,0);
  spec.data[0].transform[0].extent={signal:"[0,hi]"};
  const computed=createVegaView(spec);await computed.render();f=computed.signal("bins");computed.signal("rows",[{x:1.7}]);await computed.render();assert.equal(computed.signal("bins"),f);
  computed.signal("hi",3,{force:true});await computed.render();assert.notEqual(computed.signal("bins"),f);assert.equal(computed.signal("bins").stop,3);
});

test("live object mutations hydrate without triggering signal updates",async()=>{
  const view=createVegaView({signals:[{name:"obj",value:{x:1,old:true}},{name:"alias",init:"obj"},{name:"tick",value:0},{name:"seen",update:"tick+obj.x"},{name:"calls",value:0,on:[{events:{signal:"obj"},update:"calls+1"}]}]});
  await view.render();const obj=view.signal("obj");
  obj.x=4;delete obj.old;obj.self=obj;obj.child={owner:obj};
  await view.render();
  assert.equal(view.signal("obj"),obj);assert.equal(view.signal("alias"),obj);assert.equal(obj.x,4);
  assert.equal(Object.hasOwn(obj,"old"),false);assert.equal(obj.self,obj);assert.equal(obj.child.owner,obj);
  assert.equal(view.signal("seen"),1);assert.equal(view.signal("calls"),0);
  view.signal("tick",1);await view.render();assert.equal(view.signal("seen"),5);assert.equal(view.signal("calls"),0);
});

test("live arrays and typed values retain direct mutations through rendering",async()=>{
  const view=createVegaView({signals:[{name:"rows",value:[1,2,3]},{name:"stamp",init:"datetime(2020,0,1)"},{name:"pattern",init:"regexp('a','g')"},{name:"tick",value:0},{name:"seen",update:"[tick+rows[0], +stamp, pattern.lastIndex]"}]});
  await view.render();const rows=view.signal("rows"),stamp=view.signal("stamp"),pattern=view.signal("pattern");
  rows[0]=4;delete rows[1];rows.length=2;rows.self=rows;stamp.setTime(1234);pattern.lastIndex=3;
  view.signal("tick",1);await view.render();
  assert.equal(view.signal("rows"),rows);assert.equal(rows.self,rows);assert.equal(rows.length,2);assert.equal(Object.hasOwn(rows,1),false);
  assert.equal(view.signal("stamp"),stamp);assert.equal(+stamp,1234);assert.equal(view.signal("pattern"),pattern);assert.equal(pattern.lastIndex,3);
  assert.deepEqual(view.signal("seen"),[5,1234,3]);
});

test("JavaScript executes the Rust engine for SVG and binary PNG",async()=>{
  const spec={width:40,height:30,marks:[{type:"rect",encode:{enter:{width:{value:20},height:{value:10},fill:{value:"red"}}}}]};
  const svg=new TextDecoder().decode(await renderVega(spec));
  assert.ok(svg.includes("<svg"));assert.ok(svg.includes("red"));
  const png=await renderVega(spec,{format:"png"});
  assert.deepEqual([...png.subarray(0,8)],[137,80,78,71,13,10,26,10]);
});
test("configuration signals retain defaults, overrides, events and snapshots",async()=>{
  const spec={config:{signals:[{name:"baseFontSize",value:14,on:[{events:"click",update:"baseFontSize+1"}]},{name:"override",value:999,on:[{events:"click",update:"999"}]}]},signals:[{name:"override",value:2},{name:"seen",update:"baseFontSize+override"}],marks:[{type:"text",encode:{update:{text:{signal:"seen"},fontSize:{signal:"baseFontSize"}}}}]};
  const view=createVegaView(spec);await view.render();assert.equal(view.signal("seen"),16);
  await view.dispatch({type:"click"});assert.equal(view.signal("baseFontSize"),15);assert.equal(view.signal("override"),2);assert.equal(view.signal("seen"),17);
  view.signal("baseFontSize",20);await view.render();assert.equal(view.signal("seen"),22);
  const restored=createVegaView(spec,{state:view.getState()});await restored.render();assert.equal(restored.signal("baseFontSize"),20);assert.equal(restored.signal("seen"),22);
});
test("configuration locales merge with explicit view locale sections",async()=>{
  const fixture=JSON.parse(await readFile(new URL("config-locale-reference.json",import.meta.url),"utf8"));
  for(const {options,expected} of fixture.cases){
    const view=createVegaView(fixture.spec,options);await view.render();assert.equal(view.signal("label"),expected);
  }
});
test("root SVG dimensions default to zero and respect configuration and explicit values",async()=>{
  for(const [spec,width,height] of [[{},0,0],[{config:{width:240,height:80}},240,80],[{width:20,config:{width:240,height:80}},20,80],[{width:0,height:0,config:{width:240,height:80}},0,0]]){
    const svg=new TextDecoder().decode(await renderVega(spec));
    assert.ok(svg.includes(`width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"`),svg);
  }
});
test("data access only uses supplied capability and relative base",async()=>{
  const paths=[];
  await renderVega({data:[{name:"table",url:"values.json"}]},{baseURL:"/charts/",readFile:async(path)=>{paths.push(path);return new TextEncoder().encode("[]");}});
  assert.deepEqual(paths,["/charts/values.json"]);
  await assert.rejects(renderVega({data:[{name:"x",url:"https://example.com/a"}]}),/external|network/);
});
test("dynamic JSON properties select retained object rows and reparse textual sources",async()=>{
  for(const kind of ["literal","signal","string","url"]){
    const root={a:[{x:"1"}],b:[{x:"2"}]};
    const spec={signals:[{name:"prop",value:"a"},{name:"input",value:root},{name:"rows",update:"data('t')"}],data:[{name:"t",...(kind==="url"?{url:"rows.json"}:{values:kind==="literal"?root:kind==="signal"?{signal:"input"}:JSON.stringify(root)}),format:{type:"json",property:{signal:"prop"},parse:{x:"number"}}}]};
    const view=createVegaView(spec,{readFile:async()=>new TextEncoder().encode(JSON.stringify(root))});
    await view.render();const first=view.signal("rows")[0];assert.equal(first.x,1,kind);
    view.signal("prop","b");await view.render();assert.equal(view.signal("rows")[0].x,2,kind);
    view.signal("prop","a");await view.render();assert.equal(view.signal("rows")[0].x,1,kind);
    assert.equal(view.signal("rows")[0]===first,kind==="literal"||kind==="signal",kind);
  }
});
test("resource retries resume one event without replaying its signal updates",async()=>{
  const paths=[];let consumed=0;
  const view=createVegaView({signals:[
    {name:"path",value:"a.json",on:[{events:"click!",update:"'b.json'"}]},
    {name:"calls",value:0,on:[{events:"click",update:"calls+1"}]},
    {name:"rows",update:"data('rows')"}
  ],data:[{name:"rows",url:{signal:"path"}}]},
  {readFile:async path=>{paths.push(path);return new TextEncoder().encode('[{"x":1}]');}});
  await view.render();
  await view.dispatch({type:"click",preventDefault(){consumed++;}});
  assert.deepEqual(paths,["/a.json","/b.json"]);
  assert.equal(view.signal("calls"),1);
  assert.equal(view.signal("rows")[0].x,1);
  assert.equal(consumed,1);
  await view.dispatch({type:"click"});
  assert.equal(view.signal("calls"),2);
});
test("budget and cancellation retain their caller-owned failures",async()=>{
  const reason=new Error("host budget");
  await assert.rejects(renderVega({}, {checkBudget(){throw reason;}}),e=>e===reason);
  await assert.rejects(renderVega({}, {signal:AbortSignal.abort(reason)}),e=>e===reason);
  await assert.rejects(renderVega({}, {limits:{maxOperations:0}}),/limit/);
});
test("offline HTML embeds its own renderer and escapes authored text",async()=>{
  const bytes=await renderVega({title:"</script><script>bad()</script>",signals:[{name:"threshold",value:5,bind:{input:"range",min:0,max:10}}]},{format:"html"});
  const html=new TextDecoder().decode(bytes);
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes("data:text/javascript;base64,"));
  assert.ok(!html.includes("<script>bad()"));
  assert.ok(!html.includes("cdn."));
});
test("binary image assets use the same bounded caller capability",async()=>{
  const pixel=Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==","base64"));
  const paths=[];
  const spec={width:20,height:20,marks:[{type:"image",encode:{enter:{url:{value:"pixel.png"},width:{value:10},height:{value:10}}}}]};
  const svg=new TextDecoder().decode(await renderVega(spec,{baseURL:"/assets/",readFile:async path=>{paths.push(path);return pixel;}}));
  assert.deepEqual(paths,["/assets/pixel.png"]);
  assert.ok(svg.includes("data:image/png;base64,"));
  await assert.rejects(renderVega(spec,{readFile:async()=>pixel,limits:{maxInputBytes:JSON.stringify(spec).length+1}}),/input byte limit/);
});
test("a JavaScript view retains Rust signal state across real pointer events",async()=>{
  const view=createVegaView({width:100,height:30,signals:[{name:"count",value:0,on:[{events:"click[event.button === 0]",update:"count+1"}]}],marks:[{type:"text",encode:{update:{text:{signal:"count"}}}}]});
  await view.render();assert.equal(view.signal("count"),0);
  const text=new TextDecoder().decode(await view.dispatch({type:"click",button:0}));
  assert.equal(view.signal("count"),1);assert.ok(text.includes(">1</text>"));
  await view.dispatch({type:"click",button:1});assert.equal(view.signal("count"),1);
  await view.dispatch({type:"click",button:0});assert.equal(view.signal("count"),2);
  view.signal("count",10);await view.render();assert.equal(view.signal("count"),10);
});
test("warm event dispatch consumes accepted streams synchronously and exactly once",async()=>{
  const view=createVegaView({signals:[{name:"count",value:0,on:[{events:{type:"click",filter:"event.shiftKey",consume:true},update:"count+1"}]}]});
  await view.render();
  const calls=[];
  const event=shiftKey=>({type:"click",shiftKey,preventDefault(){calls.push("prevent");},stopPropagation(){calls.push("stop");}});
  const rejected=view.dispatch(event(false));assert.deepEqual(calls,[]);assert.equal(view.signal("count"),0);
  const first=view.dispatch(event(true));assert.deepEqual(calls,["prevent","stop"]);assert.equal(view.signal("count"),1);
  const second=view.dispatch(event(true));assert.deepEqual(calls,["prevent","stop","prevent","stop"]);assert.equal(view.signal("count"),2);
  await Promise.all([rejected,first,second]);assert.equal(view.signal("count"),2);
});
test("event cancellation never consumes stale state and the dispatch queue recovers",async()=>{
  const failure=new Error("event budget cancelled");let armed=false,checks=0;
  const controller=new AbortController();
  const view=createVegaView({signals:[{name:"count",value:0,on:[{events:{type:"click",consume:true},update:"count+1"}]}]},{signal:controller.signal,checkBudget(){if(armed&&++checks===3)throw failure;}});
  await view.render();let prevented=0,stopped=0;
  const event={type:"click",preventDefault(){prevented++;},stopPropagation(){stopped++;}};
  await view.dispatch(event);assert.equal(prevented,1);assert.equal(stopped,1);
  armed=true;const cancelled=view.dispatch(event);assert.equal(prevented,1);assert.equal(stopped,1);
  await assert.rejects(cancelled,error=>error===failure);
  assert.equal(getEventListeners(controller.signal,"abort").length,0);
  armed=false;const recovered=view.dispatch(event);assert.equal(prevented,2);assert.equal(stopped,2);assert.equal(view.signal("count"),2);await recovered;
});
test("abort listeners exist only while DOM callbacks are pending",async()=>{
  const controller=new AbortController(),calls=[];
  const view=createVegaView({signals:[{name:"count",value:0,on:[{events:{type:"click",debounce:20,consume:true},update:"count+1"},{events:{type:"dblclick",consume:true},update:"count+1"}]}]},{signal:controller.signal});
  assert.equal(getEventListeners(controller.signal,"abort").length,0);
  await view.render();assert.equal(getEventListeners(controller.signal,"abort").length,0);
  for(const n of [1,2]){
    await view.dispatch({type:"click",timeStamp:1000,preventDefault(){calls.push(n);}});
    assert.equal(getEventListeners(controller.signal,"abort").length,1);
  }
  const [{id,due}]=view.getState().debounce;
  await view.dispatch({type:"__vega_debounce",stream:id,timeStamp:due});
  assert.deepEqual(calls,[2]);assert.equal(getEventListeners(controller.signal,"abort").length,0);
  const immediate=view.dispatch({type:"dblclick",preventDefault(){assert.equal(getEventListeners(controller.signal,"abort").length,1);calls.push(3);}});
  assert.deepEqual(calls,[2,3]);assert.equal(getEventListeners(controller.signal,"abort").length,0);await immediate;
  await view.dispatch({type:"keydown",preventDefault(){assert.fail("unmatched event consumed");}});
  assert.equal(getEventListeners(controller.signal,"abort").length,0);
  await view.dispatch({type:"click",timeStamp:2000,preventDefault(){assert.fail("aborted event consumed");}});
  assert.equal(getEventListeners(controller.signal,"abort").length,1);
  const failure=new Error("abort delayed callbacks");controller.abort(failure);
  assert.equal(getEventListeners(controller.signal,"abort").length,0);
  await assert.rejects(view.dispatch({type:"click",preventDefault(){assert.fail("post-abort event consumed");}}),error=>error===failure);
  assert.equal(getEventListeners(controller.signal,"abort").length,0);
  assert.deepEqual(calls,[2,3]);
});
test("resource loading retains FIFO event dispatch and consumes each accepted event once",async()=>{
  let release,started;const loading=new Promise(resolve=>{release=resolve;}),requested=new Promise(resolve=>{started=resolve;});
  const view=createVegaView({data:[{name:"rows",url:"rows.json"}],signals:[{name:"count",value:0,on:[{events:{type:"click",consume:true},update:"count*10+event.value"}]}]},{readFile(){started();return loading;}});
  const initial=view.render();await requested;
  const consumed=[];
  const first=view.dispatch({type:"click",value:1,preventDefault(){consumed.push(1);}});
  const second=view.dispatch({type:"click",value:2,preventDefault(){consumed.push(2);}});
  assert.deepEqual(consumed,[]);release(new TextEncoder().encode("[]"));
  await Promise.all([initial,first,second]);assert.equal(view.signal("count"),12);assert.deepEqual(consumed,[1,2]);
});
test("delayed consumption retains the exact replacement event despite equal deadlines",async()=>{
  const view=createVegaView({signals:[{name:"count",value:0,on:[{events:{type:"click",filter:"event.shiftKey",debounce:20,consume:true},update:"count+1"}]}]});
  await view.render();const consumed=[];
  for(const n of [1,2])await view.dispatch({type:"click",shiftKey:true,timeStamp:1000,__vegaEventId:999,preventDefault(){consumed.push(n);}});
  const [{id,due,eventId}]=view.getState().debounce;
  assert.equal(due,1020);assert.ok(Number.isSafeInteger(eventId));assert.notEqual(eventId,999);
  await view.dispatch({type:"click",shiftKey:false,timeStamp:1000,preventDefault(){consumed.push("rejected");}});
  assert.deepEqual(consumed,[]);
  await view.dispatch({type:"__vega_debounce",stream:id,timeStamp:due});
  assert.deepEqual(consumed,[2]);assert.equal(view.signal("count"),1);assert.deepEqual(view.getState().debounce,[]);
  await view.render();assert.deepEqual(consumed,[2]);
});
test("nested debounce retains callbacks after an earlier consume and deduplicates each dispatch",async()=>{
  const view=createVegaView({signals:[{name:"count",value:0,on:[{events:{stream:{stream:{type:"click",debounce:20,consume:true},debounce:30,consume:true},consume:true},update:"count+1"}]}]});
  await view.render();const consumed=[];
  await view.dispatch({type:"click",timeStamp:1000,preventDefault(){consumed.push("prevent");},stopPropagation(){consumed.push("stop");}});
  const [first]=view.getState().debounce;
  await view.dispatch({type:"__vega_debounce",stream:first.id,timeStamp:first.due});
  assert.deepEqual(consumed,["prevent","stop"]);assert.equal(view.signal("count"),0);
  const [second]=view.getState().debounce;assert.equal(second.eventId,first.eventId);
  await view.dispatch({type:"__vega_debounce",stream:second.id,timeStamp:second.due});
  assert.deepEqual(consumed,["prevent","stop","prevent","stop"]);assert.equal(view.signal("count"),1);
});
test("queued delayed streams retain each original event while resources load",async()=>{
  let release,started;const loading=new Promise(resolve=>{release=resolve;}),requested=new Promise(resolve=>{started=resolve;});
  const view=createVegaView({data:[{name:"rows",url:"rows.json"}],signals:[{name:"count",value:0,on:[{events:{type:"click",debounce:20,consume:true},update:"count+1"},{events:{type:"pointermove",debounce:30,consume:true},update:"count+1"}]}]},{readFile(){started();return loading;}});
  const initial=view.render();await requested;const consumed=[];
  const first=view.dispatch({type:"click",timeStamp:1000,preventDefault(){consumed.push(1);}});
  const second=view.dispatch({type:"pointermove",timeStamp:1000,preventDefault(){consumed.push(2);}});
  release(new TextEncoder().encode("[]"));await Promise.all([initial,first,second]);
  const deadlines=view.getState().debounce;assert.equal(deadlines.length,2);
  for(const {id,due} of deadlines)await view.dispatch({type:"__vega_debounce",stream:id,timeStamp:due});
  assert.deepEqual(consumed,[1,2]);assert.equal(view.signal("count"),2);
});
test("pending DOM callback records respect item limits and abort clears the queue records",async()=>{
  let release,started;const loading=new Promise(resolve=>{release=resolve;}),requested=new Promise(resolve=>{started=resolve;});
  const controller=new AbortController(),failure=new Error("stop pending DOM events");
  const view=createVegaView({data:[{name:"rows",url:"rows.json"}]},{limits:{maxItems:128},signal:controller.signal,readFile(){started();return loading;}});
  const initial=view.render();await requested;const pending=[initial];
  assert.equal(getEventListeners(controller.signal,"abort").length,0);
  for(let n=0;n<128;n++)pending.push(view.dispatch({type:"click",preventDefault(){assert.fail("aborted event consumed");}}));
  assert.equal(getEventListeners(controller.signal,"abort").length,1);
  const settled=Promise.allSettled(pending);
  const overflow=assert.rejects(view.dispatch({type:"click",preventDefault(){}}),/event.*limit/);
  controller.abort(failure);release(new TextEncoder().encode("[]"));
  assert.equal(getEventListeners(controller.signal,"abort").length,0);
  await overflow;
  for(const result of await settled){assert.equal(result.status,"rejected");assert.equal(result.reason,failure);}
  await assert.rejects(view.dispatch({type:"click",preventDefault(){}}),error=>error===failure);
});
test("a nested brush retains ordered streams and pushes into the outer scope",async()=>{
  const view=createVegaView({width:100,height:100,signals:[{name:"selection",value:null}],marks:[{type:"group",name:"plot",signals:[{name:"brush",value:0,on:[{events:"@plot:pointerdown",update:"[x(),x()]"},{events:"[@plot:pointerdown,window:pointerup]>window:pointermove",update:"[brush[0],x()]"}]},{name:"selection",push:"outer",on:[{events:{signal:"brush"},update:"brush"}]}]}]});
  await view.render();
  const item={id:"$/0:0",scope:"$/0:0",mark:{name:"plot",marktype:"group"}};
  await view.dispatch({type:"pointerdown",item,scope:"$/0:0",positions:{"$/0:0":[10,20]}});
  assert.deepEqual(view.signal("selection"),[10,10]);
  await view.dispatch({type:"pointermove",source:"window",inView:false,positions:{"$/0:0":[50,20]}});
  assert.deepEqual(view.signal("selection"),[10,50]);
  await view.dispatch({type:"pointerup",source:"window",inView:false});
  await view.dispatch({type:"pointermove",source:"window",inView:false,positions:{"$/0:0":[90,20]}});
  assert.deepEqual(view.signal("selection"),[10,50]);
});
test("interactive updates preserve tuple identity, aliases, dates and regular expressions",async()=>{
  const view=createVegaView({width:100,height:60,
    data:[{name:"table",values:[{x:1},{x:1}]}],
    signals:[{name:"selected",value:null,on:[{events:"click",update:"datum"}]},
      {name:"stamp",init:"datetime(2020,0,1)"},{name:"pattern",init:"regexp('^a','i')"},
      {name:"same",update:"selected === data('table')[0]"},
      {name:"typed",update:"isDate(stamp) && isRegExp(pattern) && test(pattern,'ABC')"}],
    marks:[{type:"symbol",name:"points",from:{data:"table"},encode:{update:{x:{field:"x"},fill:{signal:"datum === selected ? 'red' : 'blue'"}}}}]
  });
  await view.render();
  assert.equal(view.signal("typed"),true);
  const svg=new TextDecoder().decode(await view.dispatch({type:"click",item:{id:"$/0:0"}}));
  assert.equal(view.signal("same"),true);
  assert.equal(view.signal("typed"),true);
  assert.ok(svg.includes('fill="red"'));
  assert.ok(svg.includes('fill="blue"'));
  await view.render();
  assert.equal(view.signal("same"),true);
  assert.equal(view.signal("typed"),true);
});
test("unchanged aggregate tuples survive unrelated signal and rendering updates",async()=>{
  const view=createVegaView({data:[{name:"table",values:[{k:"a",n:2},{k:"a",n:3}],transform:[{type:"aggregate",groupby:["k"],fields:["n"],ops:["sum"],as:["total"]}]}],signals:[{name:"unrelated",value:0},{name:"selected",value:null,on:[{events:"click",update:"datum"}]},{name:"same",update:"selected === data('table')[0]"}],marks:[{type:"symbol",from:{data:"table"},encode:{update:{x:{field:"total"},opacity:{signal:"unrelated ? 0.5 : 1"}}}}]});
  await view.render();
  await view.dispatch({type:"click",item:{id:"$/0:0"}});
  assert.equal(view.signal("same"),true);
  view.signal("unrelated",1);await view.render();
  assert.equal(view.signal("same"),true);
});
test("data replacement and tuple modification propagate through dependent aggregates",async()=>{
  const view=createVegaView({data:[{name:"table",values:[{x:1},{x:2}]},{name:"total",source:"table",transform:[{type:"aggregate",fields:["x"],ops:["sum"],as:["sum"]}]}],signals:[{name:"change",value:0,on:[{events:"click",update:"modify('table',null,null,null,data('table')[0],{x:5})"},{events:"dblclick",update:"setdata('table',[{x:10}])"}]},{name:"sum",update:"data('total')[0].sum"}]});
  await view.render();assert.equal(view.signal("sum"),3);
  await view.dispatch({type:"click"});assert.equal(view.signal("sum"),7);
  await view.dispatch({type:"dblclick"});assert.equal(view.signal("sum"),10);
});
test("timer streams retain their distinct intervals",async()=>{
  const view=createVegaView({signals:[{name:"a",value:0,on:[{events:"timer:100",update:"a+1"}]},{name:"b",value:0,on:[{events:{type:"timer",throttle:250},update:"b+1"}]}]});
  await view.render();assert.deepEqual(view.getState().timers,[100,250]);
  await view.dispatch({type:"timer",source:"timer",interval:100,timeStamp:100});
  assert.equal(view.signal("a"),1);assert.equal(view.signal("b"),0);
  await view.dispatch({type:"timer",source:"timer",interval:250,timeStamp:250});
  assert.equal(view.signal("a"),1);assert.equal(view.signal("b"),1);
});
test("debounce keeps the latest event and delivers it only after its deadline",async()=>{
  const view=createVegaView({signals:[{name:"value",value:0,on:[{events:"click{0,50}",update:"event.value"}]}]});
  await view.render();
  await view.dispatch({type:"click",value:1,timeStamp:100});assert.equal(view.signal("value"),0);
  await view.dispatch({type:"click",value:2,timeStamp:120});assert.equal(view.signal("value"),0);
  const [{id,due}]=view.getState().debounce;
  assert.equal(due,170);
  await view.dispatch({type:"__vega_debounce",stream:id,timeStamp:169});assert.equal(view.signal("value"),0);
  await view.dispatch({type:"__vega_debounce",stream:id,timeStamp:170});assert.equal(view.signal("value"),2);
  assert.deepEqual(view.getState().debounce,[]);
});
test("JS signal access and setters preserve typed values, shared references and cycles",async()=>{
  const view=createVegaView({signals:[{name:"stamp",init:"datetime(2020,0,1)"},{name:"pattern",init:"regexp('a','gi')"},{name:"a",init:"[{x:1}]"},{name:"b",update:"a[0]"},{name:"input",value:null},{name:"valid",update:"input ? isDate(input.date) && isRegExp(input.pattern) && input.self === input && input.loop[0] === input.loop : false"}]});
  await view.render();
  assert.ok(view.signal("stamp") instanceof Date);
  assert.equal(view.signal("stamp").getUTCFullYear(),2020);
  assert.ok(view.signal("pattern") instanceof RegExp);
  assert.equal(view.signal("b"),view.signal("a")[0]);
  const input={date:new Date(1234),pattern:/a/gi,loop:[]};input.self=input;input.loop.push(input.loop);
  view.signal("input",input);await view.render();
  assert.equal(view.signal("valid"),true);
  const state=view.getState();assert.equal(state.signals.$.input.self,state.signals.$.input);
  assert.equal(state.signals.$.input.loop[0],state.signals.$.input.loop);
});
test("merged signal and scale streams follow changes without firing at startup",async()=>{
  const view=createVegaView({signals:[{name:"a",value:1,on:[{events:"click",update:"a+1"}]},{name:"b",value:0,on:[{events:[{signal:"a"}],update:"a*2"}]},{name:"c",value:0,on:[{events:{scale:"x"},update:"range('x')[1]"}]}],scales:[{name:"x",domain:[0,1],range:{signal:"[0,a]"}}]});
  await view.render();assert.equal(view.signal("b"),0);assert.equal(view.signal("c"),0);
  view.signal("a",3);await view.render();assert.equal(view.signal("b"),6);assert.equal(view.signal("c"),3);
  await view.dispatch({type:"click"});assert.equal(view.signal("b"),8);assert.equal(view.signal("c"),4);
});
test("the first event in an imported offline view resolves its scene item",async()=>{
  const spec={signals:[{name:"selected",value:null,on:[{events:"@point:click",update:"datum.label"}]}],data:[{name:"t",values:[{label:"first click"}]}],marks:[{name:"point",type:"symbol",from:{data:"t"},encode:{update:{x:{value:10},y:{value:10},size:{value:100}}}}]};
  const state={};const svg=new TextDecoder().decode(await renderVega(spec,{interactive:true,state}));
  const item=JSON.parse(svg.match(/data-vega-item="([^"]+)"/)[1].replaceAll('&quot;','"').replaceAll('&amp;','&'));
  const view=createVegaView(spec,{state});await view.dispatch({type:"click",item});
  assert.equal(view.signal("selected"),"first click");
});
test("signal expression streams fire when their expression result changes",async()=>{
  const view=createVegaView({signals:[{name:"a",value:1},{name:"b",value:0},{name:"calls",value:0,on:[{events:{signal:"a || b"},update:"calls+1"}]},{name:"also",value:0,on:[{events:[{signal:"a || b"}],update:"also+1"}]}]});
  await view.render();assert.equal(view.signal("calls"),0);
  view.signal("b",2);await view.render();assert.equal(view.signal("calls"),0);
  view.signal("a",0);await view.render();assert.equal(view.signal("calls"),1);assert.equal(view.signal("also"),1);
  view.signal("b",3);await view.render();assert.equal(view.signal("calls"),2);assert.equal(view.signal("also"),2);
});
test("a persistent view recovers after an in-WASM budget callback rejects work",async()=>{
  const failure=new Error("caller budget stopped this update");let armed=false,calls=0;
  const view=createVegaView({signals:[{name:"retained",value:7}],data:[{name:"rows",transform:[{type:"sequence",start:0,stop:5000}]}]}, {checkBudget(){if(armed&&++calls===3)throw failure;}});
  await view.render();armed=true;
  await assert.rejects(view.render(),error=>error===failure);
  armed=false;await view.render();assert.equal(view.signal("retained"),7);
});
test("dynamic force ticks retain tuples and invalidate dependent data",async()=>{
  const view=createVegaView({signals:[{name:"x",update:"data('nodes')[0].x"},{name:"copy",update:"data('copied')[0].x"}],data:[{name:"nodes",values:[{x:0,y:0}],transform:[{type:"force",signal:"simulation",iterations:3,forces:[{force:"x",x:100}]}]},{name:"copied",source:"nodes",transform:[{type:"formula",expr:"datum.x",as:"x"}]}]});
  await view.render();const first=view.signal("x");assert.equal(view.getState().forceActive,true);
  await view.render();assert.equal(view.signal("x"),first);
  await view.dispatch({type:"__vega_force"});assert.ok(view.signal("x")>first);assert.equal(view.signal("copy"),view.signal("x"));
  for(let i=0;i<4;i++)await view.dispatch({type:"__vega_force"});
  assert.equal(view.getState().forceActive,false);
});
test("force animation resumes following transforms without replaying earlier formulas",async()=>{
  const view=createVegaView({signals:[{name:"start",value:0},{name:"x",update:"data('nodes')[0].x"},{name:"double",update:"data('nodes')[0].double"}],data:[{name:"nodes",values:[{y:0}],transform:[{type:"formula",expr:"start",as:"x"},{type:"formula",expr:"0",as:"vx"},{type:"force",forces:[{force:"x",x:100}]},{type:"formula",expr:"datum.x*2",as:"double"}]}]});
  await view.render();const first=view.signal("x");
  await view.dispatch({type:"__vega_force"});assert.ok(view.signal("x")>first);assert.equal(view.signal("double"),view.signal("x")*2);
});
test("exported objects keep JS identity across renders and setters retain Rust aliases",async()=>{
  const view=createVegaView({data:[{name:"t",values:[{x:1}]}],signals:[{name:"rows",update:"data('t')"},{name:"selected",value:null},{name:"same",update:"selected === data('t')[0]"},{name:"stamp",init:"datetime(2020,0,1)"},{name:"alias",init:"stamp"}]});
  await view.render();const row=view.signal("rows")[0],stamp=view.signal("stamp");
  await view.render();assert.equal(view.signal("rows")[0],row);assert.equal(view.signal("stamp"),stamp);
  view.signal("selected",row);await view.render();assert.equal(view.signal("same"),true);assert.equal(view.signal("selected"),row);
  stamp.setTime(1234);view.signal("stamp",stamp);await view.render();assert.equal(view.signal("alias"),stamp);assert.equal(+view.signal("alias"),1234);
});

test("same-value setters only propagate when explicitly forced",async()=>{
  const view=createVegaView({signals:[
    {name:"input",value:{x:1}},
    {name:"derived",update:"input.x"},
    {name:"scalar",value:1},
    {name:"calls",value:0,on:[{events:{signal:"scalar"},update:"calls+1"}]},
    {name:"rows",update:"data('t')"},
  ],data:[{name:"t",values:[{}],transform:[{type:"formula",expr:"input.x",as:"x"}]}]});
  await view.render();
  const input=view.signal("input");
  input.x=2;view.signal("input",input);view.signal("scalar",1);
  await view.render();
  assert.equal(view.signal("input"),input);
  assert.equal(view.signal("input").x,2);
  assert.equal(view.signal("derived"),1);
  assert.equal(view.signal("rows")[0].x,1);
  assert.equal(view.signal("calls"),0);
  view.signal("input",input,{force:true});view.signal("scalar",1,{force:true});
  await view.render();
  assert.equal(view.signal("derived"),2);
  assert.equal(view.signal("rows")[0].x,1);
  assert.equal(view.signal("calls"),1);
  await view.render();
  assert.equal(view.signal("calls"),1);
});

test("forced event handlers propagate changed scalar dependents",async()=>{
  const view=createVegaView({signals:[
    {name:"input",value:{x:1},on:[{events:"click",update:"input",force:true}]},
    {name:"derived",update:"input.x"},
    {name:"rows",update:"data('t')"},
  ],data:[{name:"t",values:[{}],transform:[{type:"formula",expr:"derived",as:"x"}]}]});
  await view.render();
  const input=view.signal("input");input.x=2;view.signal("input",input);
  await view.dispatch({type:"click"});
  assert.equal(view.signal("rows")[0].x,2);
});

test("new setter inputs retain the caller's objects and nested aliases",async()=>{
  const view=createVegaView({signals:[{name:"input",value:null},{name:"stamp",value:null}]});
  const first={n:1};first.self=first;
  view.signal("input",first);
  await view.render();
  assert.equal(view.signal("input"),first);
  const child={n:2},next={left:child,right:child};next.self=next;
  const stamp=new Date(123456789);
  view.signal("input",next);view.signal("stamp",stamp);
  await view.render();
  assert.equal(view.signal("input"),next);
  assert.equal(view.signal("input").left,child);
  assert.equal(view.signal("input").right,child);
  assert.equal(view.signal("input").self,next);
  assert.equal(view.signal("stamp"),stamp);
});

test("tuple metadata follows ingestion and derived copies without enumerable fields",async()=>{
  const {isTuple,tupleid}=await import('../dist/index.js');
  const view=createVegaView({data:[
    {name:"base",values:[{x:1}]},
    {name:"pass",source:"base",transform:[{type:"filter",expr:"true"}]},
    {name:"derived",source:"base",transform:[{type:"formula",expr:"datum.x+1",as:"x"}]},
  ],signals:[
    {name:"base",update:"data('base')[0]"},
    {name:"pass",update:"data('pass')[0]"},
    {name:"derived",update:"data('derived')[0]"},
    {name:"plain",value:{x:1}},
    {name:"typed",update:"isTuple(data('base')[0]) && !isTuple(plain)"},
  ]});
  await view.render();
  assert.equal(view.signal("typed"),true);
  const base=view.signal("base"),derived=view.signal("derived");
  assert.equal(isTuple(base),true);assert.equal(isTuple(view.signal("plain")),false);
  assert.ok(Number.isSafeInteger(tupleid(base)));assert.notEqual(tupleid(base),tupleid(derived));
  assert.equal(tupleid(base),tupleid(view.signal("pass")));
  assert.deepEqual(Object.keys(base),['x']);
  const id=tupleid(base);await view.render();assert.equal(tupleid(view.signal("base")),id);
});

test("scene items keep their brand and cannot be re-ingested as data",async()=>{
  const {isTuple,tupleid}=await import('../dist/index.js');
  const view=createVegaView({data:[{name:"t",values:[{x:1}]}],signals:[
    {name:"selected",value:null,on:[{events:"click",update:"event.item"}]},
  ],marks:[{type:"symbol",from:{data:"t"}}]});
  await view.render();await view.dispatch({type:"click",item:{id:"$/0:0"}});
  const selected=view.signal("selected");
  assert.equal(isTuple(selected),true);
  assert.equal(isTuple(selected.datum),true);
  assert.notEqual(tupleid(selected),tupleid(selected.datum));
  assert.equal(selected[Symbol.for('vega_scenegraph_item')],true);
  const id=tupleid(selected);await view.render();assert.equal(tupleid(view.signal("selected")),id);
  const snapshot=view.getState();
  assert.equal(snapshot.signals.$.selected[Symbol.for('vega_scenegraph_item')],true);
  const receiver=createVegaView({signals:[{name:"input",value:null}],data:[{name:"t",values:{signal:"input ? [input] : []"}}]});
  receiver.signal("input",snapshot.signals.$.selected);
  await assert.rejects(receiver.render(),/Data tuples must be plain objects or arrays/);
  receiver.signal("input",snapshot.signals.$.selected.datum);await receiver.render();
  assert.equal(receiver.signal("input"),snapshot.signals.$.selected.datum);
});


test("forced object signals update evaluated transform parameters",async()=>{
  const view=createVegaView({signals:[{name:"input",value:{step:1}},{name:"row",update:"data('t')[0]"}],
    data:[{name:"t",values:[{x:3}],transform:[{type:"bin",field:"x",extent:[0,10],step:{signal:"input.step"},as:["lo","hi"]}]}]});
  await view.render();const input=view.signal("input");
  assert.equal(view.signal("row").lo,3);
  input.step=2;view.signal("input",input);await view.render();
  assert.equal(view.signal("row").lo,3);
  view.signal("input",input,{force:true});await view.render();
  assert.equal(view.signal("row").lo,2);
});

test("array tuples retain named fields, holes and cyclic aliases",async()=>{
  const view=createVegaView({signals:[{name:"input",value:null},{name:"row",update:"data('t')[0]"}],
    data:[{name:"t",values:{signal:"[input]"},transform:[{type:"formula",expr:"datum[0]+3",as:"sum"}]}]});
  const input=[1];input.length=4;input[2]=undefined;input.note={n:2};input.self=input;
  input['01']='named';input['4294967295']='large';input.push='own';
  view.signal("input",input);await view.render();
  assert.equal(view.signal("input"),input);assert.equal(view.signal("row"),input);
  assert.equal(input.sum,4);assert.equal(input.self,input);assert.equal(input.note.n,2);
  assert.equal(input['01'],'named');assert.equal(input['4294967295'],'large');assert.equal(input.push,'own');
  assert.equal(input.length,4);assert.equal(Object.hasOwn(input,1),false);assert.equal(Object.hasOwn(input,2),true);assert.equal(Object.hasOwn(input,3),false);
  const snapshot=view.getState().signals.$.input;
  assert.equal(snapshot.self,snapshot);assert.equal(snapshot.note.n,2);assert.equal(snapshot.sum,4);
  assert.equal(Object.hasOwn(snapshot,1),false);assert.equal(Object.hasOwn(snapshot,2),true);
  const restored=createVegaView({signals:[{name:"input",value:null}]},{state:view.getState()});
  await restored.render();const restoredInput=restored.signal("input");
  assert.equal(restoredInput.self,restoredInput);assert.equal(restoredInput.sum,4);
  assert.equal(Object.hasOwn(restoredInput,1),false);assert.equal(Object.hasOwn(restoredInput,2),true);
  delete input.note;input.length=2;input[1]=9;view.signal("input",input);
  await view.render();
  assert.equal(view.signal("input"),input);assert.equal(input.self,input);
  assert.equal(Object.hasOwn(input,"note"),false);assert.equal(input.length,2);assert.equal(input[1],9);
});

test("state snapshots preserve RegExp progress and typed aliases",async()=>{
  const view=createVegaView({signals:[{name:"pattern",init:"regexp('a','g')"},{name:"alias",init:"pattern"},{name:"color",init:"rgb('red')"}]});
  await view.render();const pattern=view.signal("pattern");pattern.lastIndex=3;view.signal("pattern",pattern);await view.render();
  const snapshot=view.getState();
  assert.equal(snapshot.signals.$.pattern.lastIndex,3);
  assert.equal(snapshot.signals.$.alias,snapshot.signals.$.pattern);
  assert.notEqual(snapshot.signals.$.pattern,pattern);
  assert.equal(snapshot.signals.$.color[Symbol.toStringTag],"VegaColor");
  const restored=createVegaView({signals:[{name:"pattern",value:null},{name:"alias",value:null},{name:"color",value:null}]},{state:snapshot});
  await restored.render();assert.equal(restored.signal("pattern").lastIndex,3);
  assert.equal(restored.signal("alias"),restored.signal("pattern"));
});

test("RegExp indices flags survive native evaluation, transport and snapshots",async()=>{
  const spec={signals:[{name:"pattern",init:"regexp('a','ygd')"},{name:"alias",init:"pattern"},{name:"flags",update:"pattern.flags"},{name:"indices",update:"pattern.hasIndices"},{name:"plain",update:"regexp('a').hasIndices"}]};
  const view=createVegaView(spec);await view.render();const pattern=view.signal("pattern");
  assert.equal(pattern.flags,"dgy");assert.equal(pattern.hasIndices,true);assert.equal(view.signal("flags"),"dgy");assert.equal(view.signal("indices"),true);assert.equal(view.signal("plain"),false);
  assert.deepEqual(pattern.exec("aa").indices[0],[0,1]);await view.render();assert.equal(pattern.lastIndex,1);
  const snapshot=view.getState();assert.equal(snapshot.signals.$.pattern.flags,"dgy");assert.equal(snapshot.signals.$.pattern.lastIndex,1);
  const restored=createVegaView(spec,{state:snapshot});await restored.render();assert.equal(restored.signal("pattern").hasIndices,true);assert.equal(restored.signal("pattern").lastIndex,1);assert.equal(restored.signal("alias"),restored.signal("pattern"));
});

test("RegExp source metadata matches the transported RegExp instance",async()=>{
  const spec={signals:[{name:"pattern",init:"regexp('a/b\\nc')"},{name:"source",update:"pattern.source"},{name:"empty",update:"regexp('').source"}]};
  const view=createVegaView(spec);await view.render();
  assert.equal(view.signal("source"),"a\\/b\\nc");assert.equal(view.signal("source"),view.signal("pattern").source);assert.equal(view.signal("empty"),"(?:)");
  await view.render();assert.equal(view.signal("source"),view.signal("pattern").source);
  const restored=createVegaView(spec,{state:view.getState()});await restored.render();assert.equal(restored.signal("source"),restored.signal("pattern").source);
  await assert.rejects(renderVega({signals:[{name:"bad",init:"regexp(7)"}]}),/Please pass a string or RegExp argument to regexp/);
  await assert.rejects(renderVega({signals:[{name:"bad",init:"regexp('a',null)"}]}),/Please pass a string flags argument to regexp/);
});

test("aggregate replacements retain tuple IDs through mutations and snapshots",async()=>{
  const view=createVegaView({signals:[{name:"go",value:0},{name:"saved",value:null},{name:"current",update:"data('sum')[0]"}],data:[
    {name:"base",values:[{x:2}],on:[{trigger:"go",modify:"data('base')[0]",values:"{x:2}"}]},
    {name:"sum",source:"base",transform:[{type:"aggregate",fields:["x"],ops:["sum"],as:["sum"]}]}
  ]});
  await view.render();const old=view.signal("current");view.signal("saved",old);await view.render();
  view.signal("go",1);await view.render();const current=view.signal("current");
  const {tupleid}=await import('../dist/index.js');
  assert.notEqual(old,current);assert.equal(tupleid(old),tupleid(current));assert.equal(current.sum,2);
  const snapshot=view.getState();
  assert.notEqual(snapshot.signals.$.saved,snapshot.signals.$.current);
  assert.equal(tupleid(snapshot.signals.$.saved),tupleid(snapshot.signals.$.current));
  const restored=createVegaView({signals:[{name:"saved",value:null},{name:"current",value:null}]},{state:snapshot});
  await restored.render();
  assert.notEqual(restored.signal("saved"),restored.signal("current"));
  assert.equal(tupleid(restored.signal("saved")),tupleid(restored.signal("current")));
});

test("signal-valued interpolation updates scale-dependent signals",async()=>{
  const view=createVegaView({signals:[{name:"mode",value:"rgb"},{name:"gamma",value:1},{name:"mid",update:"scale('c',0.5)"}],
    scales:[{name:"c",domain:[0,1],range:["red","blue"],interpolate:{type:{signal:"mode"},gamma:{signal:"gamma"}}}]});
  await view.render();assert.equal(view.signal("mid"),"rgb(128, 0, 128)");
  view.signal("gamma",2.2);await view.render();assert.equal(view.signal("mid"),"rgb(186, 0, 186)");
  view.signal("mode","hsl");await view.render();assert.equal(view.signal("mid"),"rgb(255, 0, 255)");
});

test("raw scale domains bypass modifiers and propagate subsequent updates",async()=>{
  const view=createVegaView({signals:[{name:"raw",value:[11,19]},{name:"mapped",update:"scale('s',15)"},{name:"domain",update:"domain('s')"}],
    scales:[{name:"s",domain:[0,100],domainRaw:{signal:"raw"},domainMin:1,domainMax:90,domainMid:50,padding:10,nice:true,zero:true,range:[0,100]}]});
  await view.render();assert.equal(view.signal("mapped"),50);assert.deepEqual(view.signal("domain"),[11,19]);
  view.signal("raw",[10,30]);await view.render();assert.equal(view.signal("mapped"),25);assert.deepEqual(view.signal("domain"),[10,30]);
});

test("identifier counters are shared across scopes and survive setters and snapshots",async()=>{
  const counter=":vega_identifier:";
  const view=createVegaView({signals:[{name:"input",value:[{id:7},{id:0}]},{name:"assigned",update:"data('a')[1].id"}],data:[
    {name:"a",values:{signal:"input"},transform:[{type:"identifier",as:"id"}]},
    {name:"b",values:[{}],transform:[{type:"identifier",as:"id"}]}
  ],marks:[{type:"group",data:[{name:"c",values:[{}],transform:[{type:"identifier",as:"id"}]}]}]});
  await view.render();assert.equal(view.signal("assigned"),1);assert.equal(view.signal(counter),3);
  await view.render();assert.equal(view.signal(counter),3);
  view.signal(counter,40).signal("input",[{id:7},{id:0}]);await view.render();
  assert.equal(view.signal("assigned"),41);assert.equal(view.signal(counter),41);
  const restored=createVegaView({signals:[{name:"assigned",update:"data('new')[0].id"}],data:[{name:"new",values:[{}],transform:[{type:"identifier",as:"id"}]}]},{state:view.getState()});
  await restored.render();assert.equal(restored.signal("assigned"),42);assert.equal(restored.signal(counter),42);
});

test("a trapped WASM instance is discarded before the next render",async(t)=>{
  const instantiate=WebAssembly.instantiate;let instances=0;
  t.mock.method(WebAssembly,"instantiate",async(...args)=>{
    const instance=await instantiate(...args);instances++;
    return instances===1?{exports:{...instance.exports,vega_render(){throw new WebAssembly.RuntimeError("unreachable");}}}:instance;
  });
  const view=createVegaView({signals:[{name:"n",value:1}]});
  await assert.rejects(view.render(),/WebAssembly.*512 MiB/);
  await view.render();assert.equal(instances,2);assert.equal(view.signal("n"),1);
});

test("failed input and output budgets recover without losing setters or native tuple identity",async()=>{
  const spec={signals:[{name:"kind",value:"number"},{name:"rows",update:"data('t')"}],data:[{name:"t",values:Array.from({length:20},(_,x)=>({x:String(x+1)})),format:{parse:{x:{signal:"kind"}}},transform:[{type:"formula",expr:"isString(datum.x)",as:"str",initonly:true}]}]};
  for(const maxOperations of [0,1000,3000]){
    const limits={maxOperations:1_000_000};const view=createVegaView(spec,{limits});await view.render();const row=view.signal("rows")[0];
    limits.maxOperations=maxOperations;view.signal("kind","string");await assert.rejects(view.render(),/limit/);
    row.hostEdit="after failure";limits.maxOperations=1_000_000;await view.render();
    assert.equal(view.signal("kind"),"string");assert.equal(view.signal("rows")[0],row);assert.equal(row.x,"1");assert.equal(row.str,true);assert.equal(row.hostEdit,"after failure");
  }
});

test("accepted forced setters and events are not replayed after output failure",async()=>{
  const limits={maxOutputBytes:1_000_000};
  const view=createVegaView({signals:[{name:"x",value:1},{name:"calls",value:0,on:[{events:{signal:"x"},update:"calls+1"}]},{name:"clicks",value:0,on:[{events:"click",update:"clicks+1"}]}]},{limits});
  await view.render();limits.maxOutputBytes=1;view.signal("x",1,{force:true});await assert.rejects(view.render(),/limit/);
  limits.maxOutputBytes=1_000_000;await view.render();assert.equal(view.signal("calls"),1);
  limits.maxOutputBytes=1;await assert.rejects(view.dispatch({type:"click"}),/limit/);
  limits.maxOutputBytes=1_000_000;await view.render();assert.equal(view.signal("clicks"),1);assert.equal(view.signal("calls"),1);
});

test("recovery preserves accepted resource pulses and later host edits",async()=>{
  let fail=true,stopped=false;const view=createVegaView({signals:[{name:"path",value:"a.json",on:[{events:"click",update:"'b.json'"}]},{name:"calls",value:0,on:[{events:"click",update:"calls+1"}]},{name:"payload",value:{x:1}},{name:"rows",update:"data('t')"}],data:[{name:"t",url:{signal:"path"}}]}, {checkBudget:()=>{if(stopped)throw new Error("resource stopped");},readFile:async path=>{if(path==="/b.json"&&fail){fail=false;stopped=true;}return new TextEncoder().encode('[{"x":1}]');}});
  await view.render();const payload=view.signal("payload");await assert.rejects(view.dispatch({type:"click"}),/resource stopped/);
  stopped=false;payload.x=9;await view.render();assert.equal(view.signal("calls"),1);assert.equal(view.signal("path"),"b.json");assert.equal(view.signal("payload"),payload);assert.equal(payload.x,9);
});

test("accepted object setters retain caller identity and subsequent edits after failure",async()=>{
  const limits={maxOutputBytes:1_000_000};const view=createVegaView({signals:[{name:"obj",value:null}]},{limits});await view.render();
  const obj={x:1};limits.maxOutputBytes=1;view.signal("obj",obj);await assert.rejects(view.render(),/limit/);
  obj.x=2;obj.self=obj;limits.maxOutputBytes=1_000_000;await view.render();assert.equal(view.signal("obj"),obj);assert.equal(obj.x,2);assert.equal(obj.self,obj);
});

test("recovery merges accepted native changes with later host deletions and typed edits",async()=>{
  const limits={maxOutputBytes:1_000_000};const view=createVegaView({signals:[{name:"kind",value:"number"},{name:"rows",update:"data('t')"},{name:"arr",value:[1,2,3]},{name:"stamp",init:"datetime(2020,0,1)"},{name:"pattern",init:"regexp('a','g')"}],data:[{name:"t",values:[{x:"2",old:true}],format:{parse:{x:{signal:"kind"}}}}]},{limits});
  await view.render();const row=view.signal("rows")[0],arr=view.signal("arr"),stamp=view.signal("stamp"),pattern=view.signal("pattern");
  limits.maxOutputBytes=1;view.signal("kind","string");await assert.rejects(view.render(),/limit/);
  delete row.old;row.self=row;arr.length=2;delete arr[1];arr.owner=row;stamp.setTime(1234);pattern.lastIndex=3;
  limits.maxOutputBytes=1_000_000;await view.render();
  assert.equal(view.signal("rows")[0],row);assert.equal(row.x,"2");assert.equal(Object.hasOwn(row,"old"),false);assert.equal(row.self,row);
  assert.equal(view.signal("arr"),arr);assert.equal(arr.length,2);assert.equal(Object.hasOwn(arr,1),false);assert.equal(arr.owner,row);
  assert.equal(view.signal("stamp"),stamp);assert.equal(+stamp,1234);assert.equal(view.signal("pattern"),pattern);assert.equal(pattern.lastIndex,3);
});

test("rejected setters do not overwrite newer queued values and retain pending force",async()=>{
  const limits={maxOperations:1_000_000};const view=createVegaView({signals:[{name:"x",value:1},{name:"calls",value:0,on:[{events:{signal:"x"},update:"calls+1"}]}]},{limits});await view.render();
  limits.maxOperations=0;view.signal("x",2);const failed=view.render();view.signal("x",3);limits.maxOperations=1_000_000;const newer=view.render();
  await assert.rejects(failed,/limit/);await newer;await view.render();assert.equal(view.signal("x"),3);
  const calls=view.signal("calls");limits.maxOperations=0;view.signal("x",3,{force:true});await assert.rejects(view.render(),/limit/);
  limits.maxOperations=1_000_000;await view.render();await view.render();assert.equal(view.signal("calls"),calls+1);
});

test("dataset URL loads follow recorded per-operator generations and parameter identity",async()=>{
  const {spec,steps}=JSON.parse(await readFile(new URL("url-refresh-reference.json",import.meta.url),"utf8"));
  spec.signals.push({name:"seen",update:"[data('direct')[0].id,data('computed')[0].id,data('formatted')[0].id]"});
  const calls=[];const view=createVegaView(spec,{readFile:async path=>{calls.push(path.slice(1));const id=calls.length;return new TextEncoder().encode(JSON.stringify({a:[{id}],b:[{id:id*10}]}));}});
  for(const step of steps){if(step.name)view.signal(step.name,step.value,{force:step.force});await view.render();assert.deepEqual(view.signal("seen"),step.values,JSON.stringify(step));assert.deepEqual(calls,step.calls);}
});

test("URL generations replace cached bytes and retain fixed offline dataset snapshots",async()=>{
  const runtime={},calls=[];const spec={signals:[{name:"prop",value:"a"},{name:"seen",update:"[data('one')[0].id,data('two')[0].id]"}],data:[{name:"one",url:"shared.json",format:{property:{signal:"prop"}}},{name:"two",url:"shared.json",format:{property:"a"}}]};
  const view=createVegaView(spec,{runtime,limits:{maxInputBytes:10000},readFile:async path=>{calls.push(path);const id=calls.length;return new TextEncoder().encode(JSON.stringify({a:[{id}],b:[{id:id*10}],padding:"x".repeat(1000)}));}});
  // Vega 6.5 starts static root requests before the dynamic-format dataflow load.
  await view.render();assert.deepEqual(view.signal("seen"),[2,1]);
  for(let i=0;i<12;i++){view.signal("prop",i%2?"a":"b");await view.render();assert.equal(Object.keys(runtime.files).length,2);}
  const embeddedFiles={...runtime.files};const offline=createVegaView(spec,{runtime:{embeddedFiles},readFile:()=>{throw new Error("offline data should use embedded dataset bytes");}});
  await offline.render();assert.deepEqual(offline.signal("seen"),[14,1]);offline.signal("prop","b");await offline.render();assert.deepEqual(offline.signal("seen"),[140,1]);
  assert.equal(Object.keys(embeddedFiles).length,2);
});

test("detached scopes release their data resource generations",async()=>{
  const runtime={};let reads=0;const view=createVegaView({signals:[{name:"remove",value:false}],data:[{name:"groups",values:[{id:1}],on:[{trigger:"remove",remove:"true"}]}],marks:[{type:"group",from:{data:"groups"},data:[{name:"remote",url:"rows.json"}]}]},{runtime,readFile:async()=>{reads++;return new TextEncoder().encode("[]");}});
  await view.render();assert.equal(reads,1);assert.equal(Object.keys(runtime.files).length,1);
  view.signal("remove",true);await view.render();assert.equal(Object.keys(runtime.files).length,0);
});

test("same-URL property retries preserve pending host edits and one generation",async()=>{
  const runtime={};let reads=0,fail=false,stopped=false,release,started;
  const view=createVegaView({signals:[{name:"prop",value:"a"},{name:"obj",value:{x:1}},{name:"rows",update:"data('t')"}],data:[{name:"t",url:"shared.json",format:{property:{signal:"prop"}}}]},{runtime,checkBudget:()=>{if(stopped)throw new Error("retry this generation");},readFile:async()=>{reads++;if(fail){fail=false;stopped=true;}if(started){started();await new Promise(resolve=>{release=resolve;});}return new TextEncoder().encode('{"a":[{"x":1}],"b":[{"x":2}]}');}});
  await view.render();const obj=view.signal("obj");fail=true;view.signal("prop","b");await assert.rejects(view.render(),/retry this generation/);stopped=false;
  const ready=new Promise(resolve=>{started=resolve;});const pending=view.render();await ready;obj.x=9;obj.self=obj;release();await pending;
  assert.equal(view.signal("rows")[0].x,2);assert.equal(view.signal("obj"),obj);assert.equal(obj.x,9);assert.equal(obj.self,obj);assert.equal(reads,3);assert.equal(Object.keys(runtime.files).length,1);
});

test("mutating a format signal object reloads only after its explicit forced pulse",async()=>{
  let calls=0;const view=createVegaView({signals:[{name:"fmt",value:{property:"a"}},{name:"rows",update:"data('t')"}],data:[{name:"t",url:"rows.json",format:{signal:"fmt"}}]},{readFile:async()=>{calls++;return new TextEncoder().encode('{"a":[{"x":1}],"b":[{"x":2}]}');}});
  await view.render();const fmt=view.signal("fmt"),row=view.signal("rows")[0];fmt.property="b";await view.render();assert.equal(view.signal("rows")[0],row);assert.equal(row.x,1);assert.equal(calls,1);
  view.signal("fmt",fmt,{force:true});await view.render();assert.equal(view.signal("rows")[0].x,2);assert.equal(calls,2);
});

test("selection ID results retain actual InternSet semantics and captured Date keys",async()=>{
  const reference=JSON.parse(await readFile(new URL('./intern-set-reference.json',import.meta.url),'utf8'));
  const view=createVegaView({signals:[{name:'rows',value:[{unit:'a',_vgsid_:3},{unit:'b',_vgsid_:1},{unit:'a',_vgsid_:3},{unit:'b',_vgsid_:2}]},{name:'ids',update:"vlSelectionResolve('s')._vgsid_"},{name:'alias',update:'ids'},{name:'saved',value:null},{name:'tick',value:0},{name:'size',update:'tick+ids.size'}],data:[{name:'s',values:{signal:'rows'}}]});
  await view.render();const ids=view.signal('ids');assert.ok(ids instanceof Set);assert.equal(ids.constructor.name,reference.type.constructor);assert.equal(Object.prototype.toString.call(ids),reference.type.tag);assert.deepEqual([...ids],reference.type.values);assert.equal(ids.size,reference.type.size);assert.deepEqual([ids.has(1),ids.has(9)],reference.type.has);assert.equal(JSON.stringify(ids),reference.type.json);assert.deepEqual(Object.keys(ids),reference.type.keys);assert.deepEqual(Object.getOwnPropertyNames(ids),reference.type.ownNames);assert.equal(view.signal('alias'),ids);
  const d1=new Date(100),d2=new Date(100),object={},other={};const set=new ids.constructor([d1,d2,100,object,other,NaN,NaN,-0,+0]);assert.equal(set.size,5);assert.equal([...set][0],d1);assert.ok(set.has(new Date(100)));assert.ok(set.has(100));assert.ok(set.has(NaN));assert.ok(!set.has({}));set.add(set);set.note={owner:set,date:d1};view.signal('saved',set);await view.render();assert.equal(view.signal('saved'),set);assert.equal(set.note.owner,set);assert.equal(set.note.date,d1);
  d1.setTime(300);await view.render();assert.ok(set.has(new Date(100)));assert.ok(!set.has(new Date(300)));assert.ok(set.has(100));assert.ok(!set.has(300));set.clear();await view.render();set.add(new Date(100));assert.equal([...set][0],d1);assert.equal(set.delete(new Date(100)),true);const fresh=new Date(100);set.add(fresh);assert.equal([...set][0],fresh);await view.render();assert.equal([...set][0],fresh);
  const snapshot=view.getState();const saved=snapshot.signals.$.saved;assert.ok(saved instanceof Set);assert.equal(saved.constructor.name,'InternSet');assert.notEqual(saved,set);assert.equal(saved.note.owner,saved);const restored=createVegaView({signals:[{name:'saved',value:null}]},{state:snapshot});await restored.render();assert.equal(restored.signal('saved').constructor.name,'InternSet');assert.ok(restored.signal('saved').has(new Date(100)));
  ids.add(9);view.signal('tick',1);await view.render();assert.equal(view.signal('ids'),ids);assert.equal(view.signal('size'),5);
});

test("plain Sets preserve caller identity aliases named fields and bounded membership",async()=>{
  const limits={maxItems:1000,maxOperations:100000};const view=createVegaView({signals:[{name:'value',value:null},{name:'alias',update:'value'}]},{limits});await view.render();const a=new Date(1),b=new Date(1),set=new Set([a,b,NaN,-0]);set.add(set);set.note={set};set.values='shadow';view.signal('value',set);await view.render();assert.equal(view.signal('value'),set);assert.equal(view.signal('alias'),set);assert.equal(set.constructor,Set);assert.equal(set.size,5);assert.ok(!set.has(new Date(1)));assert.ok(set.has(a));assert.equal(set.note.set,set);assert.equal(set.values,'shadow');
  set.delete(a);set.add(7);await view.render();assert.ok(!set.has(a));assert.ok(set.has(b));assert.ok(set.has(7));const clone=view.getState().signals.$.value;assert.equal(clone.constructor,Set);assert.ok(clone.has(clone));assert.equal(clone.note.set,clone);
  view.signal('value',new Set(Array.from({length:1001},(_,i)=>i)));await assert.rejects(view.render(),/limit/);view.signal('value',set);await view.render();assert.equal(view.signal('value'),set);
});

test("Set host edits survive accepted budget failures and pending resource resumes",async()=>{
  for(const intern of [false,true]){
    const runtime={},limits={maxOperations:1000000};let release,started;
    const view=createVegaView({signals:[{name:'value',value:null},{name:'tick',value:0},{name:'url',value:'a'},{name:'ids',update:"vlSelectionResolve('seed')._vgsid_"}],data:[{name:'seed',values:[{unit:'a',_vgsid_:1}]},{name:'work',values:Array.from({length:200},(_,x)=>({x})),transform:[{type:'formula',expr:'datum.x+tick',as:'n'}]},{name:'remote',url:{signal:'url'}}]},{runtime,limits,readFile:async()=>{if(started){started();await new Promise(r=>{release=r;});}return new TextEncoder().encode('[]');}});
    await view.render();const Type=intern?view.signal('ids').constructor:Set,set=new Type([1,2]),date=new Date(3);set.add(date);set.note={set};view.signal('value',set);await view.render();limits.maxOutputBytes=1;view.signal('tick',1);await assert.rejects(view.render(),/limit/);assert.equal(runtime.inputAccepted,true);set.delete(1);set.add(set);set.add(4);delete set.note;date.setTime(30);delete limits.maxOutputBytes;await view.render();assert.equal(view.signal('value'),set);assert.deepEqual([...set],[2,date,set,4]);assert.equal(date.getTime(),30);assert.equal(Object.hasOwn(set,'note'),false);if(intern){assert.ok(set.has(3));assert.ok(!set.has(30));assert.equal(set._intern.get(3),date);}
    const ready=new Promise(r=>{started=r;});view.signal('url','b');const pending=view.render();await ready;set.clear();set.add(set);set.add(intern?new Date(3):date);date.setTime(40);release();await pending;assert.equal(view.signal('value'),set);assert.deepEqual([...set],[set,date]);assert.equal(date.getTime(),40);if(intern){assert.ok(set.has(new Date(3)));assert.equal(set._intern.get(3),date);}
  }
});

test("selection field getters preserve cached paths metadata brands and invocation argument identity",async()=>{
  const spec={signals:[{name:'field',value:{field:'a.b',type:'E'}},{name:'entries',update:"[{unit:'a',fields:[field],values:[7]}]"},{name:'tick',value:0},{name:'selected',update:"tick>=0 && vlSelectionTest('store',{a:{b:7},z:7})"}],data:[{name:'store',values:{signal:'entries'}},{name:'bin',values:[{x:1}],transform:[{type:'bin',field:'x',extent:[0,3],step:1,signal:'bins'}]}]};
  const view=createVegaView(spec);await view.render();const field=view.signal('field'),getter=field.getter;assert.equal(typeof getter,'function');assert.equal(getter.name,'');assert.equal(getter.length,1);assert.deepEqual(Object.keys(getter),['fields','fname']);assert.deepEqual(getter.fields,['a.b']);assert.equal(getter.fname,'a.b');const brand=Object.getOwnPropertySymbols(getter).find(symbol=>symbol.description==='vega_selection_getter');assert.ok(brand);assert.equal(getter[brand],true);
  const nested={x:1},row={a:{b:nested}};nested.self=nested;assert.equal(getter(row),nested);assert.equal(getter({a:{b:getter}}),undefined);assert.equal(getter(getter),undefined);assert.throws(()=>getter({}),/undefined/);assert.equal(getter({a:{}}),undefined);
  const fields=getter.fields;getter.fields[0]='metadata only';getter.fname='renamed';getter.self=getter;field.field='z';view.signal('tick',1);await view.render();assert.equal(field.getter,getter);assert.equal(getter(row),nested);assert.equal(getter.fields,fields);assert.equal(getter.fname,'renamed');
  const snapshot=view.getState();const copy=snapshot.signals.$.field.getter;assert.notEqual(copy,getter);assert.equal(copy.self,copy);assert.equal(copy(row),nested);assert.ok(copy[brand]);
  delete getter[brand];view.signal('tick',2);await view.render();const next=field.getter;assert.notEqual(next,getter);assert.equal(next({z:nested}),nested);assert.equal(getter(row),nested);
  field.getter=view.signal('bins');view.signal('tick',3);await view.render();assert.notEqual(field.getter,view.signal('bins'));assert.equal(field.getter({z:nested}),nested);
});

test("selection getter metadata and unbranding survive accepted failures and resource waits",async()=>{
  const runtime={},limits={maxOperations:1000000};let started,release;
  const spec={signals:[{name:'field',value:{field:'a',type:'E'}},{name:'entries',update:"[{unit:'a',fields:[field],values:[7]}]"},{name:'tick',value:0},{name:'url',value:'a'},{name:'selected',update:"tick>=0 && vlSelectionTest('store',{a:7,b:7})"}],data:[{name:'store',values:{signal:'entries'}},{name:'work',values:Array.from({length:200},(_,x)=>({x})),transform:[{type:'formula',expr:'datum.x+tick+tick+tick+tick+tick+tick+tick+tick+tick+tick',as:'n'}]},{name:'remote',url:{signal:'url'}}]};
  const view=createVegaView(spec,{runtime,limits,readFile:async()=>{if(started){started();await new Promise(r=>{release=r;});}return new TextEncoder().encode('[]');}});await view.render();const field=view.signal('field'),getter=field.getter,brand=Object.getOwnPropertySymbols(getter)[0],metadata=getter.fields;
  limits.maxOutputBytes=1;view.signal('tick',1);await assert.rejects(view.render(),/limit/);assert.equal(runtime.inputAccepted,true);getter.fname='after failure';getter.fields[0]='changed';getter.self=getter;delete getter[brand];delete limits.maxOutputBytes;await view.render();assert.equal(getter.fname,'after failure');assert.equal(getter.fields,metadata);assert.equal(getter.fields[0],'changed');assert.equal(getter.self,getter);assert.equal(getter[brand],undefined);const value={};assert.equal(getter({a:value}),value);
  view.signal('tick',2);await view.render();assert.notEqual(field.getter,getter);const current=field.getter;const ready=new Promise(r=>{started=r;});view.signal('url','b');const pending=view.render();await ready;current.fname='during resource';current.self=current;release();await pending;assert.equal(field.getter,current);assert.equal(current.fname,'during resource');assert.equal(current.self,current);assert.equal(current({a:value}),value);
});

test("environment functions preserve headless undefined sizes instead of plot dimensions",async()=>{
  const view=createVegaView({width:37,height:19,signals:[{name:"win",update:"windowSize()"},{name:"container",update:"containerSize()"},{name:"display",update:"screen()"}]});
  await view.render();assert.deepEqual(view.signal("win"),[undefined,undefined]);assert.deepEqual(view.signal("container"),[undefined,undefined]);assert.deepEqual(view.signal("display"),{});
});

test("environment snapshots read host sizes on existing dependencies and distinguish resize sources",async()=>{
  const previous=globalThis.window;
  const host={innerWidth:640,innerHeight:480,screen:{width:1024,height:768,availWidth:1024,availHeight:768,availLeft:0,availTop:0,colorDepth:24,pixelDepth:24,orientation:{type:"landscape-primary",angle:0}}};
  globalThis.window=host;
  try{
    const container={clientWidth:305,clientHeight:185};
    const view=createVegaView({width:37,height:19,signals:[{name:"tick",value:0},{name:"once",update:"windowSize()"},{name:"changed",update:"tick>=0?windowSize():[]"},{name:"win",init:"windowSize()",on:[{events:"window:resize",update:"windowSize()"}]},{name:"container",init:"containerSize()",on:[{events:"container:resize",update:"containerSize()"}]},{name:"display",update:"screen()"},{name:"alias",update:"display"},{name:"fresh",update:"screen()!==screen() && screen().orientation!==screen().orientation"}]},{runtime:{container}});
    await view.render();assert.deepEqual(view.signal("win"),[640,480]);assert.deepEqual(view.signal("container"),[305,185]);assert.deepEqual(view.signal("display"),host.screen);assert.equal(view.signal("alias"),view.signal("display"));assert.equal(view.signal("fresh"),true);
    const display=view.signal("display");display.width=-1;display.orientation.angle=-1;assert.equal(host.screen.width,1024);assert.equal(host.screen.orientation.angle,0);
    host.innerWidth=900;host.innerHeight=600;container.clientWidth=415;container.clientHeight=235;
    await view.dispatch({type:"resize",source:"window",inView:false});assert.deepEqual(view.signal("win"),[900,600]);assert.deepEqual(view.signal("container"),[305,185]);assert.deepEqual(view.signal("once"),[640,480]);assert.deepEqual(view.signal("changed"),[640,480]);assert.equal(view.signal("display"),display);assert.equal(display.width,-1);
    await view.dispatch({type:"resize",source:"container",inView:true});assert.deepEqual(view.signal("container"),[415,235]);
    view.signal("tick",1);await view.render();assert.deepEqual(view.signal("changed"),[900,600]);assert.deepEqual(view.signal("once"),[640,480]);
  }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});

test("environment reads after an initial resource wait use the resumed host dimensions",async()=>{
  const previous=globalThis.window;globalThis.window={innerWidth:640,innerHeight:480};
  try{
    let loaded,release;const waiting=new Promise(resolve=>release=resolve),entered=new Promise(resolve=>loaded=resolve);
    const view=createVegaView({data:[{name:"t",url:"data.json",format:{type:"json"}}],signals:[{name:"once",update:"windowSize()"},{name:"after",update:"data('t').length ? windowSize() : []"}]},{readFile:async()=>{loaded();await waiting;return new TextEncoder().encode("[{}]");}});
    const pending=view.render();await Promise.race([entered,pending]);globalThis.window.innerWidth=900;globalThis.window.innerHeight=600;release();await pending;
    assert.deepEqual(view.signal("once"),[900,600]);assert.deepEqual(view.signal("after"),[900,600]);
  }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});

test("external resource URLs use only the explicitly supplied caller callback",async()=>{
  const pixel=Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==","base64"));
  const original=globalThis.fetch;let fetches=0;globalThis.fetch=()=>{fetches++;throw new Error("unexpected automatic fetch");};
  try{
    for(const [url,baseURL,expected] of [["https://tiles.example.test/a%20b.png?rev=1#part",undefined,"https://tiles.example.test/a%20b.png?rev=1#part"],["../tile.png?rev=2","https://tiles.example.test/root/","https://tiles.example.test/tile.png?rev=2"]]){
      const paths=[];const spec={width:10,height:10,marks:[{type:"image",encode:{update:{url:{value:url},width:{value:10},height:{value:10}}}}]};
      await assert.rejects(renderVega(spec,{baseURL}),/capability|external|network/);
      const view=createVegaView(spec,{baseURL,readFile:async path=>{paths.push(path);return pixel;}});
      const svg=new TextDecoder().decode(await view.render());await view.render();assert.deepEqual(paths,[expected]);assert.ok(svg.includes('xlink:href="data:image/png;base64,'));
      const reason=new Error("caller rejected URL"),diagnostics=[];
      const empty=new TextDecoder().decode(await renderVega(spec,{baseURL,onDiagnostic:message=>diagnostics.push(message),readFile:async()=>{throw reason;}}));
      assert.ok(empty.includes('xlink:href=""'));assert.deepEqual(diagnostics,[]);
      await assert.rejects(renderVega(spec,{baseURL,readFile:async()=>pixel,limits:{maxInputBytes:JSON.stringify(spec).length+1}}),/input byte limit/);
    }
    const paths=[];await renderVega({data:[{name:"t",url:"https://data.example.test/rows.json?rev=2"}]},{readFile:async path=>{paths.push(path);return new TextEncoder().encode("[]");}});assert.deepEqual(paths,["https://data.example.test/rows.json?rev=2"]);assert.equal(fetches,0);
  }finally{globalThis.fetch=original;}
});
