import assert from "node:assert/strict";
import { test } from "node:test";
import { registerMCPStreams, MCP_STREAM_METHODS } from "../dist/mcp-streams.js";

function fixture(runtime, handler) {
  const methods = new Map();
  const params = { kind: "object", shape: {} };
  const command = { name: "watch", secrets: {}, params, stream: { event: { kind: "string" } }, handler };
  registerMCPStreams({ method(name, handler) { methods.set(name, handler); } }, [
    { name: "audit__watch", commandPath: "audit.watch", command, paramsSchema: params }
  ], {
    runtime, options: { fs: {} }, services: {}, root: { name: "audit" },
    diagnostics: { emit() {} }, casing: "snake"
  });
  const session = { signal: new AbortController().signal, async notify() {} };
  return () => methods.get(MCP_STREAM_METHODS.subscribe)({ name: "audit__watch" }, session);
}

test("MCP streams await request filesystem resolution and retain context, receiver and adapter identity", async () => {
  const context = {};
  const fs = {};
  const resolved = Promise.withResolvers();
  const handled = Promise.withResolvers();
  const trace = [];
  const runtime = {
    getRequestContext() { assert.equal(this, runtime); return context; },
    async requestServices(value) { assert.equal(value, context); trace.push("services"); return { request: true }; },
    requestFs(value) { assert.equal(this, runtime); assert.equal(value, context); trace.push("fs"); return resolved.promise; }
  };
  const subscribe = fixture(runtime, async function* (value) {
    trace.push("handler");
    handled.resolve(value);
    yield* [];
  });
  const pending = subscribe();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(trace, ["services", "fs"]);
  resolved.resolve(fs);
  await pending;
  const value = await handled.promise;
  assert.equal(value.fs, fs);
  assert.equal(value.request, true);
  assert.deepEqual(trace, ["services", "fs", "handler"]);
});

for (const fs of [undefined, null]) {
  test(`MCP streams reject a request filesystem resolver returning ${fs}`, async () => {
    let called = false;
    const subscribe = fixture({ requestFs: async () => fs }, async function* () { called = true; yield* []; });
    await assert.rejects(subscribe(), { message: "requestFs must return a filesystem adapter." });
    assert.equal(called, false);
  });
}
