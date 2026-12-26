import assert from "node:assert/strict";
import { test } from "node:test";
import { serialize } from "node:v8";
import { createObjectBackend, type OpBackendRequest, type OpItem } from "./index.js";

const request: OpBackendRequest = { resource: "item", action: "get", args: ["target"], flags: { vault: "vault" } };
const context = { signal: new AbortController().signal };

for (const size of [0, 1_048_576, 8_388_608]) {
  test(`object reads copy only the result with ${size} unrelated bytes`, async t => {
    const target = { id: "target", title: "Target", vault: "vault", fields: [{ id: "username", label: "username", type: "STRING", value: "synthetic-user" }] };
    const backend = createObjectBackend({
      vaults: [{ id: "vault", name: "Audit" }],
      items: [target, { id: "unrelated", title: "Unrelated", vault: "vault", fields: [{ id: "unused", type: "STRING", value: "x".repeat(size) }] }],
    });
    const before = backend.snapshot();
    const clone = globalThis.structuredClone;
    let copiedBytes = 0;
    const spy = t.mock.method(globalThis, "structuredClone", (value: unknown) => {
      copiedBytes += serialize(value).byteLength;
      return clone(value);
    });
    const result = await backend.execute(request, context) as OpItem;
    spy.mock.restore();
    assert.ok(copiedBytes < 4096, `A small item read copied ${copiedBytes} bytes`);
    assert.deepEqual(result, { ...target, vault: { id: "vault", name: "Audit" }, fields: [{ ...target.fields[0], reference: "op://vault/target/username" }] });
    result.fields![0]!.value = "changed result";
    result.vault.name = "changed result";
    target.fields[0]!.value = "changed input";
    assert.deepEqual(backend.snapshot(), before);

    await assert.rejects(backend.execute({ ...request, args: ["missing"] }, context), /Object not found/);
    const controller = new AbortController();
    const reason = new Error("cancel read");
    const pending = backend.execute(request, { signal: controller.signal });
    controller.abort(reason);
    await assert.rejects(pending, error => error === reason);
    await assert.rejects(backend.execute(request, { signal: controller.signal }), error => error === reason);
    assert.deepEqual(backend.snapshot(), before);
  });
}

test("unscoped hooks cannot mutate stored objects and conflicting writes roll back", async () => {
  const backend = createObjectBackend({
    vaults: [{ id: "vault", name: "Audit" }],
    items: [{ id: "target", title: "Target", vault: "vault", fields: [{ id: "username", type: "STRING", value: "original" }] }],
  });
  const before = backend.snapshot();
  await assert.rejects(backend.execute(request, { ...context, adminHooks: { "item get": async (_request, _context, resources) => {
    (resources.get("item")![0] as OpItem).fields![0]!.value = "leaked mutation";
    throw new Error("failed hook");
  } } }), /Admin hook failed/);
  assert.deepEqual(backend.snapshot(), before);

  let entered!: () => void;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const resume = new Promise<void>(resolve => { release = resolve; });
  const pending = backend.execute(request, { ...context, adminHooks: { "item get": async (_request, _context, resources) => {
    const item = resources.get("item")![0] as OpItem;
    item.fields![0]!.value = "pending write";
    entered();
    await resume;
    return { resources: { item: [item], document: [{ id: "must-not-publish" }] } };
  } } });
  await ready;
  await backend.execute({ ...request, action: "edit", args: ["target", "username=concurrent write"] }, context);
  const committed = backend.snapshot();
  release();
  await assert.rejects(pending, /Object changed during authenticated operation/);
  assert.deepEqual(backend.snapshot(), committed);
});
