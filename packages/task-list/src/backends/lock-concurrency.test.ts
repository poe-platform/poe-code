import {
  mkdirFusePath,
  readFuseDirectory,
  readFuseFile,
  removeFusePath,
  renameFusePath,
  rmdirFusePath,
  statFusePath,
  symlinkFusePath,
  writeFuseFile
} from "@poe-code/safe-fs/runtime-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { createDeferred } from "./test-helpers.js";
import { createFs, entryPath } from "../../../../tests/helpers/fuse-filesystem.js";
import { withFileLock } from "./utils.js";

const lockPath = "/repo/tasks.yaml.lock";

describe("filesystem lock ownership", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("not running"), { code: "ESRCH" });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("excludes a distinct wrapper while the owner's empty lock is initializing", async () => {
    const fs = await createFs();
    const initialized = createDeferred();
    const initialize = createDeferred();
    const finish = createDeferred();
    const firstOperation = vi.fn(async () => {
      await finish.promise;
      return "first";
    });
    const secondOperation = vi.fn(async () => "second");
    const firstFs: FuseFileSystem = {
      ...fs,
      async mkdir(parent, name, mode, options) {
        const target = await entryPath(fs, parent, name);
        const entry = await fs.mkdir!(parent, name, mode, options);
        if (target === lockPath) {
          initialized.resolve();
          await initialize.promise;
        }
        return entry;
      }
    };
    const first = withFileLock(firstFs, lockPath, firstOperation);
    await initialized.promise;
    const second = withFileLock({ ...fs }, lockPath, secondOperation);
    const results = Promise.allSettled([first, second]);
    await vi.advanceTimersByTimeAsync(10);
    const enteredDuringInitialization = secondOperation.mock.calls.length;
    initialize.resolve();
    await vi.advanceTimersByTimeAsync(10);
    const enteredDuringOperation = secondOperation.mock.calls.length;
    finish.resolve();
    await vi.advanceTimersByTimeAsync(10);

    expect(await results).toEqual([
      { status: "fulfilled", value: "first" },
      { status: "fulfilled", value: "second" }
    ]);
    expect(enteredDuringInitialization).toBe(0);
    expect(enteredDuringOperation).toBe(0);
    await expect(statFusePath(fs, lockPath, { followFinal: false })).rejects.toMatchObject({
      code: "ENOENT"
    });
  });

  it("never lets two stale observers unlink a replacement owner (ABA)", async () => {
    const fs = await createFs({ [lockPath]: "not-a-pid" });
    const observed = createDeferred();
    const resume = createDeferred();
    const ownerEntered = createDeferred();
    const finishOwner = createDeferred();
    let observations = 0;
    const contenderFs: FuseFileSystem = {
      ...fs,
      async mkdir(parent, name, mode, options) {
        const target = await entryPath(fs, parent, name);
        try {
          return await fs.mkdir!(parent, name, mode, options);
        } catch (error) {
          if (target === lockPath && observations < 2) {
            observations++;
            if (observations === 2) observed.resolve();
            await resume.promise;
          }
          throw error;
        }
      }
    };
    const operation = vi.fn();
    const results = Promise.allSettled([
      withFileLock({ ...contenderFs }, lockPath, operation),
      withFileLock({ ...contenderFs }, lockPath, operation)
    ]);
    await observed.promise;
    await removeFusePath(fs, lockPath);
    const owner = Promise.allSettled([
      withFileLock({ ...fs }, lockPath, async () => {
        ownerEntered.resolve();
        await finishOwner.promise;
        return "replacement owner";
      })
    ]);
    await ownerEntered.promise;
    resume.resolve();
    await vi.advanceTimersByTimeAsync(10);
    expect(operation).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 30_000);
    await vi.advanceTimersByTimeAsync(10);
    const ownerStillPresent = await statFusePath(fs, lockPath, { followFinal: false });
    finishOwner.resolve();
    const ownerResult = await owner;

    expect(await results).toEqual(
      [0, 1].map(() => ({
        status: "rejected",
        reason: expect.objectContaining({ message: expect.stringContaining("Timed out") })
      }))
    );
    expect(operation).not.toHaveBeenCalled();
    expect(ownerStillPresent).toBeDefined();
    expect(ownerResult).toEqual([{ status: "fulfilled", value: "replacement owner" }]);
    await expect(statFusePath(fs, lockPath, { followFinal: false })).rejects.toMatchObject({
      code: "ENOENT"
    });
  });

  it("uses bounded timer delays without stealing an empty directory", async () => {
    const fs = await createFs();
    await mkdirFusePath(fs, lockPath, { recursive: true });
    const attempts: number[] = [];
    const operation = vi.fn();
    const contenderFs: FuseFileSystem = {
      ...fs,
      async mkdir(parent, name, mode, options) {
        if ((await entryPath(fs, parent, name)) === lockPath) attempts.push(Date.now());
        return fs.mkdir!(parent, name, mode, options);
      }
    };
    let settled = false;
    const result = withFileLock(contenderFs, lockPath, operation).catch((error: unknown) => {
      settled = true;
      return error;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(9);
    expect(attempts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toHaveLength(2);
    expect(attempts[1] - attempts[0]).toBe(10);
    await vi.advanceTimersByTimeAsync(29_980);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    expect(await result).toEqual(
      expect.objectContaining({ message: expect.stringContaining("Timed out") })
    );
    expect(attempts).toHaveLength(3001);
    expect(operation).not.toHaveBeenCalled();
    expect(
      (await readFuseDirectory(fs, lockPath)).map((entry) => new TextDecoder().decode(entry.name))
    ).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["empty", "owned", "legacy", "symlink"])(
    "preserves a %s replacement during release",
    async (replacement) => {
      const fs = await createFs({ "/outside/keep": "safe" });
      const result = withFileLock(fs, lockPath, async () => {
        await renameFusePath(fs, lockPath, `${lockPath}.original`);
        if (replacement === "legacy")
          await writeFuseFile(fs, lockPath, new TextEncoder().encode("foreign"));
        else if (replacement === "symlink") await symlinkFusePath(fs, "/outside", lockPath);
        else {
          await mkdirFusePath(fs, lockPath);
          if (replacement === "owned") await mkdirFusePath(fs, `${lockPath}/foreign`);
        }
        return "operation completed";
      });

      await expect(result).rejects.toThrow();
      expect(await statFusePath(fs, lockPath, { followFinal: false })).toBeDefined();
      expect(
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(
          await readFuseFile(fs, "/outside/keep")
        )
      ).toBe("safe");
      if (replacement === "symlink")
        expect((await statFusePath(fs, lockPath, { followFinal: false })).type === "symlink").toBe(
          true
        );
      else if (replacement === "legacy")
        expect(
          new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, lockPath))
        ).toBe("foreign");
      else
        expect(
          (await readFuseDirectory(fs, lockPath)).map((entry) =>
            new TextDecoder().decode(entry.name)
          )
        ).toEqual(replacement === "owned" ? ["foreign"] : []);
    }
  );

  it.each([false, true])(
    "leaves an unproven lock intact when marker initialization fails (replacement: %s)",
    async (replace) => {
      const fs = await createFs();
      const failure = new Error("marker creation failed");
      const operation = vi.fn();
      const failingFs: FuseFileSystem = {
        ...fs,
        async mkdir(parent, name, mode, options) {
          const target = await entryPath(fs, parent, name);
          if (target.startsWith(`${lockPath}/`)) {
            if (replace) {
              await renameFusePath(fs, lockPath, `${lockPath}.original`);
              await mkdirFusePath(fs, lockPath);
            }
            throw failure;
          }
          return fs.mkdir!(parent, name, mode, options);
        }
      };
      await expect(withFileLock(failingFs, lockPath, operation)).rejects.toBe(failure);
      expect(operation).not.toHaveBeenCalled();
      expect(
        (await readFuseDirectory(fs, lockPath)).map((entry) => new TextDecoder().decode(entry.name))
      ).toEqual([]);
    }
  );

  it("does not clean up an ambiguously created owner marker", async () => {
    const fs = await createFs();
    const failure = Object.assign(new Error("marker acknowledgement failed"), { code: "EIO" });
    const operation = vi.fn();
    const failingFs: FuseFileSystem = {
      ...fs,
      async mkdir(parent, name, mode, options) {
        const target = await entryPath(fs, parent, name);
        const entry = await fs.mkdir!(parent, name, mode, options);
        if (target.startsWith(`${lockPath}/`)) {
          await fs.forget(entry.ino, 1);
          throw failure;
        }
        return entry;
      }
    };
    await expect(withFileLock(failingFs, lockPath, operation)).rejects.toBe(failure);
    expect(operation).not.toHaveBeenCalled();
    expect(
      (await readFuseDirectory(fs, lockPath)).map((entry) => new TextDecoder().decode(entry.name))
    ).toHaveLength(1);
  });

  it.each(["lock", "ancestor", "dangling"])(
    "rejects a %s symlink without touching its target",
    async (kind) => {
      const fs = await createFs({ "/outside/keep": "safe", "/repo/keep": "safe" });
      const target = kind === "ancestor" ? "/repo/link/tasks.lock" : lockPath;
      await symlinkFusePath(
        fs,
        kind === "dangling" ? "/missing" : "/outside",
        kind === "ancestor" ? "/repo/link" : target
      );
      const operation = vi.fn();
      await expect(withFileLock(fs, target, operation)).rejects.toThrow("symbolic link");
      expect(operation).not.toHaveBeenCalled();
      expect(
        (await readFuseDirectory(fs, "/outside")).map((entry) =>
          new TextDecoder().decode(entry.name)
        )
      ).toEqual(["keep"]);
      expect(
        (
          await statFusePath(fs, kind === "ancestor" ? "/repo/link" : target, {
            followFinal: false
          })
        ).type === "symlink"
      ).toBe(true);
    }
  );

  it("rejects an owner-marker symlink on release", async () => {
    const fs = await createFs({ "/outside/keep": "safe" });
    await expect(
      withFileLock(fs, lockPath, async () => {
        const [owner] = (await readFuseDirectory(fs, lockPath)).map((entry) =>
          new TextDecoder().decode(entry.name)
        );
        await rmdirFusePath(fs, `${lockPath}/${owner}`);
        await symlinkFusePath(fs, "/outside", `${lockPath}/${owner}`);
      })
    ).rejects.toThrow("symbolic link");
    expect(
      (await readFuseDirectory(fs, "/outside")).map((entry) => new TextDecoder().decode(entry.name))
    ).toEqual(["keep"]);
    expect(await statFusePath(fs, lockPath, { followFinal: false })).toBeDefined();
  });

  it.each(["acquire", "release"])(
    "propagates lstat errors during %s without removing the lock",
    async (phase) => {
      const fs = await createFs();
      const failure = Object.assign(new Error("inspection denied"), { code: "EACCES" });
      let fail = phase === "acquire";
      if (fail) await mkdirFusePath(fs, lockPath, { recursive: true });
      const failingFs: FuseFileSystem = {
        ...fs,
        async lookup(parent, name, options) {
          if (fail && (await entryPath(fs, parent, name)) === lockPath) throw failure;
          return fs.lookup(parent, name, options);
        }
      };
      const operation = vi.fn(async () => {
        fail = true;
      });
      await expect(withFileLock(failingFs, lockPath, operation)).rejects.toBe(failure);
      expect(operation).toHaveBeenCalledTimes(phase === "acquire" ? 0 : 1);
      expect((await statFusePath(fs, lockPath)).type === "directory").toBe(true);
    }
  );

  it("checks symlinks again after waiting for contention", async () => {
    const fs = await createFs({ "/outside/keep": "safe" });
    await mkdirFusePath(fs, lockPath, { recursive: true });
    const operation = vi.fn();
    const result = withFileLock(fs, lockPath, operation).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    await rmdirFusePath(fs, lockPath);
    await symlinkFusePath(fs, "/outside", lockPath);
    await vi.advanceTimersByTimeAsync(10);
    expect(await result).toEqual(
      expect.objectContaining({ message: expect.stringContaining("symbolic link") })
    );
    expect(operation).not.toHaveBeenCalled();
    expect(
      (await readFuseDirectory(fs, "/outside")).map((entry) => new TextDecoder().decode(entry.name))
    ).toEqual(["keep"]);
  });

  it("releases its own marker and directory after an operation error", async () => {
    const fs = await createFs();
    const failure = new Error("operation failed");
    await expect(
      withFileLock(fs, lockPath, async () => {
        throw failure;
      })
    ).rejects.toBe(failure);
    await expect(statFusePath(fs, lockPath, { followFinal: false })).rejects.toMatchObject({
      code: "ENOENT"
    });
    await expect(withFileLock({ ...fs }, lockPath, async () => "next")).resolves.toBe("next");
  });

  it.each([
    { operationFails: false, target: "marker" },
    { operationFails: true, target: "marker" },
    { operationFails: false, target: "directory" },
    { operationFails: true, target: "directory" }
  ])(
    "surfaces $target release errors (operation failed: $operationFails)",
    async ({ operationFails, target }) => {
      const fs = await createFs();
      const releaseFailure = Object.assign(new Error("release denied"), { code: "EACCES" });
      const operationFailure = new Error("operation failed");
      const remove = vi.fn<NonNullable<FuseFileSystem["rmdir"]>>(async (parent, name, options) => {
        if (target === "marker" || (await entryPath(fs, parent, name)) === lockPath)
          throw releaseFailure;
        return fs.rmdir!(parent, name, options);
      });
      const failingFs: FuseFileSystem = {
        ...fs,
        rmdir: remove
      };
      const result = withFileLock(failingFs, lockPath, async () => {
        if (operationFails) throw operationFailure;
        return "done";
      });
      if (operationFails) {
        await expect(result).rejects.toBeInstanceOf(AggregateError);
        await expect(result).rejects.toMatchObject({ errors: [operationFailure, releaseFailure] });
      } else await expect(result).rejects.toBe(releaseFailure);
      expect(failingFs.rmdir).toHaveBeenCalledTimes(target === "marker" ? 1 : 2);
      expect(
        (await readFuseDirectory(fs, lockPath)).map((entry) => new TextDecoder().decode(entry.name))
      ).toHaveLength(target === "marker" ? 1 : 0);
    }
  );
});
