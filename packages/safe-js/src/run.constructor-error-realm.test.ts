import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

const outcomes = [
  {body: "return null;", name: "TypeError", caller: true},
  {body: "return 1;", name: "TypeError", caller: true},
  {body: "return true;", name: "TypeError", caller: true},
  {body: 'return "bad";', name: "TypeError", caller: true},
  {body: "return 1n;", name: "TypeError", caller: true},
  {body: 'return Symbol("bad");', name: "TypeError", caller: true},
  {body: "return;", name: "ReferenceError", caller: true},
  {body: "return (() => null)();", name: "TypeError", caller: true},
  {body: "return (() => undefined)();", name: "ReferenceError", caller: true},
  {body: 'throw new TypeError("body");', name: "TypeError", caller: false},
  {body: "missing;", name: "ReferenceError", caller: false}
];

it.each(outcomes.flatMap(outcome => ["new Ctor()", "new (Ctor.bind(null))()", "new (new Proxy(Ctor, {}))()", "Reflect.construct(Ctor, [])"].map(call => ({...outcome, call}))))(
  "preserves constructor error realm: $body via $call", async ({body, name, caller, call}) => {
    const owner = await run(`return {Ctor: class extends Object {constructor() {${body}}}, TypeError, ReferenceError};`);
    expect(owner.ok).toBe(true);
    const source = `const {Ctor} = foreign; await wait();
      try { ${call}; return "accepted"; }
      catch (error) { return [error.name, error instanceof ${name}, error instanceof foreign.${name}]; }`;
    let finish!: () => void;
    const original = run(source, {bindings: {foreign: owner.returnValue,
      wait: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve;}), "re-issue")}});
    let snapshot;
    try {snapshot = JSON.parse(await dump(original));} finally {finish();}
    expect(await original).toMatchObject({ok: true, returnValue: [name, caller, !caller]});
    for (let cycle = 0; cycle < 2; cycle++) {
      const resumed = run(source, {snapshot, bindings: {foreign: owner.returnValue,
        wait: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve;}), "re-issue")}});
      try {snapshot = JSON.parse(await dump(resumed));} finally {finish();}
      expect(await resumed).toMatchObject({ok: true, returnValue: [name, caller, !caller]});
    }
  }
);

it.each(["return null;", "return;", "return (() => null)();"])(
  "uses the active Reflect.construct realm for %s", async body => {
    const owner = await run("return {construct: Reflect.construct, TypeError, ReferenceError};");
    expect(await run(`class Local extends Object {constructor() {${body}}}
      try { foreign.construct(Local, []); }
      catch (error) { return [error instanceof foreign.TypeError || error instanceof foreign.ReferenceError,
        error instanceof TypeError || error instanceof ReferenceError]; }`, {bindings: {foreign: owner.returnValue}}))
      .toMatchObject({ok: true, returnValue: [true, false]});
  }
);

it.each(["return null;", "return;", "return (() => null)();"].flatMap(body => [
  {body, operation: "Reflect.construct", invoke: "foreign.method(Local, []);"},
  {body, operation: "Promise.prototype.then", invoke: "const p=Promise.resolve(1); p.constructor={[Symbol.species]:Local}; foreign.method.call(p);"}
]))(
  "restores the active foreign $operation realm for $body", async ({body, operation, invoke}) => {
    const owner = await run(`return {method: ${operation}, TypeError, ReferenceError};`);
    const source = `class Local extends Object {constructor() {mark(); ${body}}}
      try {${invoke}} catch(error) {
        return [error instanceof foreign.TypeError || error instanceof foreign.ReferenceError,
          error instanceof TypeError || error instanceof ReferenceError];
      }`;
    const entered = Promise.withResolvers<void>();
    const original = run(source, {bindings: {foreign: owner.returnValue,
      mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
    await entered.promise;
    let snapshot;
    try {await original.pause(); snapshot = JSON.parse(await dump(original));}
    finally {original.resume();}
    expect(await original).toMatchObject({ok: true, returnValue: [true, false]});
    for (let cycle = 0; cycle < 2; cycle++) {
      const resumed = run(source, {snapshot, bindings: {foreign: owner.returnValue,
        mark: declareHostOperation(() => {throw new Error("Repeated constructor prefix");}, "re-issue")}});
      try {await resumed.pause(); snapshot = JSON.parse(await dump(resumed));}
      finally {resumed.resume();}
      expect(await resumed).toMatchObject({ok: true, returnValue: [true, false]});
    }
  }
);

it.each(outcomes.filter(({body}) => ["return null;", "return;", "return (() => null)();", 'throw new TypeError("body");'].includes(body)))(
  "retains the caller realm when restoring inside a constructor: $body", async ({body, name, caller}) => {
    const entered = Promise.withResolvers<void>();
    const mark = declareHostOperation(() => entered.resolve(), "re-issue");
    const owner = await run(`return {Ctor: class extends Object {constructor() {mark(); ${body}}}, TypeError, ReferenceError};`, {bindings: {mark}});
    expect(owner.ok).toBe(true);
    const source = `try {new foreign.Ctor();} catch (error) {
      return [error.name, error instanceof ${name}, error instanceof foreign.${name}]; }`;
    const original = run(source, {bindings: {foreign: owner.returnValue, mark}});
    await Promise.race([entered.promise, original.then(() => {throw new Error("Finished before checkpoint");})]);
    let snapshot;
    try {await original.pause(); snapshot = JSON.parse(await dump(original));}
    finally {original.resume();}
    expect(await original).toMatchObject({ok: true, returnValue: [name, caller, !caller]});
    for (let cycle = 0; cycle < 2; cycle++) {
      expect(await run(source, {snapshot, bindings: {foreign: owner.returnValue,
        mark: declareHostOperation(() => {throw new Error("Repeated constructor prefix");}, "re-issue")}}))
        .toMatchObject({ok: true, returnValue: [name, caller, !caller]});
    }
  }
);
