import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {runInNewContext} from "node:vm";
import {createVegaView} from "../dist/index.js";

const fixture=JSON.parse(await readFile(new URL("./tooltip-reference.json",import.meta.url),"utf8"));

test("presentation samples the current item before a pulse, including failed pulses",async()=>{
  const seen=[],runtime={present:(event,[tooltip,cursor])=>seen.push([event.type,tooltip,cursor])};
  const view=createVegaView(fixture.timing,{runtime});
  await view.render();assert.deepEqual(seen,[]);
  const event={type:"pointermove",inView:true,item:{id:"$/0:0",scope:"$"}};
  await view.dispatch(event);assert.deepEqual(seen.at(-1),["pointermove","tip-0","pointer"]);
  await view.render();view.signal("tick",9);await view.render();
  view.signal("cursor","wait");await view.render();assert.equal(view.signal("cursor"),"wait");
  view.signal("cursor","default");await view.render();assert.equal(seen.length,1);
  await view.dispatch({...event,type:"mouseout"});assert.deepEqual(seen.at(-1),["mouseout","tip-9","pointer"]);
  await view.dispatch(event);assert.deepEqual(seen.at(-1),["pointermove","tip-9","pointer"]);
  view.signal("fail",true);await assert.rejects(view.render());assert.equal(seen.length,3);
  for(const tooltip of ["tip-10","tip-11"]){
    await assert.rejects(view.dispatch(event));
    assert.deepEqual(seen.at(-1),["pointermove",tooltip,"pointer"]);
  }
  view.signal("fail",false);await view.render();assert.equal(seen.length,5);
  await view.dispatch({...event,type:"mouseout"});assert.deepEqual(seen.at(-1),["mouseout","tip-12","pointer"]);
});

test("presentation transport retains Date and ordered shallow values without exporting the scene",async()=>{
  let fields;
  const runtime={present:(_event,value)=>{fields=value;}};
  const view=createVegaView({signals:[{name:"payload",value:null}],marks:[{type:"text",encode:{update:{text:{value:"<safe>"},tooltip:{signal:"payload"}}}}]},{runtime});
  const payload={z:new Date(1577934245000),a:[null,[2],{deep:1}],tail:{x:1}};payload.tail.self=payload;
  view.signal("payload",payload);await view.render();
  await view.dispatch({type:"pointermove",inView:true,item:{id:"$/0:0",scope:"$"}});
  assert.deepEqual(Object.keys(fields[0]),["z","a","tail"]);
  assert.ok(fields[0].z instanceof Date);assert.equal(fields[0].z.getTime(),payload.z.getTime());
  assert.deepEqual(fields[0].a,[null,"[…]","{…}"]);assert.equal(fields[0].tail,"{…}");
  assert.equal(fields[1],undefined);
});

test("offline HTML uses default tooltip formatting and keeps cursor independent of held refresh",async()=>{
  // Exercise the actual embedded function with a small host; native item/pulse
  // timing is covered above, without adding a DOM dependency to the package.
  class Element {
    attributes=[];childNodes=[];nodeType=1;nodeName="svg";style={cursor:"",removeProperty(name){delete this[name];}};listeners=new Map();attrs=new Map();
    addEventListener(name,fn){this.listeners.set(name,fn);}
    setAttribute(name,value){this.attrs.set(name,String(value));}
    getAttribute(name){return this.attrs.get(name)??null;}
    contains(target){return target===this||target===item;}
    closest(){return this===item?this:null;}
    querySelector(){return null;}
    querySelectorAll(){return [];}
  }
  const chart=new Element(),controls=new Element(),error=new Element(),svg=new Element(),item=new Element();
  chart.firstElementChild=svg;item.setAttribute("data-vega-item",JSON.stringify({id:"$/0:0",scope:"$"}));
  let runtime,cursor,tooltip,itemCursor="pointer",fail=false;
  const view={signal:()=>cursor,getState:()=>({listeners:{click:false},signals:{$:{cursor}}}),render:async()=>new Uint8Array(),dispatch:async event=>{
    runtime.present?.(event,[event.item?tooltip:undefined,event.item?itemCursor:undefined]);
    if(fail)throw new Error("encoder failed");
    return new Uint8Array();
  }};
  const source=await readFile(new URL("../src/index.js",import.meta.url),"utf8");
  const interactive=runInNewContext("("+source.slice(source.indexOf("async function interactive("))+")",{
    document:{getElementById:name=>({chart,controls,error})[name]},window:{addEventListener(){}},
    Element,Node:{ELEMENT_NODE:1},DOMParser:class {parseFromString(){return {documentElement:svg};}},
    AbortController,TextDecoder,TextEncoder,Date,performance,
    createVegaView:(_spec,options)=>{runtime=options.runtime;return view;},
  });
  await interactive({}, {}, {}, false);
  assert.equal(chart.style.cursor,"default");assert.equal(chart.getAttribute("title"),null);
  const fire=async(type,target=item)=>{
    const listener=chart.listeners.get(type);assert.equal(typeof listener,"function",type+" default listener");
    listener({target,timeStamp:1});await new Promise(setImmediate);
  };
  for(const row of fixture.values){
    tooltip=row.tooltip;itemCursor=row.cursor;await fire("pointermove");
    assert.equal(chart.getAttribute("title"),row.hoverTitle,row.id+" hover");
    assert.equal(chart.style.cursor,row.cursor);
    await fire("mouseout");assert.equal(chart.getAttribute("title"),row.leaveTitle,row.id+" leave");
  }
  itemCursor="pointer";
  const stamp=new Date(1577934245000),escaped='A < B & "quoted"';
  for(const [value,expected] of [
    [escaped,escaped],
    [{z:stamp,a:[null,[2],{deep:1}],tail:{x:1}},`z: ${stamp}\na: [, […], {…}]\ntail: {…}`],
    [[stamp,null,[2],{deep:1}],`[${stamp}, , […], {…}]`],
    [stamp,String(stamp)],[false,""],[0,""],["",""],
  ]){
    tooltip=value;await fire("pointermove");assert.equal(chart.getAttribute("title"),expected);
    assert.equal(chart.style.cursor,"pointer");
  }
  tooltip="held";await fire("pointermove");tooltip=null;await fire("pointermove");
  assert.equal(chart.getAttribute("title"),"held","null does not invoke the default tooltip");
  tooltip="new";cursor="wait";await fire("click");
  assert.equal(chart.style.cursor,"wait");assert.equal(chart.getAttribute("title"),"held");
  cursor="default";await fire("click");assert.equal(chart.style.cursor,"pointer");
  await fire("mouseout");assert.equal(chart.getAttribute("title"),"");assert.equal(chart.style.cursor,"pointer");
  fail=true;tooltip="before failure";await fire("pointermove");
  assert.equal(chart.getAttribute("title"),"before failure");assert.equal(error.textContent,"Error: encoder failed");
  fail=false;await fire("pointermove",chart);assert.equal(chart.style.cursor,"default");
});
