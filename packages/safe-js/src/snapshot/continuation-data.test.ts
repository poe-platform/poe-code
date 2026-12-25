import {assert, expect, it} from "vitest";
import {run} from "../run.js";
import {measureSandboxData} from "../interp/values.js";
import {serialize, type RuntimeSnapshotValue} from "./serialize.js";
import {restore} from "./restore.js";

it.each([
  ["class key", 'return class {["x".repeat(n)](){} [yield 0](){}}'],
  ["binary operand", 'return "x".repeat(n) + (yield 0)'],
  ["array element", 'return ["x".repeat(n),yield 0]'],
  ["object key", 'return {["x".repeat(n)]:yield 0}'],
  ["template prefix", 'return `${"x".repeat(n)}${yield 0}`'],
  ["call argument", 'return (()=>{})("x".repeat(n),yield 0)'],
  ["member receiver", 'return ({value:"x".repeat(n)})[yield 0]'],
  ["destructuring iterator", 'const [first=yield 0,second]=[undefined,"x".repeat(n)]'],
  ["delegated iterator", 'yield* [undefined,"x".repeat(n)]'],
  ["pending finally completion", 'try {throw "x".repeat(n)} finally {yield 0}']
])("accounts for suspended %s after restore", async (_name, body) => {
  const source=`function* values(){${body}} const iterator=values();iterator.next();return iterator;`;
  const measured=[];
  for(const n of [10,10000]) {
    const result=await run(source,{bindings:{n}});
    assert(result.ok);
    const snapshot=serialize({source,currentAstNodeId:1,
      scopeChain:[{id:"module",bindings:{iterator:result.returnValue as RuntimeSnapshotValue}}],
      callStack:[],pendingPromises:[],moduleBindings:{}});
    const restored=restore(JSON.parse(JSON.stringify(snapshot)),{source});
    const binding=restored.currentScope.lookup("iterator");
    assert(binding.found);
    measured.push(measureSandboxData([binding.value]));
  }
  expect(measured[1]! - measured[0]!).toBeGreaterThanOrEqual(9990);
});
