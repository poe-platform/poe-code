import {expect, it, vi} from "vitest";
import {Budget} from "./budget.js";
import {createLiveHostObject, getHostObjectIterator, importHostCapability, isGuestHostObject, revokeHostObject} from "./host-capabilities.js";
import {restoreSandboxIterator} from "./iteration.js";
import {createSandboxClosure, type SandboxValue} from "./values.js";

it("preserves sticky exhaustion and native access guards without reading during capture or restore", async () => {
  const owner = {};
  let active = true, size = 1;
  const length = vi.fn(() => size), get = vi.fn((index: number) => index + 10);
  const host = createLiveHostObject({indexed: {length, get}}, {
    owner, assertActive() {if (!active) throw new Error("Closed");}, chargeWork() {}, chargeGuestData() {},
    checkLength() {}, checkString() {}, checkTemporaryDataSize() {},
    read: operation => operation() as SandboxValue, write: (operation, value) => operation(value),
    method: operation => createSandboxClosure({call: args => operation(...args) as SandboxValue})
  });
  const guest = importHostCapability(host, owner);
  if (!isGuestHostObject(guest)) throw new Error("Missing host object");
  const original = getHostObjectIterator(guest)!;
  expect(await original.next()).toEqual({done: false, value: 10});
  expect(await original.next()).toEqual({done: true, value: undefined});
  size = 3; length.mockClear(); get.mockClear();
  const snapshot = original.snapshot!();
  const restored = await restoreSandboxIterator(snapshot, new Budget(), {stack: []});
  expect(length).not.toHaveBeenCalled(); expect(get).not.toHaveBeenCalled();
  expect(await restored.next()).toEqual({done: true, value: undefined});
  expect(length).not.toHaveBeenCalled(); expect(get).not.toHaveBeenCalled();
  active = false;
  expect(() => restored.next()).toThrow("Closed");
  revokeHostObject(host, owner);
});
