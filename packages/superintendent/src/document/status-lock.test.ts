import { readFuseDirectory, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { setImmediate } from "node:timers/promises";
import { createFs, readText } from "../../testing/filesystem.js";
import { expect, it, vi } from "vitest";
import { withDocumentStatusLock } from "./status-lock.js";

const docPath = "/repo/plan.md";
const lockPath = "/repo/.plan.md.status.lock";

async function fixture() {
  const raw = await createFs({ [docPath]: "Original plan" });
  return { raw, file: { ...raw, mkdir: undefined, rmdir: undefined }, directory: raw };
}

for (const firstKind of ["file", "directory"] as const) {
  it(`serializes separate adapters when the first status lock is a ${firstKind}`, async () => {
    const current = await fixture();
    const calls: string[] = [];
    let release!: () => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = withDocumentStatusLock(docPath, current[firstKind], async () => {
      calls.push("first");
      started();
      await held;
      return "first result";
    });
    await ready;
    const second = withDocumentStatusLock(
      docPath,
      current[firstKind === "file" ? "directory" : "file"],
      async () => {
        calls.push("second");
        return "second result";
      }
    );
    await setImmediate();
    expect(calls).toEqual(["first"]);
    release();
    await expect(Promise.all([first, second])).resolves.toEqual(["first result", "second result"]);
    expect(calls).toEqual(["first", "second"]);
    expect(
      await readFuseDirectory(current.raw, "/repo").then((entries) =>
        entries.map((entry) => new TextDecoder().decode(entry.name))
      )
    ).toEqual(["plan.md"]);
  });
}

it("releases status ownership when the operation fails", async () => {
  const current = await fixture();
  const failure = new Error("Write failed");
  await expect(
    withDocumentStatusLock(docPath, current.file, async () => {
      throw failure;
    })
  ).rejects.toBe(failure);
  await expect(
    withDocumentStatusLock(docPath, current.directory, async () => "retry")
  ).resolves.toBe("retry");
  expect(
    await readFuseDirectory(current.raw, "/repo").then((entries) =>
      entries.map((entry) => new TextDecoder().decode(entry.name))
    )
  ).toEqual(["plan.md"]);
});

it("reports both the operation and lock cleanup failures", async () => {
  const current = await fixture();
  const failure = new Error("Write failed");
  const cleanup = new Error("Cleanup failed");
  const result = await withDocumentStatusLock(
    docPath,
    {
      ...current.file,
      unlink: async () => {
        throw cleanup;
      }
    },
    async () => {
      throw failure;
    }
  ).catch((error: unknown) => error);
  expect(result).toBeInstanceOf(AggregateError);
  expect((result as AggregateError).errors).toEqual([failure, cleanup]);
  expect(await readText(current.raw, docPath)).toBe("Original plan");
});

it("bounds contention and names an abandoned lock without removing it", async () => {
  const current = await fixture();
  await writeFuseFile(current.raw, lockPath, new TextEncoder().encode("existing owner"));
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  try {
    const operation = vi.fn(async () => undefined);
    const result = withDocumentStatusLock(docPath, current.directory, operation).catch(
      (error: unknown) => error
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await result).toHaveProperty("message", expect.stringContaining(lockPath));
    expect(await result).toHaveProperty(
      "message",
      expect.stringContaining("If no loop or completion process is running")
    );
    expect(operation).not.toHaveBeenCalled();
    expect(await readText(current.raw, lockPath)).toBe("existing owner");
  } finally {
    vi.useRealTimers();
  }
});
