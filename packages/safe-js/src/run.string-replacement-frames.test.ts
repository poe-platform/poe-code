import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {name:"hook receiver identity",source:`const v={};const r={};const p={[Symbol.replace](a,b){mark(1);return [a===v,b===r,this===p]}};return String.prototype.replace.call(v,p,r)`,expected:[true,true,true],steps:1},
  {name:"changing hook getter",source:`const p={get [Symbol.replace](){Object.defineProperty(this,Symbol.replace,{get(){throw 'reread'}});mark(1);return function(){mark(2);return 3}}};return 'abc'.replace(p,0)`,expected:3,steps:2},
  {name:"coercion getter",source:`const p={get [Symbol.toPrimitive](){mark(1);return function(hint){mark(2);return 'b'}}};return 'abc'.replace(p,'X')`,expected:'aXc',steps:2},
  {name:"no match still converts replacement",source:`const r={toString(){mark(1);return 'X'}};return 'abc'.replaceAll('z',r)`,expected:'abc',steps:1},
  {name:"flags error before hook",source:`try{'abc'.replaceAll({[Symbol.match]:true,get flags(){mark(1);return ''},get [Symbol.replace](){throw 'wrong order'}},'x')}catch(e){return e instanceof TypeError}`,expected:true,steps:1},
  {name:"async callback returns a promise string",source:`return 'a'.replace('a',async()=>{mark(1);return 'unused'})`,expected:'[object Promise]',steps:1},
  {name:"UTF16 empty matches",source:`let n=0;return '😀'.replaceAll('',()=>{mark(++n);return '-'})`,expected:'-\ud83d-\ude00-',steps:3},
  {name:"replace callback",source:`return 'abc'.replace('b',(s,i,v)=>{mark(1);return s.toUpperCase()+i+v.length})`,expected:'aB13c',steps:1},
  {name:"replaceAll callbacks",source:`return 'aba'.replaceAll('a',(s,i)=>{mark(i===0?1:2);return String(i)})`,expected:'0b2',steps:2},
  {name:"empty search",source:`let n=0;return 'ab'.replaceAll('',()=>{mark(++n);return '-'})`,expected:'-a-b-',steps:3},
  {name:"callback result conversion",source:`return 'aba'.replaceAll('a',(s,i)=>{mark(i===0?1:3);return {toString(){mark(i===0?2:4);return 'X'}}})`,expected:'XbX',steps:4},
  {name:"receiver conversion",source:`const v={toString(){mark(1);return 'aba'}};return String.prototype.replaceAll.call(v,'a',(s,i)=>{if(i===0)mark(2);return 'X'})`,expected:'XbX',steps:2},
  {name:"search conversion",source:`const s={get [Symbol.replace](){mark(1);return undefined},toString(){mark(2);return 'b'}};return 'abc'.replace(s,()=>{mark(3);return 'X'})`,expected:'aXc',steps:3},
  {name:"replacement conversion",source:`const v={toString(){mark(1);return 'abc'}};const s={toString(){mark(2);return 'b'}};const r={toString(){mark(3);return '[$&]'}};return String.prototype.replace.call(v,s,r)`,expected:'a[b]c',steps:3},
  {name:"symbol hook",source:`const s={get [Symbol.replace](){mark(1);return function(v,r){mark(2);return [this===s,v,r]}}};return 'abc'.replace(s,3)`,expected:[true,'abc',3],steps:2},
  {name:"replaceAll flags",source:`const s={get [Symbol.match](){mark(1);return true},get flags(){mark(2);return {toString(){mark(3);return 'g'}}},get [Symbol.replace](){mark(4);return (v,r)=>{mark(5);return v+r}}};return 'abc'.replaceAll(s,'d')`,expected:'abcd',steps:5},
  {name:"nested replacements",source:`return 'a'.replace('a',()=>{const s='b'.replace('b',()=>{mark(1);return 'c'});mark(2);return s})`,expected:'c',steps:2},
  {name:"bound replacement",source:`const r=String.prototype.replaceAll.bind('aba','a');return r((s,i)=>{if(i===0)mark(1);return 'X'})`,expected:'XbX',steps:1},
  {name:"throwing callback",source:`try{'a'.replace('a',()=>{mark(1);throw undefined})}catch(e){return e===undefined}`,expected:true,steps:1},
  {name:"throwing conversion",source:`try{'a'.replace('a',()=>({toString(){mark(1);throw new TypeError('stop')}}))}catch(e){return [e instanceof TypeError,e.message]}`,expected:[true,'stop'],steps:1},
  {name:"retained partial output",source:`return 'aba'.replaceAll('a',(s,i)=>{if(i===2)mark(1);return i===0?'x'.repeat(8000):'Y'}).length`,expected:8002,steps:1},
])("retains string replacement progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated string replacement prefix");
      if (index === step) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(result => {
      throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`);
    })]);
    try {
      await execution.pause();
      snapshot = JSON.parse(await dump(execution).catch(error => {
        throw new Error(`Cannot checkpoint ${name} at step ${step}`, {cause: error});
      }));
    } finally {
      execution.resume();
      expect(await execution).toMatchObject({ok: true, returnValue: expected});
    }
    expect(await run(source, {snapshot, bindings: {mark: (index: number) => {
      if (index <= step) throw new Error("Repeated string replacement prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("accounts for saved replacement output after restore", async () => {
  const source="return 'aba'.replaceAll('a',(s,i)=>{if(i===2)mark();return i===0?'x'.repeat(8000):'Y'}).length";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:8002});}
  const bindings={mark:()=>{throw new Error("Repeated replacement callback");}};
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:8002});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded"});
});
