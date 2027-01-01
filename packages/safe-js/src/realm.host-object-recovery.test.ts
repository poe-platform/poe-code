import {expect, it, vi} from "vitest";
import {Budget, createRealm, declareHostOperation, defineExtension, dump, run, type HostObject, type HostInputIdentity, type RunSnapshot} from "./index.js";

function fixture(snapshot?: RunSnapshot) {
  const objects = new Map<string, HostObject>();
  const reads = vi.fn(() => 7);
  const identity: HostInputIdentity = {
    id(value) {
      for (const [id, object] of objects) if (object === value) return id;
      throw new Error("Unknown native object");
    },
    resolve(id) {
      const object = objects.get(id);
      if (object === undefined) throw new Error("Unknown native identity");
      return object;
    }
  };
  const extension = defineExtension({manifest: {version: 1, name: "live", globals: ["port"]}, setup(context) {
    const port = context.createHostObject({expandos: {}, properties: {value: {get: reads}, self: {get: () => port}}});
    objects.set("port", port);
    return {globals: {port}};
  }});
  return {realm: createRealm({snapshot, extensions: [extension], hostInputIdentity: identity}), reads};
}

it("reconnects live host objects without rereading completed properties", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const {realm, reads} = fixture(snapshot);
    try {
      expect(await realm.evaluate(cycle === 0
        ? "var saved = port; var answer = port.value; port.payload = {owner: port}; return answer;"
        : "return saved === port && port.self === saved && port.payload.owner === port ? answer : -1;"))
        .toMatchObject({ok: true, returnValue: 7});
      expect(reads).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      snapshot = JSON.parse(await dump(realm));
      expect(reads).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {await realm.close();}
  }
});

it("preserves detached method aliases and method properties", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let port!: HostObject;
    const called = vi.fn(() => 9);
    const extension = defineExtension({manifest: {version: 1, name: "methods", globals: ["port"]}, setup(context) {
      port = context.createHostObject({methods: {read: () => called()}});
      return {globals: {port}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], hostInputIdentity: {
      id: value => {expect(value).toBe(port); return "port";}, resolve: () => port
    }});
    try {
      expect(await realm.evaluate(cycle === 0
        ? "var read = port.read; read.saved = {owner: port}; return read();"
        : "return read === port.read && read.saved.owner === port ? read() : -1;"))
        .toMatchObject({ok: true, returnValue: 9});
      expect(called).toHaveBeenCalledOnce();
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it("retains an unreachable host object's guest payload until the host exposes it again", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let objects!: HostObject[];
    const extension = defineExtension({manifest: {version: 1, name: "hidden", globals: ["port"]}, setup(context) {
      const hidden = context.createHostObject({expandos: {}});
      const port = context.createHostObject({properties: {hidden: {get: () => hidden}}});
      objects = [port, hidden]; return {globals: {port}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], hostInputIdentity: {
      id: value => String(objects.indexOf(value as HostObject)), resolve: id => objects[Number(id)]!
    }});
    try {
      expect(await realm.evaluate(cycle === 0 ? "port.hidden.saved = {value: 8}; return 8;" : "return port.hidden.saved.value;"))
        .toMatchObject({ok: true, returnValue: 8});
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it.each(["missing", "wrong", "foreign"])("rejects %s host object recovery", async mode => {
  const original = fixture();
  let foreign!: HostObject;
  const foreignRealm = createRealm({extensions: [defineExtension({manifest: {version: 1, name: "foreign"}, setup(context) {
    foreign = context.createHostObject({}); return {globals: {}};
  }})]});
  try {
    await original.realm.evaluate("var saved = port; return 1;");
    const snapshot = JSON.parse(await dump(original.realm));
    await foreignRealm.evaluate("return 1;");
    const restored = createRealm({snapshot, hostInputIdentity: mode === "missing" ? undefined : {
      id: () => mode === "wrong" ? "other" : "port", resolve: () => foreign
    }});
    try {await expect(restored.evaluate("return saved;")).rejects.toThrow(/hostInputIdentity|identity|Foreign realm/);}
    finally {await restored.close();}
  } finally {await original.realm.close(); await foreignRealm.close();}
});

it("rejects duplicate native identities during capture", async () => {
  const extension = defineExtension({manifest: {version: 1, name: "duplicates", globals: ["left", "right"]}, setup(context) {
    return {globals: {left: context.createHostObject({}), right: context.createHostObject({})}};
  }});
  const realm = createRealm({extensions: [extension], hostInputIdentity: {id: () => "same", resolve: () => ({})}});
  try {
    expect(await realm.evaluate("return left !== right;")).toMatchObject({ok: true, returnValue: true});
    await expect(dump(realm)).rejects.toThrow(/identity|IDs/);
  } finally {await realm.close();}
});

it("preserves guest prototypes and symbol expandos", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let port!: HostObject;
    const extension = defineExtension({manifest: {version: 1, name: "prototype", globals: ["port", "install"], capabilities: ["guest:retain"]}, setup(context) {
      port = context.createHostObject({expandos: {}});
      const install = context.retainGuestArguments(reference => {
        context.setHostObjectPrototype(port, reference);
        context.releaseGuestReference(reference);
      }, 0);
      return {globals: {port, install}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["guest:retain"], hostInputIdentity: {
      id: () => "port", resolve: () => port
    }});
    try {
      expect(await realm.evaluate(cycle === 0
        ? 'var proto = {inherited: 11}; install(proto); var key = Symbol("saved"); port[key] = {owner: port}; return 11;'
        : 'return Object.getPrototypeOf(port) === proto && port[key].owner === port ? port.inherited : -1;'))
        .toMatchObject({ok: true, returnValue: 11});
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it("preserves shared host methods across objects and names", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let objects!: HostObject[];
    const operation = () => 3;
    const extension = defineExtension({manifest: {version: 1, name: "shared", globals: ["left", "right"]}, setup(context) {
      const left = context.createHostObject({methods: {read: operation, alias: operation}});
      const right = context.createHostObject({methods: {other: operation}});
      objects = [left, right]; return {globals: {left, right}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], hostInputIdentity: {
      id: value => String(objects.indexOf(value as HostObject)), resolve: id => objects[Number(id)]!
    }});
    try {
      expect(await realm.evaluate("return left.read === left.alias && left.read === right.other;"))
        .toMatchObject({ok: true, returnValue: true});
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it.each(["run", "module", "realm", "classic"])("resumes a pending declared host method in %s without repeating getters", async mode => {
  let snapshot: RunSnapshot | undefined;
  const source = mode === "classic" ? "var answer; port.wait(port.value).then(value => {answer = value; done();});"
    : `var answer = await port.wait(port.value); ${mode === "module" ? "export const observed = answer;" : "return answer;"}`;
  for (let cycle = 0; cycle < 3; cycle++) {
    let port!: HostObject;
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<number>(), done = Promise.withResolvers<void>();
    const read = vi.fn(() => 5);
    const extension = defineExtension({manifest: {version: 1, name: "pending", globals: ["port"]}, setup(context) {
      port = context.createHostObject({properties: {value: {get: read}}, methods: {
        wait: declareHostOperation(value => {expect(value).toBe(5); entered.resolve(); return finish.promise;}, "re-issue")
      }});
      return {globals: {port}};
    }});
    const options = {snapshot, extensions: [extension], bindings: {done: () => done.resolve()}, hostInputIdentity: {id: () => "port", resolve: () => port}};
    const realm = mode === "realm" || mode === "classic" ? createRealm({...options, ...(snapshot === undefined ? {classicScripts: mode === "classic"} : {})}) : undefined;
    const task = realm === undefined ? run(source, {...options, ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})})
      : realm.evaluate(cycle === 0 ? source : mode === "classic" ? "" : "return answer;");
    const control = realm ?? task as ReturnType<typeof run>;
    try {
      await Promise.race([entered.promise, task]); await control.pause();
      snapshot = JSON.parse(await dump(control));
      expect(read).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {
      control.resume(); finish.resolve(12);
      const result = await task;
      try {
        expect(result).toMatchObject({ok: true});
        if (mode === "classic") {
          await done.promise;
          expect(await realm!.evaluate("answer;")).toMatchObject({ok: true, returnValue: 12});
        } else expect(mode === "module" ? result.returnValue.observed : result.returnValue).toBe(12);
      } finally {await realm?.close();}
    }
  }
});

it.each(["named", "indexed"])("reconnects %s native data without reading it during capture", async mode => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 2; cycle++) {
    let port!: HostObject;
    const reads = vi.fn(() => cycle + 3), keys = vi.fn(() => ["value"]), length = vi.fn(() => 1);
    const extension = defineExtension({manifest: {version: 1, name: "native", globals: ["port"]}, setup(context) {
      port = context.createHostObject(mode === "named" ? {named: {keys, get: reads}} : {indexed: {length, get: reads}});
      return {globals: {port}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], hostInputIdentity: {id: () => "port", resolve: () => port}});
    try {
      expect(await realm.evaluate(`return port[${mode === "named" ? '"value"' : '0'}];`))
        .toMatchObject({ok: true, returnValue: cycle + 3});
      const before = [reads.mock.calls.length, keys.mock.calls.length, length.mock.calls.length];
      snapshot = JSON.parse(await dump(realm));
      expect([reads.mock.calls.length, keys.mock.calls.length, length.mock.calls.length]).toEqual(before);
    } finally {await realm.close();}
  }
});

it.each(["limits", "disabled", "method"])("rejects changed host object %s", async mode => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 2; cycle++) {
    let port!: HostObject;
    const extension = defineExtension({manifest: {version: 1, name: "changed", globals: ["port"]}, setup(context) {
      port = context.createHostObject({
        ...(cycle === 1 && mode === "disabled" ? {} : {expandos: {maxKeys: cycle === 1 && mode === "limits" ? 1 : 2}}),
        ...(cycle === 1 && mode === "method" ? {} : {methods: {read: () => 1}})
      });
      return {globals: {port}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], hostInputIdentity: {id: () => "port", resolve: () => port}});
    try {
      if (cycle === 0) {
        expect(await realm.evaluate("port.first = 1; port.second = 2; return 1;")).toMatchObject({ok: true});
        snapshot = JSON.parse(await dump(realm));
      } else await expect(realm.evaluate("return 1;")).rejects.toThrow(/maxKeys|expando|method/);
    } finally {await realm.close();}
  }
});

it.each(["prototype", "accessor"])("rejects an invalid saved host object %s", async mutation => {
  const original = fixture();
  try {
    expect(await original.realm.evaluate("port.payload = 1; return 1;")).toMatchObject({ok: true});
    const snapshot = JSON.parse(await dump(original.realm));
    const [id, raw] = Object.entries(snapshot.heap).find(([, node]) => (node as {kind: string}).kind === "host-object")!;
    const node = raw as {prototype?: unknown; expandos: {id: number}};
    if (mutation === "prototype") node.prototype = {kind: "ref", id: Number(id)};
    else {
      snapshot.heap[node.expandos.id] = {kind: "guest-object", state: {properties: {extensible: true, properties: [["payload",
        {kind: "accessor", get: {kind: "undefined"}, set: {kind: "undefined"}, enumerable: true, configurable: true}]]}}};
    }
    const restored = fixture(snapshot);
    try {await expect(restored.realm.evaluate("return 1;")).rejects.toThrow(/prototype|expando|reference/i);}
    finally {await restored.realm.close();}
  } finally {await original.realm.close();}
});

it("preserves independent function copies returned by native getters", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let port!: HostObject;
    const operation = () => 7;
    const extension = defineExtension({manifest: {version: 1, name: "method-input", globals: ["port"]}, setup(context) {
      port = context.createHostObject({properties: {again: {get: () => operation}}, methods: {read: operation}});
      return {globals: {port}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], hostInputIdentity: {id: () => "port", resolve: () => port}});
    try {
      expect(await realm.evaluate("return port.read === port.again;")).toMatchObject({ok: true, returnValue: false});
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it("does not readmit previously saved expando keys under a smaller string limit", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 2; cycle++) {
    let port!: HostObject;
    const extension = defineExtension({manifest: {version: 1, name: "keys", globals: ["port"]}, setup(context) {
      port = context.createHostObject({expandos: {maxKeys: 2, maxKeyCodeUnits: 1024}});
      return {globals: {port}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], budget: new Budget({stringLength: cycle === 0 ? 1024 : 256}),
      hostInputIdentity: {id: () => "port", resolve: () => port}});
    try {
      expect(await realm.evaluate(cycle === 0 ? 'port["x".repeat(512)] = 1; port.answer = 7; return 7;' : 'return port.answer;'))
        .toMatchObject({ok: true, returnValue: 7});
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});


it.each(["create", "capture"])("restores detached methods when native Map iteration changes during %s", async phase => {
  let port!: HostObject;
  const extension = defineExtension({manifest: {version: 1, name: "method-map", globals: ["port"]}, setup(context) {
    port = context.createHostObject({methods: {operate: () => 7}}); return {globals: {port}};
  }});
  const options = {extensions: [extension], hostInputIdentity: {id: () => "port", resolve: () => port}};
  const original = createRealm(options);
  const iterate = Map.prototype[Symbol.iterator], has = Map.prototype.has;
  let exposed = false;
  const intercept = () => vi.spyOn(Map.prototype, Symbol.iterator).mockImplementation(function(this: Map<unknown, unknown>) {
    if (has.call(this, "operate")) {exposed = true; return iterate.call(new Map());}
    return iterate.call(this);
  });
  let hook: ReturnType<typeof intercept> | undefined;
  try {
    if (phase === "create") hook = intercept();
    expect(await original.evaluate("var saved = port.operate; saved.owner = port; return saved();"))
      .toMatchObject({ok: true, returnValue: 7});
    hook?.mockRestore(); hook = undefined;
    if (phase === "capture") hook = intercept();
    const snapshot = JSON.parse(await dump(original));
    hook?.mockRestore(); hook = undefined;
    const restored = createRealm({...options, snapshot});
    try {
      expect(await restored.evaluate("return saved === port.operate && saved.owner === port ? saved() : -1;"))
        .toMatchObject({ok: true, returnValue: 7});
      expect(exposed).toBe(false);
      await dump(restored);
    } finally {await restored.close();}
  } finally {hook?.mockRestore(); await original.close();}
});
