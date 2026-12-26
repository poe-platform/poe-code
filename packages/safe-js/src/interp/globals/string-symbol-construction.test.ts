import {expect, it} from "vitest";
import {run} from "../../run.js";
import {dump} from "../../dump.js";

it.each([
  "new String(value)",
  "Reflect.construct(String,[value])",
  "new (class extends String {})(value)",
  "new (String.bind(null,value))()",
  "new (new Proxy(String,{}))(value)"
])("rejects symbol input when constructing %s", async expression => {
  expect(await run(`const value=Symbol('x');
    try {${expression}; return 'accepted'}
    catch(error){return error instanceof TypeError}`))
    .toMatchObject({ok: true, returnValue: true});
});

it("converts before reading the new target prototype", async () => {
  expect(await run(`const events=[];
    const target=new Proxy(function(){},{get(target,key){events.push(key);return Reflect.get(target,key)}});
    try {Reflect.construct(String,[Symbol('x')],target)} catch(error){events.push(error.name)}
    return events;`)).toMatchObject({ok: true, returnValue: ["TypeError"]});
});

it("keeps symbol descriptions available when String is called inside a constructor", async () => {
  expect(await run(`class Box {constructor(value){this.text=String(value)}}
    return [String(Symbol('x')),new Box(Symbol('y')).text];`))
    .toMatchObject({ok: true, returnValue: ["Symbol(x)","Symbol(y)"]});
});

it("keeps String call and construction semantics after a checkpoint", async () => {
  const source = `const saved=String; const value=Symbol('x'); await 0;
    let error; try {new saved(value)} catch(reason){error=reason.name}
    return [saved(value),error];`;
  const pending = run(source);
  const snapshot = JSON.parse(await dump(pending));
  expect(await pending).toMatchObject({ok: true, returnValue: ["Symbol(x)","TypeError"]});
  expect(await run(source,{snapshot})).toMatchObject({ok: true, returnValue: ["Symbol(x)","TypeError"]});
});
