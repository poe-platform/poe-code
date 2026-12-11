import { createFs, seedFiles, readText } from "../../test/native-files.js";
import { mkdirFusePath, writeFuseFile, statFusePath, readFuseDirectory, symlinkFusePath, type FuseFileSystem } from "@poe-platform/safe-fs/core";
let core: FuseFileSystem;
const names = new Map<FuseFileSystem["root"], string>();

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";

const gates = vi.hoisted(() => ({
  holdFirstRename: false,
  firstRenameStarted: undefined as undefined | (() => void),
  releaseFirstRename: undefined as undefined | (() => void),
  firstRenamePending: undefined as undefined | Promise<void>,
  renameCalls: 0,
  cleanupFails: false,
  partialWriteFailurePath: undefined as string | undefined,
  partialWritePath: undefined as string | undefined,
  readFailurePath: undefined as string | undefined,
  lockedRenameFailures: 0,
  randomUUIDs: [] as string[],
  randomUUIDCounter: 0
}));

vi.mock("#safe-js-platform", async importOriginal => ({
  ...await importOriginal(),
  openHostSourceFileSystem: vi.fn(async () => ({ ...core, destroy: async () => {},
    lookup: async (...args: Parameters<NonNullable<FuseFileSystem["lookup"]>>) => {
      if (gates.readFailurePath?.endsWith("/" + new TextDecoder().decode(args[1]))) throw new Error("snapshot read denied");
      return core.lookup(...args);
    },
    create: async (...args: Parameters<NonNullable<FuseFileSystem["create"]>>) => {
      const file = await core.create!(...args);
      names.set(file.ino, new TextDecoder().decode(args[1]));
      if (file.cleanup && gates.cleanupFails) return { ...file, cleanup: { ...file.cleanup, remove: async () => { throw new Error("temp cleanup denied"); } } };
      return file;
    },
    write: async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      if (gates.partialWriteFailurePath?.endsWith("/" + names.get(args[0]))) {
        gates.partialWritePath = gates.partialWriteFailurePath;
        await core.write!(args[0], args[1], args[2], args[3].slice(0, 8));
        throw new Error("snapshot disk full");
      }
      return core.write!(...args);
    },
    rename: async (...args: Parameters<NonNullable<FuseFileSystem["rename"]>>) => {
      gates.renameCalls++;
      if (gates.lockedRenameFailures > 0) {
        gates.lockedRenameFailures--;
        throw Object.assign(new Error("locked"), { code: "EBUSY" });
      }
      if (gates.holdFirstRename && gates.renameCalls === 1) {
        gates.firstRenameStarted?.();
        await gates.firstRenamePending;
      }
      return core.rename!(...args);
    }
  }))
}));

const { FileSnapshotBackend } = await import("./backend.js");

describe("FileSnapshotBackend", () => {
  it("preserves a leading BOM for JSON validation", async () => {
    const adapter = await createFs({ "/snapshot.json": '\uFEFF{"version":1}' });
    await expect(new FileSnapshotBackend("/snapshot.json", { adapter }).read()).rejects.toMatchObject({ message: expect.stringContaining("Failed to parse snapshot at /snapshot.json") });
  });

  beforeEach(async () => {
    vi.spyOn(globalThis.crypto, "randomUUID").mockImplementation(() => (gates.randomUUIDs.shift() ?? `fallback-uuid-${(gates.randomUUIDCounter += 1)}`) as ReturnType<Crypto["randomUUID"]>);
    core = await createFs();
    gates.holdFirstRename = false;
    gates.renameCalls = 0;
    gates.cleanupFails = false;
    gates.partialWriteFailurePath = undefined;
    gates.partialWritePath = undefined;
    gates.readFailurePath = undefined;
    gates.lockedRenameFailures = 0;
    gates.randomUUIDs = [];
    gates.randomUUIDCounter = 0;
    gates.firstRenamePending = undefined;
    gates.firstRenameStarted = undefined;
    gates.releaseFirstRename = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stores snapshots on an explicitly granted portable filesystem", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/snapshots");
    const backend = new FileSnapshotBackend("/snapshots/run.json", { adapter: adapter });
    const snapshot = { version: 1, sourceHash: "portable", bindings: { value: "saved" } };
    await backend.write(snapshot);
    await expect(backend.read()).resolves.toEqual({ ...snapshot, version: 2 });
    await backend.remove();
    await expect(backend.read()).resolves.toBeUndefined();
  });

  it("does not queue independent adapters behind a write at the same path", async () => {
    const firstAdapter = createMemoryFuseFileSystem();
    const secondAdapter = createMemoryFuseFileSystem();
    const started = deferred();
    const released = deferred();
    const rename = firstAdapter.rename!.bind(firstAdapter);
    vi.spyOn(firstAdapter, "rename").mockImplementation(async (...args) => {
      started.resolve();
      await released.promise;
      return rename(...args);
    });
    const first = new FileSnapshotBackend("/snapshot.json", { adapter: firstAdapter });
    const second = new FileSnapshotBackend("/snapshot.json", { adapter: secondAdapter });
    const writing = first.write({ sourceHash: "first" });
    await started.promise;
    try {
      const independent = second.write({ sourceHash: "second" });
      // A completed operation on this adapter must precede releasing the other tenant.
      await expect(Promise.race([independent.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 50))])).resolves.toBe(true);
      await expect(second.read()).resolves.toMatchObject({ sourceHash: "second" });
      await second.remove();
    } finally {
      released.resolve();
      await writing;
    }
    await expect(first.read()).resolves.toMatchObject({ sourceHash: "first" });
  });

  it("serializes writes and removal across backends sharing an adapter", async () => {
    const adapter = createMemoryFuseFileSystem();
    const started = deferred();
    const released = deferred();
    const rename = adapter.rename!.bind(adapter);
    vi.spyOn(adapter, "rename").mockImplementationOnce(async (...args) => {
      started.resolve();
      await released.promise;
      return rename(...args);
    });
    const first = new FileSnapshotBackend("/snapshot.json", { adapter: adapter });
    const second = new FileSnapshotBackend("/snapshot.json", { adapter: adapter });
    const writing = first.write({ sourceHash: "first" });
    await started.promise;
    const next = second.write({ sourceHash: "second" });
    const removing = second.remove();
    released.resolve();
    await Promise.all([writing, next, removing]);
    await expect(first.read()).resolves.toBeUndefined();
  });

  it("preserves a snapshot value through a write/read round-trip", async () => {
    await mkdirFusePath(core, "/snapshots");
    const backend = new FileSnapshotBackend("/snapshots/run.json");
    const snapshot = {
      version: 1,
      sourceHash: "abc123",
      clock: {
        next: 42
      },
      bindings: {
        value: "saved"
      }
    };

    await backend.write(snapshot);

    await expect(backend.read()).resolves.toEqual({ ...snapshot, version: 2 });
  });

  it("writes deeply nested snapshots without a default depth ceiling", async () => {
    await mkdirFusePath(core, "/snapshots");
    const backend = new FileSnapshotBackend("/snapshots/run.json");
    const previous = { sourceHash: "abc123", bindings: { value: "saved" } };
    await backend.write(previous);

    let value: unknown = "leaf";
    for (let index = 0; index < 1_100; index += 1) value = { child: value };

    await expect(backend.write({ sourceHash: "abc123", bindings: value })).resolves.toBeUndefined();
    expect(await backend.read()).toHaveProperty("bindings");
    expect((await readFuseDirectory(core, "/snapshots")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["run.json"]);
  });

  it("returns undefined when the snapshot path does not exist", async () => {
    const backend = new FileSnapshotBackend("/snapshots/missing.json");

    await expect(backend.read()).resolves.toBeUndefined();
  });

  it("does not treat inherited read error codes as missing snapshots", async () => {
    await mkdirFusePath(core, "/snapshots");
    gates.readFailurePath = "/snapshots/denied.json";
    const backend = new FileSnapshotBackend("/snapshots/denied.json");

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(backend.read()).rejects.toThrow("snapshot read denied");
    });
  });

  it("throws a clear parse error when the snapshot file is truncated", async () => {
    await seedFiles(core, {
      "/snapshots/run.json": '{"sourceHash":'
    });

    const backend = new FileSnapshotBackend("/snapshots/run.json");

    await expect(backend.read()).rejects.toThrow(
      "Failed to parse snapshot at /snapshots/run.json:"
    );
  });

  it("removes snapshots idempotently", async () => {
    await mkdirFusePath(core, "/snapshots");
    const backend = new FileSnapshotBackend("/snapshots/run.json");

    await backend.remove();
    await backend.write({
      sourceHash: "abc123"
    });
    await backend.remove();
    await backend.remove();

    await expect(backend.read()).resolves.toBeUndefined();
  });

  it("serializes writes across backend instances targeting the same path", async () => {
    await mkdirFusePath(core, "/snapshots");
    gates.holdFirstRename = true;
    const started = deferred();
    const released = deferred();
    gates.firstRenameStarted = started.resolve;
    gates.firstRenamePending = released.promise;
    const first = new FileSnapshotBackend("/snapshots/run.json", { writeMaxAttempts: 1 });
    const second = new FileSnapshotBackend("/snapshots/run.json", { writeMaxAttempts: 1 });

    const firstWrite = first.write({ sourceHash: "first" });
    await started.promise;
    const secondWrite = second.write({ sourceHash: "second" });
    released.resolve();

    await expect(Promise.all([firstWrite, secondWrite])).resolves.toBeDefined();
    await expect(second.read()).resolves.toMatchObject({ sourceHash: "second" });
  });

  it("waits for another backend write before removing the snapshot", async () => {
    await mkdirFusePath(core, "/snapshots");
    gates.holdFirstRename = true;
    const started = deferred();
    const released = deferred();
    gates.firstRenameStarted = started.resolve;
    gates.firstRenamePending = released.promise;
    const writer = new FileSnapshotBackend("/snapshots/run.json");
    const remover = new FileSnapshotBackend("/snapshots/run.json");

    const writing = writer.write({ sourceHash: "future" });
    await started.promise;
    const removing = remover.remove();
    released.resolve();

    await Promise.all([writing, removing]);
    await expect(remover.read()).resolves.toBeUndefined();
  });

  it("retries a locked commit even when temporary cleanup fails", async () => {
    await mkdirFusePath(core, "/snapshots");
    gates.cleanupFails = true;
    gates.lockedRenameFailures = 1;
    const backend = new FileSnapshotBackend("/snapshots/run.json", {
      writeMaxAttempts: 2,
      writeRetryDelayMs: 0
    });

    await expect(backend.write({ sourceHash: "saved" })).resolves.toBeUndefined();
    await expect(backend.read()).resolves.toMatchObject({ sourceHash: "saved" });
  });

  it("removes a partial temporary snapshot when the temp write fails", async () => {
    await mkdirFusePath(core, "/snapshots");
    gates.randomUUIDs = ["partial"];
    gates.partialWriteFailurePath = "/snapshots/run.json.partial.tmp";
    const backend = new FileSnapshotBackend("/snapshots/run.json", { writeMaxAttempts: 1 });

    await expect(backend.write({ sourceHash: "saved" })).rejects.toThrow("snapshot disk full");

    expect(gates.partialWritePath).toBe("/snapshots/run.json.partial.tmp");
    expect(await statFusePath(core, "/snapshots/run.json").then(() => true, () => false)).toBe(false);
    expect(await statFusePath(core, "/snapshots/run.json.partial.tmp").then(() => true, () => false)).toBe(false);
  });

  it("does not follow or remove a colliding temporary snapshot symlink", async () => {
    await mkdirFusePath(core, "/snapshots");
    await mkdirFusePath(core, "/outside");
    const snapshotPath = "/snapshots/run.json";
    const collisionPath = `${snapshotPath}.collision.tmp`;
    await writeFuseFile(core, "/outside/secret.json", new TextEncoder().encode("outside-state\n"));
    await symlinkFusePath(core, "/outside/secret.json", collisionPath);
    gates.randomUUIDs = ["collision", "safe"];
    const backend = new FileSnapshotBackend(snapshotPath, {
      writeMaxAttempts: 2,
      writeRetryDelayMs: 0
    });

    await backend.write({ sourceHash: "saved" });

    expect(await readText(core, "/outside/secret.json")).toBe("outside-state\n");
    expect((await statFusePath(core, collisionPath, { followFinal: false })).type === "symlink").toBe(true);
    await expect(backend.read()).resolves.toMatchObject({ sourceHash: "saved" });
  });
});

async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => Promise<T> | T
): Promise<T> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(properties)) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      value,
      writable: true
    });
  }

  try {
    return await callback();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) {
        delete (Object.prototype as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  }
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}
