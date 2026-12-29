import {expect, it} from "vitest";
import {parseEvalScript} from "./parser.js";
import {run} from "../run.js";

it.each(["await","yield","let"])("parses division after Script identifier %s", name => {
  expect(() => parseEvalScript(`var ${name}=8;${name}/2/2;`)).not.toThrow();
});

it.each(["await","yield"])("parses division after contextual %s in an arrow default", name => {
  expect(() => parseEvalScript(`var ${name}=8;const f=(a=${name}/2/2)=>a;`)).not.toThrow();
});

it.each(["await","yield","let"])("executes division by the contextual identifier %s", async name => {
  expect(await run(`return Function('var ${name}=8;return ${name}/2/2')();`)).toMatchObject({ok:true,returnValue:2});
});

it.each([
  "async function f(){return await /x/}",
  "function* f(){yield /x/}",
  "async function* f(){yield await /x/}",
])("keeps keyword operands as regular expressions: %s", source => {
  expect(() => parseEvalScript(source)).not.toThrow();
});

it.each([
  "var await=8;await/2;",
  "var yield=8;yield/=2;",
  "async function outer(){function inner(){return await/2/2}}",
  "function* outer(){function inner(){return yield/2/2}}",
  "async function outer(){return ()=>await/2/2}",
  "function* outer(){return ()=>yield/2/2}",
  "async function outer(){return {m(){return await/2/2}}}",
  "async function outer(){return {get m(){return await/2/2}}}",
  "async function outer(){return {['m'](){return await/2/2}}}",
  "var await=8;`${await/2}`;",
  "var yield=8;`${yield/2}`;",
  "var await=8;`${(()=>await/2)()}`;",
  "async function outer(){const f=()=>await/2\nawait /x/;}",
  "async function outer(){const f=true?()=>await/2:await /x/;}",
  "async function outer(){const f=()=>true?await/2:await/4;await /x/;}",
  "function* outer(){const f=()=>yield/2;yield /x/;}",
  "async function outer(){const f=()=>({m(){return await/2}});await /x/;}",
  "async function outer(){for(const x of [()=>await/2]) await /x/;}",
])("selects lexical goals from the actual grammar: %s", source => {
  expect(() => parseEvalScript(source)).not.toThrow();
});

it.each([
  "async function outer(){return await /['}]/;}",
  "function* outer(){yield /['}]/;}",
  "const f=async()=>await /['}]/;",
  "const o={async m(){return await /['}]/},*g(){yield /['}]/}};",
  "async function outer(){return `${await /}/}`;}",
])("keeps regexp operands opaque to lookahead: %s", source => {
  expect(() => parseEvalScript(source)).not.toThrow();
});

it.each([
  "var await=8;async(a=await/2);",
  "var await=8;async(a=await/2/2);",
  "async function outer(){const f=(a=function(){return await/2})=>a;}",
  "const f=(a=async()=>await /[)}']/)=>a;",
  "for(const x of [async()=>await /[)}']/]){}",
  "const o={[(async()=>await /[)}']/)()](){}};",
])("does not guess nested grammar while looking ahead: %s", source => {
  expect(() => parseEvalScript(source)).not.toThrow();
});

it.each([
  "async(a = await => {}) => {}",
  "async(a = (await) => {}) => {}",
  "async(a = (...await) => {}) => {}",
])("rejects inherited await bindings in nested arrow parameters: %s", source => {
  expect(() => parseEvalScript(source)).toThrow(SyntaxError);
});
