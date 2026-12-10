import { describe, expect, it, vi } from "vitest";
import { createFs } from "../../../../tests/helpers/config-filesystem.js";
import { mapConcurrent } from "./concurrency.js";
import { readHead } from "./head.js";

describe("readHead", () => {
  it("bounds native reads even when the trace is large", async () => {
    const fs = await createFs({ "/trace.jsonl": '{"id":"one"}\n' + "x".repeat(1_000_000) });
    const read = vi.spyOn(fs, "read"),
      release = vi.spyOn(fs, "release");
    const head = await readHead(fs, "/trace.jsonl", 1024);
    expect(head.length).toBe(1024);
    expect(head.startsWith('{"id":"one"}')).toBe(true);
    expect(read.mock.calls.every(([, , offset, size]) => offset + BigInt(size) <= 1024n)).toBe(
      true
    );
    expect(release).toHaveBeenCalledOnce();
  });
  it("decodes Unicode across short native reads and stops at the byte bound", async () => {
    const storage = await createFs({ "/trace.jsonl": "a🦊z" });
    const fs = {
      ...storage,
      read: vi.fn((...[ino, fh, offset, size, options]: Parameters<typeof storage.read>) =>
        storage.read(ino, fh, offset, Math.min(size, 2), options)
      )
    };
    expect(await readHead(fs, "/trace.jsonl", 5)).toBe("a🦊");
    expect(await readHead(fs, "/trace.jsonl", 3)).toBe("a�");
  });
  it("releases a native handle after a read failure", async () => {
    const storage = await createFs({ "/trace.jsonl": "text" }),
      failure = new Error("read failed");
    const release = vi.fn(storage.release),
      fs = {
        ...storage,
        release,
        read: async () => {
          throw failure;
        }
      };
    await expect(readHead(fs, "/trace.jsonl")).rejects.toBe(failure);
    expect(release).toHaveBeenCalledOnce();
  });
});

describe("mapConcurrent", () => {
  it("preserves order and bounds concurrency", async () => {
    let running = 0;
    let peak = 0;
    const results = await mapConcurrent([1, 2, 3, 4, 5, 6, 7, 8], 3, async (item) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return item * 2;
    });
    expect(results).toEqual([2, 4, 6, 8, 10, 12, 14, 16]);
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("handles empty input", async () => {
    expect(await mapConcurrent([], 4, async () => 1)).toEqual([]);
  });
});
