import {expect, it} from "vitest";
import {run, dump} from "./index.js";

it.each([false,true].flatMap(extensions=>["map","set","regexp"].flatMap(kind=>[false,true].map(symbols=>({extensions,kind,symbols})))))(
  "preserves distinct Promise properties on $kind inputs (extensions=$extensions,symbols=$symbols)",async({extensions,kind,symbols})=>{
    const input=kind==="map"?new Map():kind==="set"?new Set():/a/;
    const a=Promise.resolve(1),b=Promise.resolve(2);
    Object.assign(input,{[symbols?Symbol("a"):"properties"]:a,[symbols?Symbol("b"):"0"]:b,alias:a});
    const source=`export default async x=>{const [a,b]=${symbols?'Object.getOwnPropertySymbols(x)':'["properties","0"]'};
      return [x[a]===x[b],await x[a],await x[b],x.alias===x[a]]}`;
    const options={...(extensions?{extensions:[]}:{}),entryPointArgs:[input]};
    const original=run(source,options);
    expect(await original).toMatchObject({ok:true,returnValue:[false,1,2,true]});
    expect(await run(source,{...options,snapshot:JSON.parse(await dump(original))}))
      .toMatchObject({ok:true,returnValue:[false,1,2,true]});
  }
);
