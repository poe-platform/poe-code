import { expect, test } from "vitest";
import { setImmediate as nextTurn } from "node:timers/promises";
import { objectPublicationFixture as fixture } from "./helpers/object-publication.js";
import { openFuseFile, readFuseFile } from "../src/fs/fuse-runtime.js";
import { collectBytes, toByteSource } from "../src/contracts/io.js";
import type { FuseRevision } from "../src/contracts/fuse.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(complete => { resolve = complete; });
  return { promise, resolve };
}
const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);

test("cancelled acquisition drains its late lease before releasing admission", async () => {
  const acquired = deferred(), releaseAcquire = deferred(), closing = deferred(), releaseClose = deferred();
  const controller = new AbortController();
  let delay = true;
  const { fs } = await fixture(false, 4, store => {
    const acquire = store.acquireVersion;
    store.acquireVersion = async (...args) => {
      const version = await acquire(...args);
      if (!delay) return version;
      acquired.resolve(); await releaseAcquire.promise;
      return { ...version, async close() { closing.resolve(); await releaseClose.promise; await version.close(); } };
    };
  }, { maxOpenFiles: 1 });
  const opening = openFuseFile(fs, "/file", { flag: "r", signal: controller.signal });
  const outcome = Promise.allSettled([opening]);
  let settled = false; void outcome.then(() => { settled = true; });
  try {
    await acquired.promise; controller.abort(0); releaseAcquire.resolve(); await closing.promise; await nextTurn();
    expect(settled).toBe(false);
    await expect(openFuseFile(fs, "/file", { flag: "r" })).rejects.toMatchObject({ code: "EMFILE" });
  } finally { releaseAcquire.resolve(); releaseClose.resolve(); await outcome; }
  expect(await outcome).toEqual([{ status: "rejected", reason: 0 }]);
  delay = false;
  await (await openFuseFile(fs, "/file", { flag: "r" })).release();
});

test.each(["size", "mode"] as const)("malformed acquired %s retires the lease and restores admission", async key => {
  let malformed = true;
  const { fs, events } = await fixture(false, 4, store => {
    const acquire = store.acquireVersion;
    store.acquireVersion = async (...args) => {
      const version = await acquire(...args);
      if (!malformed) return version;
      return { ...version, stat: { ...version.stat, [key]: NaN }, async close() { await version.close(); throw new Error("secondary cleanup"); } };
    };
  }, { maxOpenFiles: 1 });
  await expect(openFuseFile(fs, "/file", { flag: "r", access: "write" })).rejects.toMatchObject({ code: "EIO" });
  malformed = false;
  await (await openFuseFile(fs, "/file", { flag: "r" })).release();
  expect(events.released).toBe(2); expect(events.publications).toBe(0);
});

test("cancelled page preparation holds its reservation until cleanup then leaves no dirty bytes", async () => {
  const entered = deferred(), release = deferred(), controller = new AbortController();
  let delay = true;
  const { fs, events } = await fixture(false, 4, store => {
    const acquire = store.acquireVersion;
    store.acquireVersion = async (...args) => {
      const version = await acquire(...args);
      return { ...version, async read(...args) {
        if (delay) { delay = false; entered.resolve(); await release.promise; }
        return version.read(...args);
      } };
    };
  });
  const first = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  const other = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  const outcome = Promise.allSettled([fs.write!(first.ino, first.fh, 0n, bytes("!"), { signal: controller.signal })]);
  try {
    await entered.promise;
    await expect(fs.write!(other.ino, other.fh, 0n, bytes("?"))).rejects.toMatchObject({ code: "ENOSPC" });
    controller.abort(false); release.resolve();
    expect(await outcome).toEqual([{ status: "rejected", reason: false }]);
    expect(text(await fs.read(first.ino, first.fh, 0n, 8))).toBe("original");
    await fs.write!(other.ino, other.fh, 0n, bytes("?"));
  } finally { release.resolve(); await outcome; await first.release(); await other.release(); }
  expect(events.publications).toBe(1);
});

test("successful acquisition does not bind later IO to its original signal", async () => {
  const { fs, namespace, events } = await fixture(false, 8);
  const controller = new AbortController();
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite", signal: controller.signal });
  controller.abort(0);
  await fs.write!(file.ino, file.fh, 0n, bytes("new!"));
  await fs.flush!(file.ino, file.fh);
  expect(text(await fs.read(file.ino, file.fh, 0n, 8))).toBe("new!inal");
  await fs.write!(file.ino, file.fh, 4n, bytes("tail"));
  await file.release();
  expect(text(await readFuseFile(namespace, "/file"))).toBe("new!tail");
  expect(events.publications).toBe(2);
});

test("publication failure preserves a falsey reason across flush, write and retirement", async () => {
  let attempts = 0;
  const { fs } = await fixture(false, 4, store => {
    const acquire = store.acquireVersion;
    store.acquireVersion = async (...args) => {
      const version = await acquire(...args);
      return { ...version, async close() { await version.close(); throw new Error("secondary retirement"); } };
    };
    store.publishVersion = async () => { attempts++; throw 0; };
  });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await fs.write!(file.ino, file.fh, 0n, bytes("!"));
  for (const operation of [() => fs.flush!(file.ino, file.fh), () => fs.flush!(file.ino, file.fh),
    () => fs.write!(file.ino, file.fh, 0n, bytes("?")), () => file.release()]) {
    expect(await Promise.allSettled([operation()])).toEqual([{ status: "rejected", reason: 0 }]);
  }
  expect(attempts).toBe(1);
});

test.each(["unread-tail", "same-revision", "wrong-size", "invalid-token"])("invalid %s publication receipt closes both leases and never retries", async receipt => {
  let attempts = 0, retained: AsyncIterator<Uint8Array> | undefined;
  const { fs, events } = await fixture(false, 4, store => {
    const acquire = store.acquireVersion;
    store.publishVersion = async (ino, fh, revision, source, options) => {
      attempts++; retained = source[Symbol.asyncIterator]();
      if (receipt === "unread-tail") await retained.next(); else await collectBytes(source, {});
      const version = await acquire(ino, fh, {});
      return { ...version, publicationToken: receipt === "invalid-token" ? "" : "next",
        stat: { ...version.stat, revision: receipt === "same-revision" ? revision : {} as FuseRevision,
          size: options.size - (receipt === "wrong-size" ? 1n : 0n) },
        async close() { await version.close(); throw new Error("receipt cleanup"); },
      };
    };
  });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await fs.write!(file.ino, file.fh, 0n, bytes("!"));
  await expect(fs.flush!(file.ino, file.fh)).rejects.toMatchObject({ code: "EIO" });
  await expect(file.release()).rejects.toMatchObject({ code: "EIO" });
  expect(await retained!.next()).toMatchObject({ done: true });
  expect(attempts).toBe(1); expect(events.released).toBe(2);
});

test("overlapping publication bodies allow exactly one conditional commit", async () => {
  const both = deferred(); let arrived = 0;
  const { fs, namespace } = await fixture(false, 8, store => {
    const publish = store.publishVersion!;
    store.publishVersion = async (ino, fh, revision, source, options) => {
      const body = await collectBytes(source, {});
      if (++arrived === 2) both.resolve();
      await both.promise;
      return publish(ino, fh, revision, toByteSource(body), options);
    };
  });
  const first = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  const second = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await fs.write!(first.ino, first.fh, 0n, bytes("!")); await fs.write!(second.ino, second.fh, 4n, bytes("?"));
  const results = await Promise.allSettled([fs.flush!(first.ino, first.fh), fs.flush!(second.ino, second.fh)]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "EAGAIN" } });
  expect(await Promise.allSettled([first.release(), second.release()])).toEqual(results);
  expect(text(await readFuseFile(namespace, "/file"))).toBe(results[0]!.status === "fulfilled" ? "!riginal" : "orig?nal");
});

test("queued writes cannot alter a publishing generation and release drains admitted writes", async () => {
  const entered = deferred(), resume = deferred(), bodies: string[] = [];
  const { fs } = await fixture(false, 4, store => {
    const publish = store.publishVersion!;
    store.publishVersion = async (ino, fh, revision, source, options) => {
      if (!bodies.length) { entered.resolve(); await resume.promise; }
      const body = await collectBytes(source, {}); bodies.push(text(body));
      return publish(ino, fh, revision, toByteSource(body), options);
    };
  });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await fs.write!(file.ino, file.fh, 0n, bytes("!"));
  const flushing = fs.flush!(file.ino, file.fh); await entered.promise;
  const writing = fs.write!(file.ino, file.fh, 4n, bytes("?")), closing = file.release();
  await nextTurn();
  try { await expect(Promise.resolve().then(() => fs.write!(file.ino, file.fh, 0n, bytes("x")))).rejects.toMatchObject({ code: "EBADF" }); }
  finally { resume.resolve(); }
  await Promise.all([flushing, writing, closing]);
  expect(bodies).toEqual(["!riginal", "!rig?nal"]);
});

test("cross-page ENOSPC preserves dirty bytes and shrinking releases pages before publication", async () => {
  const { fs, events } = await fixture(false, 4);
  const first = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  const other = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  try {
    await fs.write!(first.ino, first.fh, 4n, bytes("!"));
    await expect(fs.write!(first.ino, first.fh, 4n, bytes("extra"))).rejects.toMatchObject({ code: "ENOSPC" });
    expect(text(await fs.read(first.ino, first.fh, 0n, 8))).toBe("orig!nal");
    expect((await fs.getattr(first.ino, first.fh)).size).toBe(8n);
    await fs.setattr!(first.ino, { size: 4n }, first.fh);
    await fs.write!(other.ino, other.fh, 0n, bytes("?"));
    expect(events.publications).toBe(0);
    await fs.setattr!(first.ino, { size: 8n }, first.fh);
    expect(await fs.read(first.ino, first.fh, 0n, 8)).toEqual(Uint8Array.of(111, 114, 105, 103, 0, 0, 0, 0));
  } finally { await first.release({ discard: true }); await other.release(); }
});

test("reused backend read buffers and caller write buffers cannot alias private pages", async () => {
  const scratch = new Uint8Array(4), retained: Uint8Array[] = [];
  const { fs } = await fixture(false, 4, store => {
    const acquire = store.acquireVersion, publish = store.publishVersion!;
    store.acquireVersion = async (...args) => {
      const version = await acquire(...args);
      return { ...version, async read(...args) { const data = await version.read(...args); scratch.set(data); return scratch.subarray(0, data.length); } };
    };
    store.publishVersion = async (ino, fh, revision, source, options) => {
      for await (const chunk of source) retained.push(chunk);
      scratch.fill(255);
      return publish(ino, fh, revision, (async function* () { yield* retained; })(), options);
    };
  });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  expect(text(await fs.read(file.ino, file.fh, 0n, 8))).toBe("original");
  const input = bytes("!"); await fs.write!(file.ino, file.fh, 0n, input); input.fill(99);
  await fs.flush!(file.ino, file.fh);
  expect(retained.map(text)).toEqual(["!rig", "inal"]);
  expect(text(await fs.read(file.ino, file.fh, 0n, 8))).toBe("!riginal");
  await file.release();
});

test("failed final lease close drains before admission is restored and repeated release shares completion", async () => {
  const entered = deferred(), resume = deferred(); let fail = true;
  const { fs, events } = await fixture(false, 4, store => {
    const acquire = store.acquireVersion;
    store.acquireVersion = async (...args) => {
      const version = await acquire(...args);
      if (!fail) return version;
      return { ...version, async close() { entered.resolve(); await resume.promise; await version.close(); throw 0; } };
    };
  }, { maxOpenFiles: 1 });
  const file = await openFuseFile(fs, "/file", { flag: "r" });
  const closing = file.release(), outcome = Promise.allSettled([closing]);
  try {
    await entered.promise;
    expect(file.release()).toBe(closing);
    await expect(fs.getattr(file.ino, file.fh)).rejects.toMatchObject({ code: "EBADF" });
    await expect(openFuseFile(fs, "/file", { flag: "r" })).rejects.toMatchObject({ code: "EMFILE" });
  } finally { resume.resolve(); await outcome; }
  expect(await outcome).toEqual([{ status: "rejected", reason: 0 }]);
  expect(file.release()).toBe(closing);
  fail = false;
  await (await openFuseFile(fs, "/file", { flag: "r" })).release();
  expect(events.released).toBe(2);
});

test("old-version retirement failure retains the committed lease and remains primary at release", async () => {
  const { fs, namespace, events } = await fixture(false, 4, store => {
    const acquire = store.acquireVersion;
    store.acquireVersion = async (...args) => {
      const version = await acquire(...args);
      return { ...version, async close() { await version.close(); throw false; } };
    };
  });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await fs.write!(file.ino, file.fh, 0n, bytes("!"));
  expect(await Promise.allSettled([fs.flush!(file.ino, file.fh)])).toEqual([{ status: "rejected", reason: false }]);
  expect(await Promise.allSettled([file.release()])).toEqual([{ status: "rejected", reason: false }]);
  expect(events.publications).toBe(1); expect(events.released).toBe(2);
  expect(text(await readFuseFile(namespace, "/file"))).toBe("!riginal");
});

test("acquisition rejection preserves falsey identity and restores admission without a lease", async () => {
  let fail = true;
  const { fs, events } = await fixture(false, 4, store => {
    const acquire = store.acquireVersion;
    store.acquireVersion = (...args) => { if (fail) return Promise.reject(false); return acquire(...args); };
  }, { maxOpenFiles: 1 });
  expect(await Promise.allSettled([openFuseFile(fs, "/file", { flag: "r" })])).toEqual([{ status: "rejected", reason: false }]);
  expect(events.acquired).toBe(0);
  fail = false;
  await (await openFuseFile(fs, "/file", { flag: "r" })).release();
  expect(events.released).toBe(1);
});
