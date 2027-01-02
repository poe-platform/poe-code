import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import type { Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deserialize, serialize } from "node:v8";
import { build } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";

type Observation = Record<string, any>;
let source: string;
let profile: Observation;
let bundle: string;
let captured: Observation;
const identityKeys = ["sourceHash", "moduleId", "operation", "argumentDigest"];
const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url));

const childProgram = `
import { readFileSync } from 'node:fs';
import { serialize, deserialize } from 'node:v8';
const input = deserialize(readFileSync(3));
import { run, dump, restore, declareHostOperation, deepCopyToSandbox, Budget } from './packages/safe-js/src/index.ts';
import { serialize as serializeHeap } from './packages/safe-js/src/snapshot/serialize.ts';
import { restore as restoreHeap } from './packages/safe-js/src/snapshot/restore.ts';
const api = { run, dump, restore, declareHostOperation, deepCopyToSandbox, Budget };
const calls = [];
const hostTrace = [];
const acknowledgements = [];
const requests = [];
const proofs = [];
const pending = new Map();
let saved;
let model = input.model;
let leftReceiptBefore;
const finish = async result => {
  const output = serialize({ ...result, calls, hostTrace, acknowledgements, requests, proofs, saved, model,
  leftReceiptUnchanged: leftReceiptBefore === undefined || leftReceiptBefore.equals(serialize(model.receipts.left)) });
  await new Promise((resolve, reject) => {
    process.stdout.write(output, error => error ? reject(error) : resolve());
  });
  process.exit(0);
};
const timer = setTimeout(() => finish({ status: 'timeout', pending: [...pending.keys()] }), 15000);
function deferred() {
  let resolve, reject;
  const promise = new Promise((accept, refuse) => { resolve = accept; reject = refuse; });
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}
function fixture(left, right) {
  return {
    fixture: { ...structuredClone(input.profile.fixtureData), primary: left, again: left,
      nested: { promise: left }, remoteMirror: right },
    incoming: { remote: right, again: right }
  };
}
function ackBoundary(label) {
  acknowledgements.push('boundary:' + label);
  hostTrace.push(['ack', 'boundary', label]);
}
function observeLeft(value) {
  const nodes = [value, value.events, ...value.events];
  return {
    nodes,
    prototypes: nodes.map(node => Object.getPrototypeOf(node) === null ? 'null'
      : Object.getPrototypeOf(node) === Array.prototype ? 'array'
      : Object.getPrototypeOf(node) === Object.prototype ? 'ordinary' : 'other'),
    extensible: nodes.map(node => Object.isExtensible(node)),
    keys: nodes.map(node => Reflect.ownKeys(node)),
    descriptors: nodes.map(node => Object.getOwnPropertyDescriptors(node))
  };
}
try {
  if (input.mode === 'capture' || input.mode === 'raw') {
    const actualError = new Error(input.profile.receipts.right.reason.message);
    const reason = Object.fromEntries(Object.getOwnPropertyNames(actualError).map(key => [key, actualError[key]]));
    reason.name = actualError.name;
    model = { actualError, reason, reasonAgain: reason, reasonGraph: [reason, { reason }],
      receipts: { left: structuredClone(input.profile.receipts.left), right: { status: 'rejected', reason } } };
    leftReceiptBefore = serialize(model.receipts.left);
    model.nativeLeft = observeLeft(model.receipts.left.value);
    const left = deferred();
    const right = deferred();
    const rawGraph = fixture(left.promise, right.promise);
    const graph = input.mode === 'raw' ? rawGraph : api.deepCopyToSandbox(rawGraph);
    const gate = deferred();
    const ackInput = key => {
      const outcome = model.receipts[key];
      acknowledgements.push('input:' + key);
      hostTrace.push(['ack', 'input', key, outcome.status]);
      if (key === 'right') right.reject(input.mode === 'raw' ? actualError : outcome.reason);
      else left.resolve(outcome.value);
    };
    Date.now = () => 0;
    const boundary = api.declareHostOperation(async label => {
      calls.push(label);
      hostTrace.push(['call', 'boundary', label]);
      if (label === 'both-pending') {
        Date.now = () => 2;
        await gate.promise;
      }
      ackBoundary(label);
      if (label === 'both-pending') ackInput('right');
      if (label === 'after:right') ackInput('left');
      return { boundary: label };
    }, 're-issue');
    const result = await api.run(input.source, {
      entryPointArgs: [graph.fixture], bindings: { incoming: graph.incoming, boundary },
      budget: new api.Budget({ maxSteps: 75000, maxCallDepth: 80, dataSize: 3000000 }),
      snapshotIntervalMs: 1,
      snapshotBackend: { async read() {}, async remove() {}, async write(snapshot) {
        if (saved === undefined) saved = JSON.parse(await api.dump({ snapshot }));
        gate.resolve();
      } }
    });
    const { receipts: acceptedReceipts, receiptBrands, receiptProvenance, ...value } = result.returnValue;
    const capturedReason = api.deepCopyToSandbox(input.mode === 'raw' ? actualError : model.reason);
    model.capturedLeft = receiptProvenance;
    const completed = JSON.parse(await api.dump(result));
    model.capturedReason = capturedReason;
    model.capturedReasonNullPrototype = Object.getPrototypeOf(capturedReason) === null;
    const reasonGraph = { reason: capturedReason, again: capturedReason, nested: { reason: capturedReason } };
    // Host receipt values have their own portable store; consumed calls retain only identity.
    model.receiptSnapshot = JSON.parse(JSON.stringify(serializeHeap({
      source: '0;', currentAstNodeId: 1, scopeChain: [{ id: 'receipts', bindings: { reasonGraph } }],
      callStack: [], pendingPromises: [], moduleBindings: {}
    })));
    await finish({ status: result.ok ? 'ok' : 'failed', value, acceptedReceipts, receiptBrands, receiptProvenance,
      completed });
  }
  if (input.snapshot.replay.calls.some(call => call.moduleId === '<inputs>' && call.lifecycle !== 'consumed')) {
    const receiptCalls = [];
    const receiptRequests = [];
    const receiptResult = await api.run(input.source, {
      snapshot: api.restore(input.completed, { source: input.source }),
      bindings: { boundary: api.declareHostOperation(async label => {
        receiptCalls.push(label);
        throw Error('Completed receipt recovery must not reissue a host operation');
      }, 're-issue') },
      hostCallResumeProvider(request) {
        receiptRequests.push(request);
        throw Error('Completed receipt recovery must not request another proof');
      },
      budget: new api.Budget({ maxSteps: 75000, maxCallDepth: 80, dataSize: 3000000 })
    });
    if (!receiptResult.ok) throw Error('Completed receipt recovery failed');
    const receiptRecord = receiptResult.snapshot.hostCalls.find(call => call.moduleId === '<inputs>' && call.operation === JSON.stringify(['bindings', 'incoming', 'remote']));
    model.decodedReasonGraph = restoreHeap(model.receiptSnapshot, { source: '0;' }).currentScope.lookup('reasonGraph').value;
    const { receipts: acceptedReceipts, receiptBrands, receiptProvenance, ...value } = receiptResult.returnValue;
    model.receiptRecovery = { value, acceptedReceipts, receiptBrands, receiptProvenance, calls: receiptCalls, requests: receiptRequests,
      completed: JSON.parse(await api.dump(receiptResult)), callId: receiptRecord.id };
    // The completed-run control and pending restoration each keep the same watchdog.
    timer.refresh();
  }
  const ackInput = key => {
    const entry = pending.get(key);
    if (entry === undefined) throw Error('Missing pending proof for ' + key);
    const originalOutcome = model.receipts[key];
    const completeReason = model.decodedReasonGraph.reason;
    let outcome;
    if (key === 'left') {
      leftReceiptBefore = serialize(originalOutcome);
      model.nativeLeft = observeLeft(originalOutcome.value);
      // Recovery proofs contain guest data; admit native null prototypes explicitly.
      const value = input.leftDomain === 'raw-left' ? originalOutcome.value
        : input.leftDomain === 'genuine-null-left'
          ? api.deepCopyToSandbox(Object.assign(Object.create(null), { name: originalOutcome.value.name,
              events: originalOutcome.value.events.map(event => Object.assign(Object.create(null), event)) }))
          : api.deepCopyToSandbox(originalOutcome.value);
      model.suppliedLeft = observeLeft(value);
      model.leftUsesOriginalRecord = value === originalOutcome.value;
      outcome = { status: 'fulfilled', value };
    } else outcome = input.projection === 'native-fields' ? originalOutcome
      : input.projection === 'minimal'
        ? { status: 'rejected', reason: { name: completeReason.name, message: completeReason.message } }
        : { status: 'rejected', reason: completeReason };
    const { callId, sourceHash, moduleId, operation, argumentDigest } = entry.request;
    const proof = { callId, sourceHash, moduleId, operation, argumentDigest, outcome };
    proofs.push({ request: entry.request, proof, callbacks: entry.callbacks,
      nullPrototype: Object.getPrototypeOf(key === 'left' ? outcome.value : outcome.reason) === null,
      descriptors: Object.getOwnPropertyDescriptors(key === 'left' ? outcome.value : outcome.reason),
      modeledReasonIdentity: key !== 'right' || outcome.reason === completeReason });
    acknowledgements.push('input:' + key);
    hostTrace.push(['ack', 'input', key, outcome.status]);
    pending.delete(key);
    entry.resolve(proof);
  };
  const boundary = api.declareHostOperation(async label => {
    calls.push(label);
    hostTrace.push(['call', 'boundary', label]);
    ackBoundary(label);
    if (label === 'both-pending') ackInput('right');
    if (label === 'after:right') ackInput('left');
    return { boundary: label };
  }, 're-issue');
  const provider = (request, context) => {
    requests.push(request);
    const key = request.operation === JSON.stringify(['bindings', 'incoming', 'remote']) ? 'right'
      : request.operation === JSON.stringify(['entryPointArgs', '0', 'primary']) ? 'left' : undefined;
    if (key === undefined || request.moduleId !== '<inputs>') throw Error('Unexpected input request');
    const record = input.snapshot.replay.calls.find(call => call.id === request.callId);
    for (const field of ['sourceHash', 'moduleId', 'operation', 'argumentDigest'])
      if (record?.[field] !== request[field]) throw Error('Proof identity mismatch: ' + field);
    if (pending.has(key)) throw Error('Duplicate proof request');
    return new Promise(resolve => pending.set(key, { request, resolve, callbacks: context?.callbacks.size ?? 0 }));
  };
  const result = await api.run(input.source, {
    snapshot: api.restore(input.snapshot, { source: input.source }), bindings: { boundary },
    hostCallResumeProvider: provider,
    budget: new api.Budget({ maxSteps: 75000, maxCallDepth: 80, dataSize: 3000000 })
  });
  const completed = JSON.parse(await api.dump(result));
  const { receipts: acceptedReceipts, receiptBrands, receiptProvenance, ...value } = result.returnValue;
  for (const entry of proofs) {
    const key = entry.proof.outcome.status === 'rejected' ? 'right' : 'left';
    entry.acceptedOutcome = acceptedReceipts[key];
  }
  await finish({ status: result.ok ? 'ok' : 'failed', value, acceptedReceipts, receiptBrands, receiptProvenance,
    completed, pending: [...pending.keys()] });
} catch (error) { await finish({ status: 'error', error,
  errorProperties: Object.fromEntries(Object.getOwnPropertyNames(error).map(key => [key, error[key]])) }); }
finally { clearTimeout(timer); }
`;

function observe(
  mode: string,
  projection?: string,
  snapshot?: unknown,
  leftDomain = "modeled"
) {
  return new Promise<Observation>((accept, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-"], {
      cwd: repositoryRoot, stdio: ["pipe", "pipe", "pipe", "pipe"]
    });
    const output: Buffer[] = [];
    let stderr = "";
    let failure: Error | undefined;
    const fail = (error: Error) => {
      failure ??= error;
      clearTimeout(timer);
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => {
      fail(Error("Child deadline: " + stderr));
    }, 25000);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.stderr.on("error", fail);
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", fail);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (failure) return reject(failure);
      if (code !== 0) return reject(Error(`Child ${code}: ${stderr}`));
      try {
        accept(deserialize(Buffer.concat(output)));
      } catch (error) {
        reject(error);
      }
    });
    const input = serialize({
      source,
      profile,
      mode,
      projection,
      leftDomain,
      snapshot,
      model: captured?.model,
    completed: captured?.completed
    });
    // Keep code out of the V8 payload while retaining a fresh runtime per child.
    const request = child.stdio[3] as Writable;
    request.on("error", fail);
    request.end(input);
    child.stdin.end(bundle);
  });
}

function expectLeftProvenance(provenance: Observation, nullPrototype: boolean) {
  const native = profile.receipts.left.value;
  const expectedNodes = [native, native.events, ...native.events];
  expect(provenance.nodes).toEqual(expectedNodes);
  const recordPrototype = nullPrototype ? "null" : "ordinary";
  expect(provenance.prototypes).toEqual([
    recordPrototype,
    "array",
    recordPrototype,
    recordPrototype
  ]);
  expect(provenance.extensible).toEqual([true, true, true, true]);
  expect(provenance.keys).toEqual(expectedNodes.map((node) => Reflect.ownKeys(node)));
  expect(provenance.descriptors).toEqual(
    expectedNodes.map((node) => Object.getOwnPropertyDescriptors(node))
  );
  expect(provenance.nodes[0].events).toBe(provenance.nodes[1]);
  expect(provenance.nodes[1][0]).toBe(provenance.nodes[2]);
  expect(provenance.nodes[1][1]).toBe(provenance.nodes[3]);
  expect(provenance.nodes[2]).not.toBe(provenance.nodes[3]);
  expect(provenance.descriptors[0].events.value).toBe(provenance.nodes[1]);
  expect(provenance.descriptors[1][0].value).toBe(provenance.nodes[2]);
  expect(provenance.descriptors[1][1].value).toBe(provenance.nodes[3]);
}

beforeAll(async () => {
  source = readFileSync(new URL("../fixtures/input-error-projection/01-input-batch-scan.ajs", import.meta.url), "utf8");
  profile = JSON.parse(readFileSync(new URL("../fixtures/input-error-projection/expectations.fixture", import.meta.url), "utf8")).profiles[1];
  const compiled = await build({
    stdin: {
      contents: childProgram,
      resolveDir: repositoryRoot,
      loader: "ts"
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    target: "node22",
    plugins: [
      {
        name: "absolute-package-imports",
        setup(buildApi) {
          buildApi.onResolve({ filter: /^[^./]|intl-data\/dist\/(numberformat|pluralrules)\.js$/ }, async (args) => {
            if (args.path.startsWith("node:") || args.pluginData) return;
            const resolved = await buildApi.resolve(args.path, {
              resolveDir: args.resolveDir,
              kind: args.kind,
              pluginData: true
            });
            if (resolved.path && !resolved.external) {
              if ([".ts", ".tsx", ".mts", ".cts"].includes(extname(resolved.path)))
                return { path: resolved.path };
              return { path: pathToFileURL(resolved.path).href, external: true };
            }
          });
        }
      }
    ]
  });
  bundle = compiled.outputFiles[0].text;
  captured = await observe("capture");
});

describe("O12 exact modeled Error proof projection", () => {
  it("captures the recorded profile with complete Error values and provenance", () => {
    expect(captured.status, captured.error?.stack).toBe("ok");
    expect(captured.leftReceiptUnchanged).toBe(true);
    expectLeftProvenance(captured.model.nativeLeft, false);
    expectLeftProvenance(captured.model.capturedLeft, false);
    expect(captured.value).toEqual(profile.expected);
    expect(captured.model.reason.stack).toBe(captured.model.actualError.stack);
    expect(captured.model.actualError).toBeInstanceOf(Error);
    expect(captured.model.reason).toBe(captured.model.reasonAgain);
    expect(captured.model.reason).toBe(captured.model.reasonGraph[0]);
    expect(captured.model.reason).toBe(captured.model.reasonGraph[1].reason);
    expect(captured.model.capturedReasonNullPrototype).toBe(true);
    expect(captured.receiptBrands.right).toBe(false);
    expect(captured.acceptedReceipts.right.reason).toEqual(captured.model.capturedReason);
    expect(captured.acceptedReceipts.left.value).toEqual(profile.receipts.left.value);
    expect(captured.calls).toEqual(profile.expectedCalls);
    expect(captured.hostTrace).toEqual(profile.expectedHostTrace);
    expect(captured.acknowledgements).toEqual(profile.expectedAcks);
    expect(captured.saved.executionSemantics).toBe("jobs-v9");
    expect(
      captured.saved.replay.calls.filter((call: Observation) => call.moduleId === "<inputs>")
    ).toHaveLength(2);
  });

  for (const { projection, leftDomain } of [
    ...["complete", "minimal", "native-fields"].map((projection) => ({
      projection,
      leftDomain: "modeled"
    })),
    { projection: "complete", leftDomain: "raw-left" },
    { projection: "complete", leftDomain: "genuine-null-left" }
  ]) {
    const title =
      leftDomain === "modeled"
        ? `classifies ${projection} proof against the same capture and request`
        : `preserves ${leftDomain} proof provenance with the complete right receipt`;
    let completedProof: Observation;
    it(title, async () => {
      expect(captured.status, captured.error?.stack).toBe("ok");
      const before = serialize(captured.saved);
      const receiptBefore = serialize(captured.model.receiptSnapshot);
      const resumed = await observe("restore", projection, captured.saved, leftDomain);
      completedProof = resumed;
      expect(resumed.status, resumed.error?.stack).toBe("ok");
      expect(resumed.leftReceiptUnchanged).toBe(true);
      expectLeftProvenance(resumed.model.nativeLeft, false);
      expectLeftProvenance(resumed.model.suppliedLeft, leftDomain !== "raw-left");
      expectLeftProvenance(resumed.receiptProvenance, leftDomain === "genuine-null-left");
      expect(resumed.model.leftUsesOriginalRecord).toBe(leftDomain === "raw-left");
      expect(resumed.model.receiptRecovery.value).toEqual(captured.value);
      expect(resumed.model.receiptRecovery.acceptedReceipts).toEqual(captured.acceptedReceipts);
      expect(resumed.model.receiptRecovery.calls).toEqual([]);
      expect(resumed.model.receiptRecovery.requests).toEqual([]);
      for (const key of ["version", "sourceHash", "executionSemantics", "initialInputs", "replay", "promiseReplay"]) {
        expect(resumed.model.receiptRecovery.completed[key]).toEqual(captured.completed[key]);
      }
      expect(resumed.model.decodedReasonGraph.reason).toEqual(captured.model.capturedReason);
      expect(resumed.model.decodedReasonGraph.reason).toBe(
        resumed.model.decodedReasonGraph.again
      );
      expect(resumed.model.decodedReasonGraph.reason).toBe(
        resumed.model.decodedReasonGraph.nested.reason
      );
      expect(resumed.value).toEqual(profile.expected);
      expect(resumed.receiptBrands.right).toBe(false);
      if (projection === "minimal") {
        expect(resumed.value.inputOutcomes[0].same).toBe(true);
        expect(resumed.value.trace[2][4]).toBe(true);
        const rejectedProof = resumed.proofs.find(
          (entry: Observation) => entry.proof.outcome.status === "rejected"
        );
        expect(rejectedProof.modeledReasonIdentity).toBe(false);
        expect(rejectedProof.proof.outcome.reason).not.toBe(
          resumed.model.decodedReasonGraph.reason
        );
        expect(Object.getOwnPropertyNames(rejectedProof.proof.outcome.reason).sort()).toEqual([
          "message",
          "name"
        ]);
        expect(Object.hasOwn(rejectedProof.proof.outcome.reason, "stack")).toBe(false);
        expect(rejectedProof.nullPrototype).toBe(false);
        expect(rejectedProof.descriptors).toEqual({
          name: {value: "Error", configurable: true, enumerable: true, writable: true},
          message: {value: "right input unavailable", configurable: true, enumerable: true, writable: true}
        });
        expect(Object.hasOwn(rejectedProof.acceptedOutcome.reason, "stack")).toBe(false);
      }
      expect(resumed.calls).toEqual(profile.expectedCalls);
      expect(resumed.hostTrace).toEqual(profile.expectedHostTrace);
      expect(resumed.acknowledgements).toEqual(profile.expectedAcks);
      expect(resumed.pending).toEqual([]);
      expect(resumed.proofs).toHaveLength(2);
      expect(resumed.requests).toHaveLength(2);
      for (const entry of resumed.proofs) {
        const record = captured.saved.replay.calls.find(
          (call: Observation) => call.id === entry.request.callId
        );
        expect(entry.proof.callId).toBe(record.id);
        expect(entry.request.runId).toBe(record.runId);
        expect(entry.request.lifecycle).toBe(record.lifecycle);
        expect(entry.request.policy).toBe("read-side-effect");
        expect(entry.request.asynchronous).toBe(true);
        expect(entry.request.requirement).toBe("external-reconciliation");
        for (const key of identityKeys) {
          expect(entry.request[key]).toBe(record[key]);
          expect(entry.proof[key]).toBe(record[key]);
        }
        expect(entry.callbacks).toBe(0);
        expect(entry.acceptedOutcome).toEqual(entry.proof.outcome);
        if (entry.proof.outcome.status === "rejected") {
          expect(entry.proof.callId).toBe(resumed.model.receiptRecovery.callId);
          expect(entry.modeledReasonIdentity).toBe(projection === "complete");
          if (projection === "complete") {
            expect(entry.proof.outcome.reason).toBe(resumed.model.decodedReasonGraph.reason);
            expect(entry.proof.outcome.reason.stack).toBe(captured.model.capturedReason.stack);
            expect(entry.nullPrototype).toBe(true);
            expect(entry.descriptors).toEqual(Object.getOwnPropertyDescriptors(captured.model.capturedReason));
          } else if (projection === "minimal") {
            expect(Object.keys(entry.proof.outcome.reason).sort()).toEqual(["message", "name"]);
          } else {
            expect(entry.proof.outcome.reason).toBe(resumed.model.reason);
            expect(entry.proof.outcome.reason.stack).toBe(captured.model.actualError.stack);
            expect(entry.nullPrototype).toBe(false);
            expect(entry.descriptors).toEqual(Object.getOwnPropertyDescriptors(captured.model.reason));
          }
        }
      }
      const calls = resumed.completed.replay.calls;
      expect(calls).toHaveLength(5);
      expect(calls.every((call: Observation) => call.lifecycle === "consumed")).toBe(true);
      // Completed continuation journals retain call identities, not external receipt values.
      expect(calls.every((call: Observation) => call.outcome === undefined)).toBe(true);
      expect(resumed.completed.replay).toEqual(captured.completed.replay);
      expect(resumed.completed.initialInputs).toEqual(captured.saved.initialInputs);
      expect(captured.saved.execution).toBeDefined();
      expect(captured.saved.promiseReplay).toBeUndefined();
      expect(resumed.completed.promiseReplay).toBeUndefined();
      expect(resumed.completed.completed).toBe(true);
      expect(serialize(captured.saved).equals(before)).toBe(true);
      expect(serialize(captured.model.receiptSnapshot).equals(receiptBefore)).toBe(true);
    });

    it(`${title}: completed restore`, async () => {
      expect(completedProof?.status).toBe("ok");
      const completedRestore = await observe(
        "restore",
        projection,
        completedProof.completed,
        leftDomain
      );
      expect(completedRestore.status, completedRestore.error?.stack).toBe("ok");
      expect(completedRestore.value).toEqual(profile.expected);
      expect(completedRestore.acceptedReceipts).toEqual(completedProof.acceptedReceipts);
      expect(completedRestore.receiptBrands).toEqual(completedProof.receiptBrands);
      expectLeftProvenance(completedRestore.receiptProvenance, leftDomain === "genuine-null-left");
      expect(completedRestore.calls).toEqual([]);
      expect(completedRestore.requests).toEqual([]);
      expect(completedRestore.completed.replay).toEqual(completedProof.completed.replay);
      expect(completedRestore.completed.promiseReplay).toEqual(completedProof.completed.promiseReplay);
    });
  }

  it("accepts aliased raw Error inputs while retaining the pending snapshot", async () => {
    const raw = await observe("raw");
    expect(raw.status, raw.error?.stack).toBe("ok");
    expect(raw.value).toEqual(profile.expected);
    expect(raw.calls).toEqual(profile.expectedCalls);
    expect(raw.hostTrace).toEqual(profile.expectedHostTrace);
    expect(raw.receiptBrands.right).toBe(true);
    expect(Object.values(raw.completed.heap).some((node: Observation) => node.errorType === "Error")).toBe(true);
    expect(raw.acceptedReceipts.right.reason.name).toBe("Error");
    expect(raw.acceptedReceipts.right.reason.message).toBe(raw.model.actualError.message);
    expect(raw.acceptedReceipts.right.reason.stack).toBe(raw.model.capturedReason.stack);
    expect(raw.saved.executionSemantics).toBe("jobs-v9");
    expect(raw.model.actualError).toBeInstanceOf(Error);
    expect(raw.requests).toEqual([]);
  });
});
