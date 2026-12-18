import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createByteDirectoryReader, createDirectoryReader } from "./commands/directory-admission.js";

function fixture(names: readonly Uint8Array[]) {
  const backing = createMemoryFuseFileSystem();
  let closed = 0;
  return {
    fs: { ...backing,
      async readdir(..._args: Partial<Parameters<typeof backing.readdir>>) {
        return { entries: names.map((name, index) => ({ name, type: "file" as const, nextOffset: BigInt(index + 1) })), eof: true };
      },
      async releasedir(...args: Parameters<typeof backing.releasedir>) { closed++; await backing.releasedir(...args); },
    },
    get closed() { return closed; },
  };
}

for (const count of [4, 8]) test(`decoded directory refuses ${count} entries before unadmitted growth`, async () => {
  const directory = fixture(Array.from({ length: count }, (_, index) => new TextEncoder().encode(String(count - index))));
  const reason = new Error("no remaining memory");
  let reservations = 0;
  try {
    await assert.rejects(createDirectoryReader()({ fs: directory.fs, signal: new AbortController().signal,
      memoryBudget: { reserve() { reservations++; throw reason; } },
    }, "/", true), error => error === reason);
    assert.equal(reservations, 1);
    assert.equal(directory.closed, 1);
  } finally { await directory.fs.destroy(); }
});

test("raw directory refuses retention with no remaining memory", async () => {
  const directory = fixture([Uint8Array.of(255)]);
  const reason = new Error("no remaining memory");
  try {
    await assert.rejects(createByteDirectoryReader()({ fs: directory.fs, signal: new AbortController().signal,
      memoryBudget: { reserve() { throw reason; } },
    }, "/", true), error => error === reason);
    assert.equal(directory.closed, 1);
  } finally { await directory.fs.destroy(); }
});

function ledger(limit = Infinity) {
  let live = 41, peak = live;
  const requests: number[] = [];
  const reason = new Error("directory memory exhausted");
  return {
    requests, reason,
    get live() { return live; },
    get peak() { return peak; },
    reserve(bytes: number) {
      requests.push(bytes);
      if (bytes > limit - (live - 41)) throw reason;
      live += bytes;
      peak = Math.max(peak, live);
      let released = false;
      return () => { assert.equal(released, false, "reservation released exactly once"); released = true; live -= bytes; };
    },
  };
}

for (const raw of [false, true]) for (const ordered of [false, true]) for (const reversed of [false, true]) {
  test(`directory lifetime: raw=${raw}, ordered=${ordered}, reversed=${reversed}`, async () => {
    const names = ["a", "z", "é", "雪"];
    const input = reversed ? [...names].reverse() : names;
    const directory = fixture(input.map(name => new TextEncoder().encode(name)));
    const memoryBudget = ledger();
    try {
      const read = raw ? createByteDirectoryReader() : createDirectoryReader();
      const entries = await read({ fs: directory.fs, signal: new AbortController().signal, memoryBudget }, "/", ordered);
      assert.deepEqual(entries.map(entry => typeof entry.name === "string" ? entry.name : new TextDecoder().decode(entry.name)), ordered ? names : input);
      assert.ok(memoryBudget.live > 41);
      assert.equal(memoryBudget.requests.length, names.length + Number(ordered && reversed));
      assert.ok(memoryBudget.requests[3 - (reversed ? 3 : 0)]! > memoryBudget.requests[reversed ? 3 : 0]!, "non-ASCII name bytes are accounted");
      assert.equal(memoryBudget.peak > memoryBudget.live, ordered && reversed, "sort storage retires before return");
      entries[Symbol.dispose]();
      assert.equal(entries.length, 0);
      assert.equal(memoryBudget.live, 41);
      entries[Symbol.dispose]();
      assert.equal(directory.closed, 1);
    } finally { await directory.fs.destroy(); }
  });
}

for (const stage of ["second entry", "sort"] as const) test(`denial at ${stage} releases retained entries`, async () => {
  const directory = fixture([Uint8Array.of(98), Uint8Array.of(97)]);
  const memoryBudget = ledger(stage === "sort" ? 262 : 131);
  try {
    await assert.rejects(createDirectoryReader()({ fs: directory.fs, signal: new AbortController().signal, memoryBudget }, "/", true), error => error === memoryBudget.reason);
    assert.equal(memoryBudget.live, 41);
    assert.equal(memoryBudget.requests.length, stage === "sort" ? 3 : 2);
    assert.equal(directory.closed, 1);
  } finally { await directory.fs.destroy(); }
});

for (const cap of [0, 1, 2, Infinity]) test(`entry cap ${cap} is independent of memory admission`, async () => {
  const directory = fixture([Uint8Array.of(97), Uint8Array.of(98)]);
  // Respect the iterator's requested page bound, including its overflow sentinel.
  const readdir = directory.fs.readdir;
  directory.fs.readdir = async (...args: Parameters<typeof directory.fs.readdir>) => {
    const page = await readdir(...args);
    return { ...page, entries: page.entries.slice(0, args[3]) };
  };
  const memoryBudget = ledger();
  try {
    const reading = createDirectoryReader(cap)({ fs: directory.fs, signal: new AbortController().signal, memoryBudget }, "/");
    if (cap < 2) await assert.rejects(reading, { code: "EFBIG" });
    else { using entries = await reading; assert.equal(entries.length, 2); }
    assert.equal(memoryBudget.live, 41);
  } finally { await directory.fs.destroy(); }
});

for (const failure of ["decode", "iterator", "abort", "retire", "consumer", "return"] as const) {
  test(`directory releases on ${failure}`, async () => {
    const directory = fixture([Uint8Array.of(97), Uint8Array.of(failure === "decode" ? 255 : 98)]);
    const memoryBudget = ledger();
    const controller = new AbortController();
    const reason = new Error(failure);
    const reserve = memoryBudget.reserve;
    memoryBudget.reserve = bytes => {
      const release = reserve(bytes);
      if (failure === "abort") controller.abort(reason);
      return release;
    };
    if (failure === "iterator") {
      const readdir = directory.fs.readdir;
      directory.fs.readdir = async (...args) => {
        const page = await readdir(...args);
        Object.defineProperty(page.entries[1], "name", { get() { throw reason; } });
        return page;
      };
    }
    if (failure === "retire") {
      const releasedir = directory.fs.releasedir;
      directory.fs.releasedir = async (...args) => { await releasedir(...args); throw reason; };
    }
    try {
      const consume = async () => {
        using entries = await createDirectoryReader()({ fs: directory.fs, signal: controller.signal, memoryBudget }, "/", true);
        for (const entry of entries) {
          assert.equal(entry.name, "a");
          assert.ok(memoryBudget.live > 41, "consumer owns the retained listing");
          if (failure === "consumer") throw reason;
          return;
        }
      };
      if (failure === "return") await consume();
      else await assert.rejects(consume(), error => failure === "decode" ? (error as { code: string }).code === "ENOTSUP" : error === reason);
      assert.equal(memoryBudget.live, 41);
      assert.equal(directory.closed, 1);
    } finally { await directory.fs.destroy(); }
  });
}

test("admission precedes UTF-8 decoding", async () => {
  const directory = fixture([Uint8Array.of(255)]);
  const memoryBudget = ledger(0);
  try {
    await assert.rejects(createDirectoryReader()({ fs: directory.fs, signal: new AbortController().signal, memoryBudget }, "/"), error => error === memoryBudget.reason);
    assert.equal(memoryBudget.live, 41);
  } finally { await directory.fs.destroy(); }
});
