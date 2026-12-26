import {expect, it} from "vitest";
import {run} from "../run.js";
import {dump} from "../dump.js";
import {declareHostOperation} from "./host-bridge.js";

const boundaries = [
  "Object.defineProperty(Promise,'resolve',{get(){throw error}});const iterable=[];",
  "const iterable={get [Symbol.iterator](){throw error}};",
  "const iterable={[Symbol.iterator](){return {next(){throw error}}}};",
  "const iterable={[Symbol.iterator](){return {next(){return {get value(){throw error}}}}}};",
  "Promise.resolve=()=>({get then(){throw error}});const iterable=[1];"
];

it.each(["all", "allSettled", "any", "race"].flatMap(method =>
  ["({name:'sentinel'})", "new TypeError('sentinel')", "Symbol('sentinel')", "undefined"].flatMap(error =>
    boundaries.map(boundary => ({method, error, boundary})))))
("preserves $error thrown by $boundary in Promise.$method", async ({method, error, boundary}) => {
  const result = await run(`const error=${error};${boundary}
    return await Promise.${method}(iterable).then(()=>false,reason=>Object.is(reason,error));`);
  expect(result).toMatchObject({ok: true, returnValue: true});
});

it.each(["all", "allSettled", "any", "race"])("retains Promise.%s rejection identity through repeated checkpoints", async method => {
  const source = `const error=new TypeError('sentinel');let reads=0;
    const iterable={get [Symbol.iterator](){reads++;throw error}};
    const reason=await Promise.${method}(iterable).catch(reason=>reason);
    await wait();return [reason===error,reason instanceof TypeError,reads];`;
  let snapshot: ReturnType<typeof JSON.parse> | undefined;
  for (let cycle=0;cycle<3;cycle++) {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => {finish=resolve;});
    const execution = run(source, {snapshot, bindings: {wait: declareHostOperation(() => pending, "re-issue")}});
    try {snapshot=JSON.parse(await dump(execution));}
    finally {finish(); await execution;}
    await expect(execution).resolves.toMatchObject({ok:true,returnValue:[true,true,1]});
  }
});
