import {expect, it, vi} from "vitest";
import {run, dump, declareHostOperation, admitNativePromiseProperties} from "./index.js";

it.each(["direct", "object", "array", "map", "set", "symbol", "promise-property", "properties-key", "map-property", "set-property", "regexp-property"].flatMap(kind => [false, true].map(extensions => ({kind, extensions}))))(
  "reconnects an entry Promise first imported by a module after restore ($kind, extensions=$extensions)", async ({kind, extensions}) => {
    const input = Object.assign(new Promise(() => {}), {tag: "host"});
    const key = Symbol("input");
    const outer = Promise.resolve(0);
    Object.defineProperty(outer, kind === "properties-key" ? "properties" : key, {value: input});
    if (kind !== "properties-key") admitNativePromiseProperties(outer, [key]);
    const [argument, expression] = kind === "direct" ? [input, "arg"]
      : kind === "object" ? [{p: input}, "arg.p"]
      : kind === "array" ? [[input], "arg[0]"]
      : kind === "map" ? [new Map([["p",input]]), 'arg.get("p")']
      : kind === "set" ? [new Set([input]), "[...arg][0]"]
      : kind === "symbol" ? [{[key]: input}, "arg[Object.getOwnPropertySymbols(arg)[0]]"]
      : kind === "properties-key" ? [outer, "arg.properties"]
      : kind === "map-property" ? [Object.assign(new Map(), {properties: input}), "arg.properties"]
      : kind === "set-property" ? [Object.assign(new Set(), {"0": input}), 'arg["0"]']
      : kind === "regexp-property" ? [Object.assign(/a/, {properties: input}), "arg.properties"]
      : [outer, "arg[Object.getOwnPropertySymbols(arg)[0]]"];
    let entered!: () => void;
    const ready = new Promise<void>(resolve => {entered = resolve;});
    const boundary = declareHostOperation(() => {entered();}, "re-issue");
    const source = `export default async arg=>{
      const p=${expression};p.tag="guest";boundary();const value=await p;
      const {other}=await import("inputs");return [p===other,value,other.tag];
    };`;
    const options = {...(extensions ? {extensions: []} : {}), bindings: {boundary}, modules: {inputs: {other: input}}, entryPointArgs: [argument]};
    const controller = new AbortController();
    const original = run(source, {...options, signal: controller.signal});
    void original.catch(() => {entered();});
    let snapshot;
    try {await ready; await new Promise<void>(resolve => setImmediate(resolve)); await original.pause(); snapshot=JSON.parse(await dump(original));}
    finally {controller.abort(); await original.catch(()=>undefined);}
    const provider = vi.fn(request=>({callId:request.callId,sourceHash:request.sourceHash,moduleId:request.moduleId,
      operation:request.operation,argumentDigest:request.argumentDigest,outcome:{status:"fulfilled" as const,value:7}}));
    const resumed = run(source, {...options,snapshot,hostCallResumeProvider:provider});
    expect(await resumed).toMatchObject({ok:true,returnValue:[true,7,"guest"]});
    expect(provider).toHaveBeenCalledOnce();
    expect(await run(source, {...options,snapshot:JSON.parse(await dump(resumed)),hostCallResumeProvider:provider}))
      .toMatchObject({ok:true,returnValue:[true,7,"guest"]});
    expect(provider).toHaveBeenCalledOnce();
  }
);
