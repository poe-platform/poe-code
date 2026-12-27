import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name: "done getter", source: "const source={[Symbol.iterator](){return this},next(){return {get done(){mark();return false},value:7}}};const [value]=source;return value"},
  {name: "value getter", source: "const source={[Symbol.iterator](){return this},next(){return {done:false,get value(){mark();return 7}}}};const [value]=source;return value"},
  {name: "completed protocol prefix", source: "let rhs=0,method=0,factory=0,nextGet=0,next=0,done=0,valueRead=0;const source={get [Symbol.iterator](){method++;return function(){factory++;return {get next(){nextGet++;return function(){next++;return {get done(){done++;return false},get value(){valueRead++;delete this.value;mark();return 7}}}}}}}};const [value]=(rhs++,source);return [value,rhs,method,factory,nextGet,next,done,valueRead]", expected: [7,1,1,1,1,1,1,1]}
])("resumes the iterator protocol inside $name", async ({source, expected = 7}) => {
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await Promise.race([entered.promise, original.then(() => {throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: expected});
  }
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {
      mark: declareHostOperation(() => {throw new Error("Repeated completed protocol work");}, "re-issue")
    }})).toMatchObject({ok: true, returnValue: expected});
  }
});
