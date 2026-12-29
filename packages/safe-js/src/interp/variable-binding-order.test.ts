import {expect, it} from "vitest";
import {run} from "../run.js";
import {parseModule} from "../parse/parser.js";
import {createExecutionRoot} from "../parse/execution-root.js";
import {interpret} from "./interpreter.js";

// VariableDeclaration evaluation resolves the reference before the initializer.
// This follows ECMA-262 even on hosts that resolve these with-bindings too late.
it.each([
  {name: "deleted property", body: "var o={x:1};with(o){var x=delete o.x}return [o.x,x]", expected: [true, undefined]},
  {name: "added property", body: "var o={};with(o){var x=(o.x=9,10)}return [o.x,x]", expected: [9, 10]},
  {name: "changed unscopables", body: "var blocked={x:false};var o={x:1,[Symbol.unscopables]:blocked};with(o){var x=(blocked.x=true,4)}return [o.x,x]", expected: [4, undefined]},
  {name: "successive declarators", body: "var o={x:1,y:2};with(o){var x=delete o.x,y=delete o.y}return [o.x,o.y,x,y]", expected: [true,true,undefined,undefined]}
])("retains the var reference across an initializer: $name", async ({body, expected}) => {
  expect(await run(`return Function(${JSON.stringify(body)})();`)).toMatchObject({ok:true,returnValue:expected});
});

it("resolves and writes an object var binding in specification order", async () => {
  const body = `const trace=[];const o=new Proxy({x:1},{
    has(t,k){if(k==='x')trace.push('has');return Reflect.has(t,k)},
    get(t,k,r){if(k===Symbol.unscopables)trace.push('unscopables');return Reflect.get(t,k,r)},
    set(t,k,v){if(k==='x')trace.push('set');t[k]=v;return true}
  });with(o){var x=(trace.push('initializer'),4)}return trace;`;
  expect(await run(`return Function(${JSON.stringify(body)})();`)).toMatchObject({ok:true,
    returnValue:["has","unscopables","initializer","has","set"]});
});

it("consumes legacy var bindings once without evaluating their initializers", async () => {
  const program = createExecutionRoot(parseModule("let n = 0; var x = (n = 1, 42); var x = x + 1; return [n, x];"));
  expect(await interpret(program, {snapshot: {bindings: {x: 99}}}))
    .toMatchObject({ok: true, returnValue: [0, 100]});
});
