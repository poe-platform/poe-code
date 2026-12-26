import {afterEach, expect, it, vi} from "vitest";
import {createRealm} from "./realm.js";
import * as interpreter from "./interp/interpreter.js";
import {isSandboxPromise, type SandboxPromise} from "./interp/values.js";
import {serialize} from "./snapshot/serialize.js";
import {restore} from "./snapshot/restore.js";
import {serializeSafeJSSnapshot} from "./dump.js";
import {restore as validateDump} from "./restore.js";

afterEach(() => vi.restoreAllMocks());

it.each([false, true])("restores a realm execution root from its own source (classic=%s)", async classicScripts => {
  let execution: SandboxPromise | undefined;
  const interpret = interpreter.interpret;
  vi.spyOn(interpreter, "interpret").mockImplementation((node, options = {}) => interpret(node, {
    ...options, onExecution: frame => {execution = frame; options.onExecution?.(frame);}
  }));
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const prefix = vi.fn(entered);
  const realm = createRealm({classicScripts, sink: {log: prefix, error: vi.fn()}});
  expect(await realm.evaluate("let offset=5; function prior() {return offset;}"))
    .toMatchObject({ok: true});
  const pending = realm.evaluate(`console.log("prefix");
    function read() {return prior()+2;} offset++; let value=0;
    for(let i=0;i<100;i++) value+=i;
    ${classicScripts ? "value+read();" : "return value+read();"}`);
  const snapshots: ReturnType<typeof serialize>[] = [];
  try {
    await ready;
    await realm.pause();
    expect(execution).toBeDefined();
    const snapshot = JSON.parse(JSON.stringify(serialize({source: "", currentAstNodeId: 0,
      scopeChain: [{id: "root", bindings: {execution}}], callStack: [], pendingPromises: [], moduleBindings: {}})));
    const dumped = validateDump(JSON.parse(serializeSafeJSSnapshot({
      sourceHash: snapshot.sourceHash, bindings: {execution}
    })), {source: ""});
    snapshots.push(snapshot, {...snapshot, heap: dumped.heap,
      scopeChain: [{id: "root", bindings: dumped.bindings}]});
  } finally {
    realm.resume();
    expect(await pending).toMatchObject({ok: true, returnValue: 4958});
    await realm.close();
  }
  expect(prefix).toHaveBeenCalledOnce();
  const repeated = vi.fn(() => {throw new Error("Completed realm prefix repeated");});
  for (const snapshot of snapshots) {
    const restored = restore(snapshot, {source: "", globals: {sink: {log: repeated, error: vi.fn()}}});
    const saved = restored.currentScope.lookup("execution");
    expect(saved.found && isSandboxPromise(saved.value)).toBe(true);
    if (!saved.found || !isSandboxPromise(saved.value)) throw new Error("Missing execution");
    await restored.activateAtomicWaits();
    expect(await saved.value.promise).toMatchObject({kind: classicScripts ? "normal" : "return", value: 4958});
  }
  expect(repeated).not.toHaveBeenCalled();
});
