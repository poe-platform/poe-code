import {expect, it} from "vitest";
import {dump, run} from "../index.js";
import {parseEvalScript, parseSourceModule} from "./parser.js";

it.each(["return","await","yield","let","of","async","as","class","if","in","instanceof","delete","this","true","new"])(
  "uses division after member name %s", async name => {
    const expression=`({${name}:8}).${name}/2/2`;
    expect(() => parseEvalScript(expression)).not.toThrow();
    expect(() => parseSourceModule(expression,"entry")).not.toThrow();
    expect(await run(`return ${expression}`)).toMatchObject({ok:true,returnValue:2});
    expect(await run(`return ({${name}:8})?.${name}/2/2`)).toMatchObject({ok:true,returnValue:2});
    expect(await run(`const object={${name}:8};object.${name}/=2;return object.${name}`)).toMatchObject({ok:true,returnValue:4});
  }
);

it.each(["async","as","let"])("uses division after the contextual identifier %s", async name => {
  expect(await run(`return Function('var ${name}=8;return ${name}/2/2')();`)).toMatchObject({ok:true,returnValue:2});
});

it("uses division after this and escaped property names", async () => {
  expect(await run(String.raw`return [Function('return this/2/2').call(8),({await:8}).aw\u0061it/2/2]`))
    .toMatchObject({ok:true,returnValue:[2,2]});
});

it("preserves the selected member value across an awaited divisor", async () => {
  const source="const value={return:8};return value.return/(await 2)/2";
  const original=run(source);
  const completed=original.catch(error=>error);
  const snapshot=JSON.parse(await dump(original));
  expect(await completed).toMatchObject({ok:true,returnValue:2});
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:2});
});

it.each([
  "async function f(){return await /x/}",
  "function* f(){yield /x/}",
  "async function* f(){yield await /x/}",
  "function f(){return /x/}",
  "for(const item of /x/){}",
])("preserves regular expression operand goals: %s", source => {
  expect(() => parseEvalScript(source)).not.toThrow();
});

it("keeps escaped contextual names as identifiers while scanning template substitutions", async () => {
  const expression='`${(() => { var aw\\u0061it = 8; return aw\\u0061it / 2 + "}/" })()}`';
  expect(() => parseEvalScript(expression)).not.toThrow();
  expect(await run(`return Function(${JSON.stringify("return "+expression)})();`))
    .toMatchObject({ok:true,returnValue:"4}/"});
});

it.each([
  "var a={return:1};a.return",
  "var a={await:1};a?.await",
  "var a={async:1};a.async",
  String.raw`var aw\u0061it=1;aw\u0061it`,
  String.raw`var async=1;var value=\u0061sync`,
])("keeps declaration boundaries after expression-ending names: %s", async prefix => {
  const source=prefix+'\nfunction f(){} /x/.test("x");return f.name';
  expect(await run(`return Function(${JSON.stringify(source)})();`)).toMatchObject({ok:true,returnValue:"f"});
});
