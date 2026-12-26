import {expect, it} from "vitest";
import {run, dump, declareHostOperation} from "../index.js";

it.each([
  ["array", '[target[key]] = source', '[Symbol.iterator](){return {next(){events.push("read");return {value:7,done:false}},return(){events.push("close");return {done:true}}}}', ["read", "key", "close"]],
  ["object", '({value:target[key]} = source)', 'get value(){events.push("read");return 7}', ["read", "key"]]
])("coerces the %s assignment key after reading the destructured value", async (_kind, assignment, members, expected) => {
  const source = `const events=[];const key={toString(){events.push("key");return "answer"}};
    const target={};const source={${members}};${assignment};return [events,target.answer];`;
  expect(await run(source)).toMatchObject({ok: true, returnValue: [expected, 7]});
});

it.each(["[target[key]=change()] = []", "({value:target[key]=change()} = {})"])("coerces the assignment key after its default: %s", async assignment => {
  const source = `let name="before";const key={toString(){return name}};const target={};
    function change(){name="after";return 7}${assignment};return [target.before,target.after];`;
  expect(await run(source)).toMatchObject({ok: true, returnValue: [undefined, 7]});
});

it.each(["[super.x]=[7]", "({value:super.x}={value:7})", "[...super.x]=[7]"])("preserves the receiver for %s", async assignment => {
  const source = `class Base{};class Child extends Base{write(){${assignment};return [this.x,Base.prototype.x,Object.hasOwn(this,"x")]}}
    return new Child().write();`;
  expect(await run(source)).toMatchObject({ok: true, returnValue: [assignment.includes("...") ? [7] : 7, undefined, true]});
});

it.each([
  ["array key", 'const target={};const key={name:"before",toString(){return this.name}};[target[key]=(await wait(),key.name="after",7)]=[];return [target.before,target.after];', [undefined,7]],
  ["object key", 'const target={};const key={name:"before",toString(){return this.name}};({value:target[key]=(await wait(),key.name="after",7)}={});return [target.before,target.after];', [undefined,7]],
  ["super array", 'class Base{set x(v){this.answer=v}};class Child extends Base{async write(){[super.x=await wait()]=[];return [this.answer,Base.prototype.answer]}}return await new Child().write();', [7,undefined]],
  ["super object", 'class Base{set x(v){this.answer=v}};class Child extends Base{async write(){({value:super.x=await wait()}={});return [this.answer,Base.prototype.answer]}}return await new Child().write();', [7,undefined]],
  ["super generator", 'class Base{set x(v){this.answer=v}};class Child extends Base{*write(){[super.x=(yield 1)]=[];return [this.answer,Base.prototype.answer]}}const g=new Child().write();g.next();await wait();return g.next(7).value;', [7,undefined]],
  ["super async generator", 'class Base{set x(v){this.answer=v}};class Child extends Base{async *write(){({value:super.x=(yield 1)}={});return [this.answer,Base.prototype.answer]}}const g=new Child().write();await g.next();await wait();return (await g.next(7)).value;', [7,undefined]],
  ["symbol key", 'const key=Symbol("key");const target={};[target[key]=await wait()]=[];return target[key];', 7],
  ["numeric key", 'const target={};[target[7]=await wait()]=[];return target[7];', 7]
])("preserves a prepared %s reference across repeated checkpoints", async (_name, source, expected) => {
  let snapshot;
  for (let cycle=0;cycle<3;cycle++) {
    let finish!: (value: number) => void;
    let entered!: () => void;
    const ready = new Promise<void>(resolve => {entered=resolve;});
    const running = run(source as string, {snapshot, bindings: {
      wait: declareHostOperation(() => new Promise<number>(resolve => {finish=resolve;entered();}), "re-issue")
    }});
    await Promise.race([ready, running]);
    try {snapshot=JSON.parse(await dump(running));}
    finally {finish(7);}
    expect(await running).toMatchObject({ok: true, returnValue: expected});
  }
});

it("closes an iterator after assignment-key coercion fails", async () => {
  const source = `const events=[];const reason={};const key={toString(){events.push("key");throw reason}};
    const iterable={[Symbol.iterator](){return {next(){events.push("next");return {value:7,done:false}},return(){events.push("close");return {done:true}}}}};
    const target={};let same;try{[target[key]]=iterable}catch(error){same=error===reason}return [events,same];`;
  expect(await run(source)).toMatchObject({ok: true, returnValue: [["next","key","close"], true]});
});
