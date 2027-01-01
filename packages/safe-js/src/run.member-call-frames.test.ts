import {expect, it} from "vitest";
import {declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "array own method", source: `const value=[function(x){return [this===value,x]}];return value[0]((mark(1),7))`, expected: [true,7], steps: 1},
  {name: "array own tag", source: `const value=[function(s,x){return [this===value,s[0],x]}];return value[0]\`a\${(mark(1),7)}\``, expected: [true,"a",7], steps: 1},
  {name: "method getter", source: `const o={value:7,get f(){delete this.f;mark(1);return function(){return this.value}}};return o.f()`, expected: 7, steps: 1},
  {name: "method key", source: `const key={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(){mark(2);return "f"}}};return {f(){return 7}}[key]()`, expected: 7, steps: 2},
  {name: "Proxy method", source: `const value=new Proxy({value:7,f(){return this.value}},{get get(){delete this.get;mark(1);return function(t,k,r){mark(2);return Reflect.get(t,k,r)}}});return value.f()`, expected: 7, steps: 2},
  {name: "tag getter", source: `const o={value:7,get f(){delete this.f;mark(1);return function(strings){return [this.value,strings.raw[0]]}}};return o.f\`a\``, expected: [7,"a"], steps: 1},
  {name: "private method getter", source: `class C{value=7;get #f(){mark(1);return function(){return this.value}}read(){return this.#f()}}return new C().read()`, expected: 7, steps: 1},
  {name: "super method getter", source: `const parent={get f(){delete this.f;mark(1);return function(){return this.value}}};const o={__proto__:parent,value:7,read(){return super.f()}};return o.read()`, expected: 7, steps: 1},
  {name: "optional receiver and call", source: `const o={value:7,get f(){delete this.f;mark(1);return function(){return this.value}}};return o?.f?.()`, expected: 7, steps: 1},
  {name: "optional absent method", source: `const o={get f(){delete this.f;mark(1)}};return o.f?.(missing())`, expected: undefined, steps: 1},
  {name: "computed tag and substitution", source: `const key={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(){mark(2);return "f"}}};const o={value:7,f(s,x){return [this.value,s.raw[0],x]}};return o[key]\`a\${(mark(3),9)}\``, expected: [7,"a",9], steps: 3},
  {name: "private tag", source: `class C{value=7;get #f(){mark(1);return function(s){return [this.value,s[0]]}}read(){return this.#f\`a\`}}return new C().read()`, expected: [7,"a"], steps: 1},
  {name: "super tag", source: `const parent={get f(){delete this.f;mark(1);return function(s){return [this.value,s[0]]}}};const o={__proto__:parent,value:7,read(){return super.f\`a\`}};return o.read()`, expected: [7,"a"], steps: 1},
  {name: "arguments after completed getter", source: `const o={value:7,get f(){delete this.f;mark(1);return function(x){return this.value+x}}};return o.f((mark(2),3))`, expected: 10, steps: 2},
  {name: "substitution after completed getter", source: `const o={value:7,get f(){delete this.f;mark(1);return function(s,x){return this.value+x}}};return o.f\`a\${(mark(2),3)}\``, expected: 10, steps: 2},
  {name: "nested method lookup", source: `const inner={get f(){delete this.f;mark(1);return ()=>{mark(2);return 7}}};const outer={get f(){return ()=>inner.f()}};return outer.f()`, expected: 7, steps: 2},
  {name: "thrown getter identity", source: `const error={message:"bad"};const o={get f(){delete this.f;mark(1);throw error}};try{o.f()}catch(e){return e===error}`, expected: true, steps: 1},
  {name: "primitive receiver", source: `Object.defineProperty(String.prototype,"f",{configurable:true,get(){delete String.prototype.f;mark(1);return function(){"use strict";return [typeof this,this]}}});return "abc".f()`, expected: ["string","abc"], steps: 1},
  {name: "array callback after computed key", source: `const key={[Symbol.toPrimitive](){mark(1);return "map"}};return [2][key](x=>x*3)`, expected: [6], steps: 1},
  {name: "string callback after computed key", source: `const key={[Symbol.toPrimitive](){mark(1);return "replace"}};return "a"[key]("a",()=>"b")`, expected: "b", steps: 1}
])("retains member call lookup: $name", async ({source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated method lookup");
      if (index === step) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(result => {
      throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`);
    })]);
    try {
      await execution.pause();
      try { snapshot = JSON.parse(await dump(execution)); }
      catch (error) { throw new Error(`Checkpoint ${step} failed`, {cause: error}); }
    } finally {
      execution.resume();
      expect(await execution).toMatchObject({ok: true, returnValue: expected});
    }
    expect(await run(source, {snapshot, bindings: {mark: (index: number) => {
      if (index <= step) throw new Error("Repeated method lookup");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});
