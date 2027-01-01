import {expect, it, vi} from "vitest";
import {Budget, createRealm, declareHostOperation, defineExtension, dump, run, type GuestReference, type HostObject, type RunSnapshot} from "./index.js";

it.each([false, true])("reconnects retained native constructors and saved prototype state (release=%s)", async release => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let factory!: GuestReference, object!: HostObject;
    const construct = vi.fn(() => object);
    const extension = defineExtension({manifest: {version: 1, name: "constructor", globals: ["Factory", "alias", "release"], capabilities: ["guest:retain"]}, setup(context) {
      object = context.createHostObject({properties: {value: {get: () => cycle + 10}}});
      factory = context.createHostConstructor("Factory", construct, {constants: {FLAG: 7}});
      return {globals: {Factory: factory, alias: factory, release: () => context.releaseGuestReference(factory)}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["guest:retain"], hostInputIdentity: {
      id: value => value === factory ? "factory" : value === object ? "object" : "unknown",
      resolve: id => id === "factory" ? factory : object
    }});
    try {
      expect(await realm.evaluate(cycle === 0
        ? `var saved = new Factory(); var prototype = Factory.prototype; prototype.marker = 42; Factory.self = Factory; var Bound = Factory.bind(null); var Proxied = new Proxy(Factory, {}); class Child extends Factory {} ${release ? "release();" : ""} return saved.value;`
        : "return saved.value;")).toMatchObject({ok: true, returnValue: cycle + 10});
      expect(construct).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      expect(await realm.evaluate("return [Factory === alias, Factory.self === Factory, Factory.prototype === prototype, prototype.constructor === Factory, prototype.marker, Factory.FLAG, prototype.FLAG, new Factory() === saved];"))
        .toMatchObject({ok: true, returnValue: [true, true, true, true, 42, 7, 7, true]});
      expect(await realm.evaluate("return [new Bound() === saved, new Proxied() === saved, new Child() === saved, Object.getPrototypeOf(Child) === Factory];"))
        .toMatchObject({ok: true, returnValue: [true, true, true, true]});
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it.each(["run", "module", "realm", "classic"])("resumes native constructor capabilities without repeating construction in %s", async mode => {
  let snapshot: RunSnapshot | undefined;
  const body = "var saved = new Factory(); var check = Factory[Symbol.hasInstance]; await wait();";
  const source = mode === "classic" ? `async function start() {${body} globalThis.answer = saved instanceof Factory && check.call(Factory, saved) ? saved.value : -1;} start().then(done);`
    : `${body} ${mode === "module" ? "export const answer =" : "return"} saved instanceof Factory && check.call(Factory, saved) ? saved.value : -1;`;
  for (let cycle = 0; cycle < 3; cycle++) {
    let factory!: GuestReference, object!: HostObject;
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
    const construct = vi.fn(() => {if (cycle > 0) throw new Error("Repeated constructor"); return object;});
    const extension = defineExtension({manifest: {version: 1, name: "suspended", globals: ["Factory"], capabilities: ["guest:retain"]}, setup(context) {
      object = context.createHostObject({properties: {value: {get: () => cycle + 10}}});
      factory = context.createHostConstructor("Factory", construct, {hasInstance: value => value === object});
      return {globals: {Factory: factory}};
    }});
    const options = {snapshot, extensions: [extension], grants: ["guest:retain"], hostInputIdentity: {
      id: (value: object | symbol) => value === factory ? "factory" : value === object ? "object" : "unknown",
      resolve: (id: string) => id === "factory" ? factory : object
    }, bindings: {wait: declareHostOperation(() => {entered.resolve(); return finish.promise;}, "re-issue"), done: () => done.resolve()}};
    const realm = ["realm", "classic"].includes(mode)
      ? createRealm({...options, ...(snapshot === undefined ? {classicScripts: mode === "classic"} : {})}) : undefined;
    const task = realm === undefined ? run(source, {...options, ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})})
      : realm.evaluate(cycle === 0 ? source : mode === "classic" ? "" : "return saved.value;");
    const control = realm ?? task as ReturnType<typeof run>;
    try {
      await Promise.race([entered.promise, task.then(result => {if (mode !== "classic" || !result.ok) throw new Error(JSON.stringify(result)); return entered.promise;})]);
      await control.pause(); snapshot = JSON.parse(await dump(control));
      expect(construct).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {
      control.resume(); finish.resolve();
      try {
        const result = await task; expect(result).toMatchObject({ok: true});
        if (mode === "classic") {await done.promise; expect(await realm!.evaluate("answer;")).toMatchObject({returnValue: cycle + 10});}
        else expect(mode === "module" ? result.returnValue.answer : result.returnValue).toBe(cycle + 10);
      } finally {await realm?.close();}
    }
  }
});

it("reconnects saved native instance checks and their constructor identity", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let factory!: GuestReference, object!: HostObject;
    const check = vi.fn(value => value === object);
    const extension = defineExtension({manifest: {version: 1, name: "brand", globals: ["Factory"], capabilities: ["guest:retain"]}, setup(context) {
      object = context.createHostObject({});
      factory = context.createHostConstructor("Factory", () => object, {hasInstance: check});
      return {globals: {Factory: factory}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["guest:retain"], hostInputIdentity: {
      id: value => value === factory ? "factory" : value === object ? "object" : "unknown",
      resolve: id => id === "factory" ? factory : object
    }});
    try {
      expect(await realm.evaluate(cycle === 0
        ? "var saved = new Factory(); var check = Factory[Symbol.hasInstance]; check.marker = saved; return saved instanceof Factory;"
        : "return saved instanceof Factory;")).toMatchObject({ok: true, returnValue: true});
      expect(check).toHaveBeenCalledOnce();
      expect(await realm.evaluate("return [check === Factory[Symbol.hasInstance], check.marker === saved, check.call(Factory, saved), check.call(Factory, {}), Factory.prototype[Symbol.toStringTag]];"))
        .toMatchObject({ok: true, returnValue: [true, true, true, false, "Factory"]});
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it("rejects incompatible constructor replacements and malformed native check identities", async () => {
  const make = (snapshot?: RunSnapshot, mode = "valid") => {
    let factory!: GuestReference;
    const extension = defineExtension({manifest: {version: 1, name: "invalid", globals: ["Factory"], capabilities: ["guest:retain", "array-buffer:share"]}, setup(context) {
      factory = mode === "buffer" ? context.createArrayBufferReference(new ArrayBuffer(8))
        : context.createHostConstructor("Factory", () => context.createHostObject({}), {
          ...(mode === "no-check" ? {} : {hasInstance: () => true}), constants: {FLAG: mode === "constants" ? 8 : 7}
        });
      return {globals: {Factory: factory}};
    }});
    return createRealm({snapshot, extensions: [extension], grants: ["guest:retain", "array-buffer:share"],
      hostInputIdentity: mode === "missing" ? undefined : {id: () => mode === "id" ? "changed" : "factory", resolve: () => mode === "foreign" ? {} : factory}});
  };
  const first = make();
  try {
    expect(await first.evaluate("var saved = Factory; return 1;")).toMatchObject({ok: true});
    const snapshot = JSON.parse(await dump(first));
    for (const mode of ["missing", "buffer", "no-check", "constants", "id", "foreign"]) {
      const realm = make(snapshot, mode);
      try {await expect(realm.evaluate("return saved === Factory;")).rejects.toThrow();}
      finally {await realm.close();}
    }
    for (const mutate of [
      (heap: any) => {Object.values<any>(heap).find(node => node.kind === "host-constructor").identity = "";},
      (heap: any) => {delete Object.values<any>(heap).find(node => node.kind === "host-constructor").check;},
      (heap: any) => {Object.values<any>(heap).find(node => node.kind === "host-constructor-check").constructor = {kind: "ref", id: 999999};}
    ]) {
      const invalid = structuredClone(snapshot); mutate(invalid.heap);
      const realm = make(invalid);
      try {await expect(realm.evaluate("return 1;")).rejects.toThrow();}
      finally {await realm.close();}
    }
  } finally {await first.close();}
});

it("preserves completed construction through budget recovery", async () => {
  let factory!: GuestReference, object!: HostObject, native = 7;
  const construct = vi.fn(() => object);
  const extension = defineExtension({manifest: {version: 1, name: "budget", globals: ["Factory"], capabilities: ["guest:retain"]}, setup(context) {
    object = context.createHostObject({properties: {value: {get: () => native}}});
    factory = context.createHostConstructor("Factory", construct, {hasInstance: value => value === object});
    return {globals: {Factory: factory}};
  }});
  const options = {extensions: [extension], grants: ["guest:retain"], hostInputIdentity: {
    id: (value: object | symbol) => value === factory ? "factory" : value === object ? "object" : "unknown",
    resolve: (id: string) => id === "factory" ? factory : object
  }};
  const source = "var saved = new Factory(); for (let i = 0; i < 1000; i++) {} return saved instanceof Factory ? saved.value : -1;";
  const task = run(source, {...options, budget: new Budget({maxSteps: 1000})});
  await expect(task).rejects.toMatchObject({budget: "steps"});
  expect(construct).toHaveBeenCalledOnce();
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  construct.mockClear(); native = 9;
  expect(await run(source, {...options, snapshot})).toMatchObject({ok: true, returnValue: 9});
  expect(construct).not.toHaveBeenCalled();
});

it("rejects duplicate native constructor IDs before capturing a checkpoint", async () => {
  let factory!: GuestReference;
  const extension = defineExtension({manifest: {version: 1, name: "duplicate", capabilities: ["guest:retain"]}, setup(context) {
    factory = context.createHostConstructor("Factory", () => context.createHostObject({}));
    context.createHostConstructor("Other", () => context.createHostObject({}));
    return {};
  }});
  const realm = createRealm({extensions: [extension], grants: ["guest:retain"], hostInputIdentity: {id: () => "same", resolve: () => factory}});
  try {
    expect(await realm.evaluate("return 1;")).toMatchObject({ok: true});
    await expect(dump(realm)).rejects.toThrow(/Duplicate.*identity/);
  } finally {await realm.close();}
});

it("preserves native constructor inheritance and host-only roots", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const references = new Map<object, string>();
    const handles = new Map<string, GuestReference>();
    const extension = defineExtension({manifest: {version: 1, name: "parent", globals: ["read"], capabilities: ["guest:retain"]}, setup(context) {
      const parent = context.createHostConstructor("Parent", () => context.createHostObject({}), {constants: {BASE: 7}});
      const child = context.createHostConstructor("Child", () => context.createHostObject({}), {parent, constants: {OWN: 9}});
      references.set(parent, "parent"); references.set(child, "child"); handles.set("parent", parent); handles.set("child", child);
      return {globals: {read: () => child}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["guest:retain"], hostInputIdentity: {
      id: value => references.get(value as object)!, resolve: id => handles.get(id)!
    }});
    try {
      if (cycle === 0) expect(await realm.evaluate("return 1;")).toMatchObject({ok: true});
      else expect(await realm.evaluate("var Child = read(); return [Child.BASE, Child.OWN, Object.getPrototypeOf(Child.prototype) === Object.getPrototypeOf(Child).prototype, Child.prototype.constructor === Child];"))
        .toMatchObject({ok: true, returnValue: [7, 9, true, true]});
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});
