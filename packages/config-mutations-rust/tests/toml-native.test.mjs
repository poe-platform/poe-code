import assert from 'node:assert/strict';
import {test} from 'node:test';
import {tomlFormat} from '../dist/toml.js';
// Recorded from smol-toml 1.7.1; keep compatibility independent of a live SDK.
import recorded from './fixtures/toml-native.json' with {type:'json'};
function comparable(value){if(value instanceof Date)return {time:value.getTime(),iso:value.toISOString(),local:value.isLocal(),date:value.isDate(),clock:value.isTime(),datetime:value.isDateTime()};if(Array.isArray(value))return value.map(comparable);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,comparable(v)]));return value;}
test('native TOML parses tables, arrays, UTF-16 and safe own keys',()=>{
 for(const [source,expected] of [
  ["",{}], [" \u00A0\uFEFF",{}], ["# comment\n",{}],
  ["a = 'text'\n__proto__.safe = true\narr = [1, inf, nan, -0.0]\n",{a:'text',['__proto__']:{safe:true},arr:[1,Infinity,NaN,-0]}],
  ["[[server]]\nname='one'\n[server.env]\nKEY='value'\n[[server]]\nname='two'\n",{server:[{name:'one',env:{KEY:'value'}},{name:'two'}]}],
  ["str = '\uD800'\ntext = \"\\x41\\e\\U0001F980\"\n",{str:'\uD800',text:'A\u001b🦀'}]
 ]){assert.deepEqual(tomlFormat.parse(source),expected);}
 const parsed=tomlFormat.parse('__proto__.safe = true\n');assert.equal(Object.getPrototypeOf(parsed),Object.prototype);assert.equal(Object.prototype.safe,undefined);
});
test('TOML dates retain authored offsets, local forms and mutable Date behavior',()=>{
 for(const {literal,before,after,serialized} of recorded.dates){
  const actual=tomlFormat.parse('updated = '+literal).updated;
  assert.ok(actual instanceof Date);assert.deepEqual(comparable(actual),before);assert.equal(tomlFormat.serialize({updated:actual}),serialized);
  actual.setTime(actual.getTime()+86400000);assert.deepEqual(comparable(actual),after);
  assert.equal(tomlFormat.merge({updated:new Date()},{updated:actual}).updated,actual);
 }
});
test('native serialization matches table/inline formatting and foreign scalar hooks',()=>{
 const date=new Date('2026-08-26T12:34:56.789Z');const customDate=new Date(date);let hooks=0;customDate.toISOString=()=>{hooks++;return 'custom-date';};
 let index=0;
 for(const value of [{}, {scalar:'\uD800\u007F',n:Infinity,nan:NaN,zero:-0,unsafe:1000000000000000100,big:123n,date,missing:undefined,null:null}, {nested:{name:'agent',empty:{}},aot:[{name:'one'},{name:'two',env:{KEY:'value'}}],array:[1,{inline:true},'text']}, {inline:[{nested:[1,2]}]}, {customDate}]){
  const expected=recorded.serialized[index++];assert.equal(tomlFormat.serialize(value),expected);
 }
 assert.equal(hooks,1);
 index=0;
 for(const value of [[],true,{fn(){}},{sym:Symbol('x')},{badDate:new Date(NaN)},{array:[undefined]},{array:[null]}]){
  const expected=recorded.serializationErrors[index++];
  assert.throws(()=>tomlFormat.serialize(value),{name:expected.name,message:expected.message});
 }
 const cycle={};cycle.self=cycle;assert.throws(()=>tomlFormat.serialize(cycle),{message:'Could not stringify the object: maximum object depth exceeded'});
});
test('serialization retains recorded property getter order',()=>{
 function fixture(){const calls=[];const value={};for(const[key,entry]of Object.entries({scalar:'text',nested:{key:'value'},array:[1,2],tables:[{key:'value'}],date:new Date('2026-01-01Z'),null:null,undefined:undefined})){Object.defineProperty(value,key,{enumerable:true,get(){calls.push(key);return entry;}});}return {value,calls};}
 const actual=fixture();assert.equal(tomlFormat.serialize(actual.value),recorded.serialized[5]);assert.deepEqual(actual.calls,recorded.getterCalls);
});
test('serialization transfers snapshots without global JSON hooks or foreign toJSON calls',()=>{
 const value={name:'agent',nested:{enabled:true},date:new Date('2026-01-01Z'),array:[1,'\uD800']};
 let calls=0;Object.defineProperty(value.nested,'toJSON',{value(){calls++;throw Error('foreign hook');}});
 const expected=recorded.serialized[6],stringify=JSON.stringify;
 try{JSON.stringify=()=>{throw Error('global JSON hook');};assert.equal(tomlFormat.serialize(value),expected);assert.equal(calls,0);}
 finally{JSON.stringify=stringify;}
});
test('TOML parser errors retain full codeblocks and UTF-16 line/column diagnostics',()=>{
 for(const [source,expected] of Object.entries(recorded.diagnostics)){
  let actual;try{tomlFormat.parse(source);}catch(error){actual=error;}
  assert.equal(actual.message,expected.message);assert.equal(actual.line,expected.line);assert.equal(actual.column,expected.column);assert.equal(actual.codeblock,expected.codeblock);
 }
});

test('TOML table-array termination retains recorded values and complete diagnostics',async()=>{
 const own=await import('@poe-code/config-mutations-rust/testing');
 const outcome=(parse,source)=>{try{return {value:parse(source)}}catch(error){return {message:error.message,line:error.line,column:error.column,codeblock:error.codeblock}}};
 for(const [source,expected] of recorded.tableArrays){
  assert.deepEqual(outcome(own.parseToml,source),expected,source);
  assert.deepEqual(outcome(tomlFormat.parse,source),expected,source);
 }
});
