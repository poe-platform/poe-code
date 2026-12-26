import { describe, expect, it } from "vitest";
import { run } from "../../run.js";
import { Budget } from "../budget.js";

// Current ECMA-262 String.prototype.match, matchAll, and search:
// RegExpCreate is followed by Invoke on the newly created object's symbol hook.
describe.each(["match", "matchAll", "search"] as const)("String %s fallback hooks", method => {
  it.each(["undefined", "null", "'a'"])("invokes the current prototype hook for %s", async pattern => {
    const result = await run(`
      RegExp.prototype[Symbol.${method}] = function(input) {
        return [this instanceof RegExp, this.source, this.flags, input, arguments.length];
      };
      return 'aba'.${method}(${pattern});
    `);
    expect(result).toMatchObject({ ok: true, returnValue: [true,
      pattern === "undefined" ? "(?:)" : pattern === "null" ? "null" : "a",
      method === "matchAll" ? "g" : "", "aba", 1] });
  });

  it.each(["undefined", "7"])("rejects a noncallable created-object hook %s", async hook => {
    expect(await run(`RegExp.prototype[Symbol.${method}]=${hook};
      try { return 'aba'.${method}(); } catch(e) { return e.name; }`))
      .toMatchObject({ ok: true, returnValue: "TypeError" });
  });

  it("allows short regex work inside the created-object callback with an explicit budget", async () => {
    expect(await run(`RegExp.prototype[Symbol.${method}]=function(){
      return /^(a+)+Z$/.test('a!');
    };return 'a'.${method}();`, { budget: new Budget({ maxSteps: 2000 }) }))
      .toMatchObject({ ok: true, returnValue: false });
  });

  it("keeps budget failure inside the created-object callback fatal", async () => {
    await expect(run(`RegExp.prototype[Symbol.${method}]=function(){
      return /^(a+)+Z$/.test('aaaaaaaaaaaaaaaaaaaaaaaa!');
    };try { return 'a'.${method}(); } catch(e) { return 'caught'; }`, {
      budget: new Budget({ maxSteps: 2_000 })
    }))
      .rejects.toMatchObject({ code: "budgetExceeded", budget: "steps", limit: 2_000 });
  });

  it("creates a new pattern after a deleted hook on a RegExp argument", async () => {
    expect(await run(`delete RegExp.prototype[Symbol.${method}];
      try { return 'aba'.${method}(/a/g); } catch(e) { return e.name; }`))
      .toMatchObject({ ok: true, returnValue: "TypeError" });
  });

  it("keeps the default hook as a passing control", async () => {
    const expression = method === "search" ? "'aba'.search('a')"
      : method === "match" ? "'aba'.match('a').index" : "Array.from('aba'.matchAll('a'), m => m.index)";
    expect(await run(`return ${expression}`)).toMatchObject({ ok: true, returnValue: method === "matchAll" ? [0, 2] : 0 });
  });
});

// https://tc39.es/ecma262/#sec-string.prototype.match and the corresponding
// matchAll/search/replace/replaceAll/split algorithms consult hooks only on objects.
const patternMethods = ["match", "matchAll", "search", "replace", "replaceAll", "split"] as const;

it.each(patternMethods.flatMap(method => [
  {type: "String", pattern: "'1'", text: "1"},
  {type: "Number", pattern: "1", text: "1"},
  {type: "Boolean", pattern: "true", text: "true"},
  {type: "BigInt", pattern: "1n", text: "1"}
].map(pattern => ({method, ...pattern}))))("ignores $type primitive hooks in $method", async ({method, type, pattern, text}) => {
  const symbol = method === "replaceAll" ? "replace" : method;
  const result = await run(`
    Object.defineProperty(${type}.prototype,Symbol.${symbol},{get(){throw 'primitive hook read'}});
    const result='a${text}b${text}'.${method}(${pattern}${method === 'replace' || method === 'replaceAll' ? ",'_'" : ''});
    return ${method === "match" ? "[result[0],result.index]" : method === "matchAll" ? "Array.from(result,match=>match.index)" : "result"};
  `);
  const expected = method === "match" ? [text, 1] : method === "matchAll" ? [1, text.length + 2]
    : method === "search" ? 1 : method === "replace" ? `a_b${text}` : method === "replaceAll" ? "a_b_" : ["a", "b", ""];
  expect(result).toMatchObject({ok: true, returnValue: expected});
});

it.each(patternMethods)("coerces a primitive Symbol after the receiver in %s", async method => {
  const symbol = method === "replaceAll" ? "replace" : method;
  expect(await run(`
    const events=[];
    Object.defineProperty(Symbol.prototype,Symbol.${symbol},{get(){events.push('hook');throw 'hook'}});
    const receiver={toString(){events.push('receiver');return 'a'}};
    try {String.prototype.${method}.call(receiver,Symbol('a'),'_')}catch(error){return [error.name,events]}
  `)).toMatchObject({ok: true, returnValue: ["TypeError", ["receiver"]]});
});

it.each(patternMethods.flatMap(method => ["Object(1)", "function pattern(){}"].map(pattern => ({method,pattern}))))(
  "keeps object hooks in $method for $pattern",async ({method,pattern})=>{
    const symbol=method==="replaceAll"?"replace":method;
    expect(await run(`
      const pattern=${pattern};
      const receiver={toString(){throw 'unexpected receiver coercion'}};
      pattern[Symbol.${symbol}]=function(input){return [this===pattern,input===receiver,arguments.length]};
      return String.prototype.${method}.call(receiver,pattern,'_');
    `)).toMatchObject({ok:true,returnValue:[true,true,["replace","replaceAll","split"].includes(method)?2:1]});
  });

it.each(["matchAll","replaceAll"])("skips primitive IsRegExp hooks in %s",async method=>{
  expect(await run(`
    Object.defineProperty(Number.prototype,Symbol.match,{get(){throw 'primitive IsRegExp hook read'}});
    const result='a1b1'.${method}(1,'_');
    return ${method==="matchAll"?"Array.from(result,match=>match.index)":"result"};
  `)).toMatchObject({ok:true,returnValue:method==="matchAll"?[1,3]:"a_b_"});
});
