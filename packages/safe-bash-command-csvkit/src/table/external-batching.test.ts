import { expect, test } from "vitest";
import { RowStorage, externalSort } from "./external.js";
import type { ReplayFile } from "./storage.js";

function fixture(onWrite: (text: string) => Promise<void> = async () => {}) {
  const files: { writes: string[]; sealed: boolean; closed: boolean }[] = [];
  const storage = new RowStorage(async (): Promise<ReplayFile> => {
    const state = { writes: [] as string[], sealed: false, closed: false };
    files.push(state);
    return {
      async write(bytes) {
        expect(state.sealed || state.closed).toBe(false);
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        expect(text.endsWith("\n")).toBe(true);
        for (const line of text.trimEnd().split("\n")) JSON.parse(line);
        await onWrite(text);
        state.writes.push(text);
      },
      async seal() { state.sealed = true; },
      async *read() {
        expect(state.sealed).toBe(true);
        for (const text of state.writes) yield new TextEncoder().encode(text);
      },
      async close() { state.closed = true; }
    };
  });
  return { storage, files };
}

async function* source<T>(rows: T[]) { yield* rows; }

test("sort batches complete UTF-16 frames up to 4096 units and flushes the run marker", async () => {
  const f = fixture();
  // Each serialized frame is exactly 2048 UTF-16 units, with multibyte UTF-8.
  const rows = ["é".repeat(2043), "界".repeat(2043), "😀".repeat(1021) + "x"];
  try {
    const sorted = await externalSort(f.storage, source(rows), () => 0, () => {});
    expect(f.files[0]!.writes.map(text => text.length)).toEqual([4096, 2051]);
    expect(f.files[0]!.writes.at(-1)!.endsWith("[]\n")).toBe(true);
    const actual = [];
    for await (const row of sorted.read()) actual.push(row);
    expect(actual).toEqual(rows);
  } finally { await f.storage.close(); }
  expect(f.files.every(file => file.closed)).toBe(true);
});

test("oversized frames bypass the buffer between complete smaller batches", async () => {
  const f = fixture();
  const rows = ["a", "b", "x".repeat(4096), "c"];
  try {
    const sorted = await externalSort(f.storage, source(rows), () => 0, () => {});
    expect(f.files[0]!.writes).toEqual(['["a"]\n["b"]\n', JSON.stringify([rows[2]]) + "\n", '["c"]\n[]\n']);
    const actual = [];
    for await (const row of sorted.read()) actual.push(row);
    expect(actual).toEqual(rows);
  } finally { await f.storage.close(); }
});

test("batched tapes preserve stable bigint ordering across target switches and odd merge passes", async () => {
  const f = fixture();
  const rows = Array.from({length: 93}, (_, id) => ({ key: id % 5, id, time: BigInt(id) }));
  try {
    const sorted = await externalSort(f.storage, source(rows), (a, b) => a.key - b.key, () => {}, 1100);
    const actual = [];
    for await (const row of sorted.read()) actual.push(row);
    expect(actual).toEqual([...rows].sort((a, b) => a.key - b.key));
    expect(f.files.length).toBeGreaterThan(4);
    for (const file of f.files) {
      expect(file.writes.every(text => text.length <= 4096)).toBe(true);
      if (file.writes.length) expect(file.writes.some(text => text.split("\n").length > 2)).toBe(true);
      for (let index = 0; index < file.writes.length; index++) {
        const text = file.writes[index]!;
        expect(text.indexOf("[]\n")).toBe(text.endsWith("[]\n") ? text.length - 3 : -1);
      }
    }
  } finally { await f.storage.close(); }
  expect(f.files.every(file => file.closed)).toBe(true);
});

for (const failure of [false, new Error("scratch write failed")]) test(`failed batch is never retried: ${String(failure)}`, async () => {
  let writes = 0;
  const f = fixture(async text => { writes++; expect(text).toBe('[1]\n[2]\n[]\n'); throw failure; });
  try {
    await expect(externalSort(f.storage, source([2, 1]), (a, b) => a - b, () => {})).rejects.toBe(failure);
  } finally { await f.storage.close(); }
  expect(writes).toBe(1);
  expect(f.files.every(file => file.closed)).toBe(true);
});

test("cancellation while a batch is pending discards it and closes the source", async () => {
  const f = fixture();
  const controller = new AbortController();
  const reason = new Error("cancel pending frames");
  let steps = 0, ended = false;
  async function* input() { try { yield* [3, 2, 1]; } finally { ended = true; } }
  try {
    await expect(externalSort(f.storage, input(), (a, b) => a - b, () => {
      if (++steps === 5) controller.abort(reason);
      controller.signal.throwIfAborted();
    })).rejects.toBe(reason);
    expect(f.files.flatMap(file => file.writes)).toEqual([]);
  } finally { await f.storage.close(); }
  expect(ended).toBe(true);
  expect(f.files.every(file => file.closed)).toBe(true);
});

test("batch backpressure stops the next run and keeps only one write active", async () => {
  let release!: () => void, entered!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  let writes = 0, pulled = 0;
  const f = fixture(async () => { if (++writes === 1) { entered(); await barrier; } });
  async function* input() { for (let n = 0; n < 10; n++) { pulled++; yield n; } }
  const pending = externalSort(f.storage, input(), (a, b) => a - b, () => {}, 400);
  try {
    await started;
    expect(pulled).toBe(4);
    expect(writes).toBe(1);
  } finally { release(); await pending; await f.storage.close(); }
});

test("an exact-size frame flushes before the sentinel and empty inputs do not write", async () => {
  for (const rows of [[], ["x".repeat(4091)]]) {
    const f = fixture();
    try {
      const sorted = await externalSort(f.storage, source(rows), () => 0, () => {});
      expect(f.files[0]!.writes.map(text => text.length)).toEqual(rows.length ? [4096, 3] : []);
      const actual = [];
      for await (const row of sorted.read()) actual.push(row);
      expect(actual).toEqual(rows);
    } finally { await f.storage.close(); }
  }
});

test("a merge write failure stops both input tapes and cleans every file", async () => {
  const failure = new Error("merge write failed");
  let writes = 0;
  const f = fixture(async () => { if (++writes === 3) throw failure; });
  try {
    await expect(externalSort(f.storage, source([3, 2, 1, 0]), (a, b) => a - b, () => {}, 300)).rejects.toBe(failure);
    expect(f.files.length).toBe(4);
  } finally { await f.storage.close(); }
  expect(writes).toBe(3);
  expect(f.files.every(file => file.closed)).toBe(true);
});

test("cancellation during batch backpressure prevents subsequent frames", async () => {
  const controller = new AbortController(), reason = new Error("cancel write");
  let writes = 0, ended = false;
  const f = fixture(async () => { writes++; controller.abort(reason); });
  async function* input() { try { yield* [4, 3, 2, 1, 0]; } finally { ended = true; } }
  try {
    await expect(externalSort(f.storage, input(), (a, b) => a - b, () => controller.signal.throwIfAborted(), 300)).rejects.toBe(reason);
  } finally { await f.storage.close(); }
  expect(ended).toBe(true);
  expect(writes).toBe(1);
  expect(f.files.every(file => file.closed)).toBe(true);
});
