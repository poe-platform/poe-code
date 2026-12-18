import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory} from "@poe-platform/safe-fs/core";
import {PagedStorage, PagedStorageCache} from "@poe-platform/safe-fs/storage";
import {BackedJson, indexJsonObjects, parseBackedJson} from "./index.js";

const defaults = vi.hoisted(() => ({entries: 2, capacities: [] as number[]}));
vi.mock("@poe-platform/safe-fs/storage", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-platform/safe-fs/storage")>();
  return {...actual, IntegerTable: class extends actual.IntegerTable {
    constructor(storage: ConstructorParameters<typeof actual.IntegerTable>[0], maxEntries = defaults.entries) {
      super(storage, maxEntries);
      defaults.capacities.push(maxEntries);
    }
  }};
});

it.each([2, 7])("inherits a changed shared table default of %i entries while spilling and replaying", async entries => {
  defaults.entries = entries;
  defaults.capacities = [];
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const opened = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
  const context = {fs, cwd: "/scratch", env: {}, signal: new AbortController().signal};
  const cache = new PagedStorageCache(1);
  const storage = new PagedStorage(context, 1), scratch = new PagedStorage(context, 1, cache);
  const cooperate = async () => {
    context.signal.throwIfAborted();
    expect(cache.residentBytes).toBeLessThanOrEqual(cache.pageBytes);
  };
  const input = `{${Array.from({length: 24}, (_, i) => `"key${i}":{"z":0,"10":10,"2":2,"z":${i}}`).join(",")}}`;
  const tree = new BackedJson(storage, cooperate);
  try {
    await parseBackedJson((async function* () {yield input;})(), tree, scratch, cooperate, (_at, message) => {throw new Error(message);}, undefined, true);
    const order = await indexJsonObjects(tree, scratch, cooperate);
    expect(defaults.capacities).toEqual([entries, entries]);
    const chunks = []; for await (const bytes of tree.chunks(tree.rootPosition, order)) chunks.push(bytes);
    // Two persistent tables plus two temporary tables for each visited object.
    expect(defaults.capacities).toEqual(Array(2 + 2 * 25).fill(entries));
    expect(Buffer.concat(chunks).toString()).toBe(JSON.stringify(JSON.parse(input)));
    expect(opened).toHaveBeenCalled();
  } finally {await storage.close(); await scratch.close();}
  expect(released).toHaveBeenCalledTimes(opened.mock.calls.length);
  expect(cache.residentBytes).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("releases spilled backing after cancellation during indexing", async () => {
  defaults.entries = 2;
  defaults.capacities = [];
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const opened = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
  const controller = new AbortController(), reason = new Error("cancel spilled index");
  const context = {fs, cwd: "/scratch", env: {}, signal: controller.signal};
  const cache = new PagedStorageCache(1);
  const storage = new PagedStorage(context, 1), scratch = new PagedStorage(context, 1, cache);
  const cooperate = async () => {controller.signal.throwIfAborted();};
  const tree = new BackedJson(storage, cooperate);
  const input = `{${Array.from({length: 96}, (_, i) => `"key${i}":${i}`).join(",")}}`;
  try {
    await parseBackedJson((async function* () {yield input;})(), tree, scratch, cooperate, (_at, message) => {throw new Error(message);}, undefined, true);
    expect(opened).not.toHaveBeenCalled();
    const order = await indexJsonObjects(tree, scratch, async () => {
      if (opened.mock.calls.length) controller.abort(reason);
      await cooperate();
    });
    await expect(order.first(tree.rootPosition)).rejects.toBe(reason);
    expect(opened).toHaveBeenCalled();
  } finally {await storage.close(); await scratch.close();}
  expect(released).toHaveBeenCalledTimes(opened.mock.calls.length);
  expect(cache.residentBytes).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
