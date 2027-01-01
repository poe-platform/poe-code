import { describe, expect, it } from "vitest";
import { HostCallJournal } from "./host-call.js";
import { createRawJson, isRawJson } from "./raw-json.js";
import { createSandboxTemporalDuration, temporalDurationFields } from "./temporal-duration.js";
import { hasNullObjectPrototype, setSandboxPrototype } from "./object-model.js";
import { Budget } from "./budget.js";
import { deepCopyToSandbox, isSandboxPromise } from "./values.js";

describe.each(["fulfilled", "rejected"] as const)("reconciliation %s proof", status => {
it.each([
  { value: "x".repeat(16), limits: { stringLength: 16 }, accepted: true },
  { value: "x".repeat(17), limits: { stringLength: 16 }, accepted: false },
  { value: [1, 2, 3, 4], limits: { arrayLength: 4 }, accepted: true },
  { value: [1, 2, 3, 4, 5], limits: { arrayLength: 4 }, accepted: false },
  { value: { nested: "x".repeat(17) }, limits: { stringLength: 16 }, accepted: false },
  { value: Object.defineProperty({}, "hidden", { value: "x".repeat(17) }), limits: { stringLength: 16 }, accepted: false }
])("applies allocation limits to reconciled results %j", async ({ value, limits, accepted }) => {
  const budget = new Budget(limits);
  const journal = new HostCallJournal("source", [], request => ({ ...request,
    outcome: status === "fulfilled" ? { status, value } : { status, reason: value } }), undefined, budget);
  const record = journal.issue({ moduleId: "host", operation: "read", argumentDigest: "args", policy: "read-side-effect" }).record;
  record.lifecycle = "running";
  const initial = budget.currentDataSize;
  try {
    if (accepted) await expect(journal.reconcile(record)).resolves.toEqual(
      status === "fulfilled" ? { status, value } : { status, reason: value });
    else {
      await expect(journal.reconcile(record)).rejects.toMatchObject({ code: "budgetExceeded", budget: Object.keys(limits)[0] });
      expect(record.lifecycle).toBe("running");
      expect(budget.currentDataSize).toBe(initial);
      expect(journal.snapshotReplay().calls[0]).not.toHaveProperty("outcome");
    }
  } finally { journal.dispose(); }
});
});

it.each(["object", "null-prototype", "array", "date"])("preserves %s proof descriptors and pending Promise aliases", async kind => {
  const future = Promise.withResolvers<number>();
  const imported = deepCopyToSandbox(future.promise);
  const value = Object.defineProperties(kind === "array" ? [] : kind === "date" ? new Date(0) : {}, {
    next: {value: imported, enumerable: true}, hidden: {value: imported}
  });
  if (kind === "null-prototype") setSandboxPrototype(value, null);
  if (kind === "array") Object.defineProperty(value, "length", {writable: false});
  Object.preventExtensions(value);
  const journal = new HostCallJournal("source", [], request => ({...request, outcome: {status: "fulfilled", value}}), undefined, new Budget());
  const record = journal.issue({moduleId: "host", operation: "read", argumentDigest: "args", policy: "read-side-effect"}).record;
  record.lifecycle = "running";
  try {
    const outcome = await journal.reconcile(record);
    if (outcome.status !== "fulfilled") throw new Error("Expected proof data");
    const copy = outcome.value as {next: unknown; hidden: unknown};
    expect(Object.isExtensible(copy)).toBe(false);
    if (kind === "null-prototype") expect(hasNullObjectPrototype(copy)).toBe(true);
    if (kind === "array") expect(Object.getOwnPropertyDescriptor(copy, "length")?.writable).toBe(false);
    expect(Object.getOwnPropertyDescriptor(copy, "hidden")).toEqual({value: copy.next, enumerable: false, configurable: false, writable: false});
    expect(copy.hidden).toBe(copy.next);
    if (!isSandboxPromise(copy.next)) throw new Error("Missing pending Promise");
    future.resolve(7);
    await expect(copy.next.promise).resolves.toBe(7);
  } finally { future.resolve(7); journal.dispose(); }
});

it.each(["immediate", "future"])("preserves branded %s proof data", async mode => {
  const value = {raw: createRawJson("7"), duration: createSandboxTemporalDuration({days: 2})};
  const future = Promise.withResolvers<typeof value>();
  const proof = mode === "immediate" ? value : {next: deepCopyToSandbox(future.promise)};
  const journal = new HostCallJournal("source", [], request => ({...request, outcome: {status: "fulfilled", value: proof}}), undefined, new Budget());
  const record = journal.issue({moduleId: "host", operation: "read", argumentDigest: "args", policy: "read-side-effect"}).record;
  record.lifecycle = "running";
  try {
    const outcome = await journal.reconcile(record);
    if (outcome.status !== "fulfilled") throw new Error("Expected proof data");
    let copied = outcome.value;
    if (mode === "future") {
      const next = (copied as {next: unknown}).next;
      if (!isSandboxPromise(next)) throw new Error("Missing future Promise");
      future.resolve(value);
      copied = await next.promise;
    }
    const copy = copied as typeof value;
    expect(isRawJson(copy.raw)).toBe(true);
    expect(temporalDurationFields(copy.duration).days).toBe(2);
  } finally {future.resolve(value); journal.dispose();}
});
