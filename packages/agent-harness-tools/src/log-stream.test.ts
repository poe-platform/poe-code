import { createMemFs } from "../testing/filesystem.js";
import {
  mkdirFusePath,
  writeFuseFile,
  symlinkFusePath,
  setattrFusePath
} from "@poe-platform/safe-fs/runtime-core";
import { describe, expect, it, vi } from "vitest";
import { streamLogFile, waitForExit, wrapForLogTee } from "./log-stream.js";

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

describe("streamLogFile", () => {
  it("replays a log file from offset 0", async () => {
    const fs = await createMemFs({
      "/tmp/poe-jobs/job-1.log": "first\nsecond\n"
    });

    const chunks = await takeChunks(streamLogFile({ fs }, "job-1", {}), 1);

    expect(chunks).toEqual([{ byteOffset: 0, data: "first\nsecond\n" }]);
  });

  it("replays a log file from an arbitrary byte offset", async () => {
    const fs = await createMemFs({
      "/tmp/poe-jobs/job-1.log": "first\nsecond\n"
    });

    const chunks = await takeChunks(streamLogFile({ fs }, "job-1", { sinceByte: 6 }), 1);

    expect(chunks).toEqual([{ byteOffset: 6, data: "second\n" }]);
  });

  it("polls for appended content when watch is unavailable", async () => {
    vi.useFakeTimers();
    const fs = await createMemFs({
      "/tmp/poe-jobs/job-1.log": "first\n"
    });
    const env = { fs };

    try {
      const chunksPromise = takeChunks(streamLogFile(env, "job-1", { sinceByte: 6 }), 1);

      await writeFuseFile(fs, "/tmp/poe-jobs/job-1.log", new TextEncoder().encode("second\n"), {
        flag: "a"
      });
      await vi.advanceTimersByTimeAsync(250);

      await expect(chunksPromise).resolves.toEqual([{ byteOffset: 6, data: "second\n" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not replay existing bytes for timestamp-filtered streams", async () => {
    vi.useFakeTimers();
    const since = new Date("2026-05-25T10:00:00.000Z");
    const fs = await createMemFs({
      "/tmp/poe-jobs/job-1.log": "old output\n"
    });
    await setattrFusePath(fs, "/tmp/poe-jobs/job-1.log", {
      atimeNs: BigInt(since.getTime()) * 1_000_000n,
      mtimeNs: BigInt(since.getTime() + 1) * 1_000_000n
    });
    const env = { fs };

    try {
      const chunksPromise = takeChunks(streamLogFile(env, "job-1", { since }), 1);
      await vi.advanceTimersByTimeAsync(0);
      await writeFuseFile(fs, "/tmp/poe-jobs/job-1.log", new TextEncoder().encode("new output\n"), {
        flag: "a"
      });
      await vi.advanceTimersByTimeAsync(250);

      await expect(chunksPromise).resolves.toEqual([{ byteOffset: 11, data: "new output\n" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("polls until the log file exists when watch is unavailable", async () => {
    vi.useFakeTimers();
    const fs = await createMemFs({});
    const env = { fs };

    try {
      const chunksPromise = takeChunks(streamLogFile(env, "job-1", {}), 1);

      await mkdirFusePath(fs, "/tmp/poe-jobs", { recursive: true });
      await writeFuseFile(fs, "/tmp/poe-jobs/job-1.log", new TextEncoder().encode("created\n"));
      await vi.advanceTimersByTimeAsync(250);

      await expect(chunksPromise).resolves.toEqual([{ byteOffset: 0, data: "created\n" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("finishes an exited empty log stream without waiting for more changes", async () => {
    const fs = await createMemFs({ "/tmp/poe-jobs/job-1.exit": "0\n" });
    const iterator = streamLogFile({ fs }, "job-1", { follow: false })[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined });
  });

  it("preserves a UTF-8 code point split across appended read boundaries", async () => {
    vi.useFakeTimers();
    const fs = await createMemFs({});
    const env = { fs };
    const bytes = Buffer.from("🧪", "utf8");
    await mkdirFusePath(fs, "/tmp/poe-jobs", { recursive: true });
    await writeFuseFile(fs, "/tmp/poe-jobs/job-1.log", bytes.subarray(0, 2));

    try {
      const chunksPromise = takeChunks(streamLogFile(env, "job-1", {}), 1);
      await vi.advanceTimersByTimeAsync(0);
      await writeFuseFile(fs, "/tmp/poe-jobs/job-1.log", bytes.subarray(2), { flag: "a" });
      await vi.advanceTimersByTimeAsync(250);

      await expect(chunksPromise).resolves.toEqual([{ byteOffset: 0, data: "🧪" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a symlinked log file before reading external content", async () => {
    const fs = await createMemFs({ "/outside.log": "external" });
    await mkdirFusePath(fs, "/tmp/poe-jobs", { recursive: true });
    await symlinkFusePath(fs, "/outside.log", "/tmp/poe-jobs/job-1.log");

    await expect(takeChunks(streamLogFile({ fs }, "job-1", {}), 1)).rejects.toThrow(
      "Managed job file must not be a symbolic link."
    );
  });

  it("does not treat inherited lookup error codes as missing log files", async () => {
    const fs = await createMemFs({
      "/tmp/poe-jobs/job-1.log": "external\n"
    });
    const lookup = fs.lookup.bind(fs);
    fs.lookup = async (parent, name, options) => {
      if (new TextDecoder().decode(name) === "job-1.log") throw new Error("log lookup denied");
      return lookup(parent, name, options);
    };
    const env = { fs };

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(takeChunks(streamLogFile(env, "job-1", {}), 1)).rejects.toThrow(
        "log lookup denied"
      );
    });
  });

  it("rejects a symlinked managed job directory before reading external logs", async () => {
    const fs = await createMemFs({ "/outside/job-1.log": "external" });
    await mkdirFusePath(fs, "/tmp", { recursive: true });
    await symlinkFusePath(fs, "/outside", "/tmp/poe-jobs");

    await expect(takeChunks(streamLogFile({ fs }, "job-1", {}), 1)).rejects.toThrow(
      "Managed job directory must not be a symbolic link."
    );
  });
});

describe("waitForExit", () => {
  it("resolves with the parsed exit code", async () => {
    vi.useFakeTimers();
    const fs = await createMemFs({});

    try {
      const waitPromise = waitForExit({ fs }, "job-1");

      await mkdirFusePath(fs, "/tmp/poe-jobs", { recursive: true });
      await writeFuseFile(fs, "/tmp/poe-jobs/job-1.exit", new TextEncoder().encode("42\n"));
      await vi.advanceTimersByTimeAsync(250);

      await expect(waitPromise).resolves.toEqual({ exitCode: 42 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects when the exit file does not contain an integer", async () => {
    const fs = await createMemFs({
      "/tmp/poe-jobs/job-1.exit": "not-a-number\n"
    });

    await expect(waitForExit({ fs }, "job-1")).rejects.toThrow(
      "Invalid exit code in /tmp/poe-jobs/job-1.exit"
    );
  });

  it.each(["0x10\n", "1e2\n", "08\n"])(
    "rejects non-decimal exit-file syntax %j",
    async (contents) => {
      const fs = await createMemFs({
        "/tmp/poe-jobs/job-1.exit": contents
      });

      await expect(waitForExit({ fs }, "job-1")).rejects.toThrow(
        "Invalid exit code in /tmp/poe-jobs/job-1.exit"
      );
    }
  );

  it("stops polling when the signal aborts", async () => {
    const fs = await createMemFs({});
    const controller = new AbortController();

    const waitPromise = waitForExit({ fs }, "job-1", { signal: controller.signal });
    controller.abort();

    await expect(waitPromise).rejects.toThrow("waitForExit aborted.");
  });

  it("rejects a symlinked exit file before reading external status", async () => {
    const fs = await createMemFs({ "/outside.exit": "7\n" });
    await mkdirFusePath(fs, "/tmp/poe-jobs", { recursive: true });
    await symlinkFusePath(fs, "/outside.exit", "/tmp/poe-jobs/job-1.exit");

    await expect(waitForExit({ fs }, "job-1")).rejects.toThrow(
      "Managed job file must not be a symbolic link."
    );
  });

  it("rejects a symlinked managed job directory before reading external status", async () => {
    const fs = await createMemFs({ "/outside/job-1.exit": "7\n" });
    await mkdirFusePath(fs, "/tmp", { recursive: true });
    await symlinkFusePath(fs, "/outside", "/tmp/poe-jobs");

    await expect(waitForExit({ fs }, "job-1")).rejects.toThrow(
      "Managed job directory must not be a symbolic link."
    );
  });
});

describe("wrapForLogTee", () => {
  it("wraps argv in a shell-safe tee command and escapes jobId paths", () => {
    const argv = wrapForLogTee(["printf", "hello ' world"], "job'1; echo bad");

    expect(argv[0]).toBe("sh");
    expect(argv[1]).toBe("-c");
    expect(argv[2]).toContain("mkdir -p '/tmp/poe-jobs'");
    expect(argv[2]).toContain("'printf' 'hello '\\'' world'");
    expect(argv[2]).toContain("'/tmp/poe-jobs/job'\\''1; echo bad.log'");
    expect(argv[2]).toContain("'/tmp/poe-jobs/job'\\''1; echo bad.exit'");
    expect(argv[2]).toContain("test ! -L '/tmp/poe-jobs'");
    expect(argv[2]).toContain("test ! -L '/tmp/poe-jobs/job'\\''1; echo bad.log'");
    expect(argv[2]).toContain("test ! -L '/tmp/poe-jobs/job'\\''1; echo bad.exit'");
    expect(argv[2]).not.toContain("/tmp/poe-jobs/job'1; echo bad.log");
  });

  it("rejects an empty argv because there is no inner command to tee", () => {
    expect(() => wrapForLogTee([], "job-1")).toThrow("wrapForLogTee requires argv");
  });

  it("rejects job identifiers that escape the managed job directory", () => {
    expect(() => wrapForLogTee(["printf", "hello"], "../external")).toThrow("Invalid job id");
  });

  it("rejects traversing job identifiers before log or exit reads", async () => {
    await expect(takeChunks(streamLogFile({}, "../external", {}), 1)).rejects.toThrow(
      "Invalid job id"
    );
    await expect(waitForExit({}, "../external")).rejects.toThrow("Invalid job id");
  });

  it("rejects NUL job identifiers before wrapping, streaming, or waiting", async () => {
    expect(() => wrapForLogTee(["printf", "hello"], "job\0bad")).toThrow("Invalid job id");
    await expect(takeChunks(streamLogFile({}, "job\0bad", {}), 1)).rejects.toThrow(
      "Invalid job id"
    );
    await expect(waitForExit({}, "job\0bad")).rejects.toThrow("Invalid job id");
  });
});

async function takeChunks<T>(iterable: AsyncIterable<T>, count: number): Promise<T[]> {
  const chunks: T[] = [];

  for await (const chunk of iterable) {
    chunks.push(chunk);
    if (chunks.length === count) {
      break;
    }
  }

  return chunks;
}

it("reads bounded log chunks without rereading consumed prefixes or pulling ahead", async () => {
  const fs = await createMemFs({ "/tmp/poe-jobs/bounded.log": "x".repeat(150_000) });
  const reads = vi.spyOn(fs, "read");
  const stream = streamLogFile({ fs }, "bounded", { follow: false })[Symbol.asyncIterator]();
  expect(reads).not.toHaveBeenCalled();
  const first = await stream.next();
  expect(first.value?.data.length).toBe(65_536);
  expect(reads).toHaveBeenCalledTimes(1);
  expect(reads.mock.calls[0].slice(2, 4)).toEqual([0n, 65_536]);
  const second = await stream.next();
  expect(second.value?.byteOffset).toBe(65_536);
  expect(reads.mock.calls[1].slice(2, 4)).toEqual([65_536n, 65_536]);
  await stream.return!();
  expect(reads).toHaveBeenCalledTimes(2);
});

it("uses the optional watcher to resume polling and closes it", async () => {
  const fs = await createMemFs();
  let listener: (() => void) | undefined;
  const close = vi.fn();
  const watch = vi.fn((_path: string, callback: () => void) => {
    listener = callback;
    return { close };
  });
  vi.useFakeTimers();
  try {
    const next = takeChunks(streamLogFile({ fs, watch }, "watched", {}), 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(watch).toHaveBeenCalledOnce();
    await mkdirFusePath(fs, "/tmp/poe-jobs", { recursive: true });
    await writeFuseFile(fs, "/tmp/poe-jobs/watched.log", new TextEncoder().encode("new"));
    listener!();
    expect(await next).toEqual([{ byteOffset: 0, data: "new" }]);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("cancels native exit-file acquisition while lookup is pending", async () => {
  const fs = await createMemFs();
  const controller = new AbortController();
  let enter!: (signal: AbortSignal | undefined) => void;
  const entered = new Promise<AbortSignal | undefined>((resolve) => {
    enter = resolve;
  });
  fs.lookup = async (_parent, _name, options) => {
    enter(options?.signal);
    if (!options?.signal) throw new Error("missing acquisition signal");
    return new Promise((_resolve, reject) => {
      options.signal!.addEventListener("abort", () => reject(options.signal!.reason), {
        once: true
      });
    });
  };
  const result = waitForExit({ fs }, "pending", { signal: controller.signal }).catch(
    (error) => error
  );
  const passedSignal = await entered;
  controller.abort();
  expect(passedSignal).toBe(controller.signal);
  expect(await result).toMatchObject({ message: "waitForExit aborted." });
});

it("closes a watcher that notifies before returning its handle", async () => {
  const fs = await createMemFs({ "/tmp/poe-jobs/sync.log": "ready" });
  let ready = false;
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => {
    if (!ready && new TextDecoder().decode(args[1]) === "sync.log") throw { code: "ENOENT" };
    return lookup(...args);
  };
  const close = vi.fn();
  const stream = streamLogFile(
    {
      fs,
      watch(_path, notify) {
        ready = true;
        notify();
        return { close };
      }
    },
    "sync",
    {}
  )[Symbol.asyncIterator]();
  expect(await stream.next()).toMatchObject({ value: { data: "ready" } });
  await stream.return!();
  expect(close).toHaveBeenCalledOnce();
});
