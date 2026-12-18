import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource } from "safe-bash-contracts";
import { lines } from "./internal.js";
import { RecordBuffer } from "./record-buffer.js";

const encoder = new TextEncoder();

for (const unreadChunks of [1, 1_000_000]) {
  test(`lines rejects a split oversized record before retaining it or pulling ${unreadChunks} unread chunks`, async t => {
    const failure = new Error("line too large");
    let pulls = 0, closed = false, peak = 0;
    const buffers: RecordBuffer[] = [];
    const append = RecordBuffer.prototype.append;
    t.mock.method(RecordBuffer.prototype, "append", function (this: RecordBuffer, ...args: Parameters<typeof append>) {
      buffers.push(this);
      try { return append.apply(this, args); }
      finally { peak = Math.max(peak, this.size); }
    });
    const source = async function* () {
      try {
        pulls++; yield encoder.encode("        ");
        pulls++; yield encoder.encode("        ");
        for (let index = 0; index < unreadChunks; index++) {
          pulls++; yield encoder.encode("@0\n");
        }
      } finally { closed = true; }
    };
    const completed: number[] = [], checked: number[] = [];
    await assert.rejects(async () => {
      for await (const ignored of lines(source(), 10, size => { completed.push(size); }, size => {
        checked.push(size);
        if (size > 8) throw failure;
      })) assert.fail("oversized line was returned");
    }, error => error === failure);
    assert.equal(pulls, 2);
    assert.equal(peak, 8);
    assert.equal(buffers[0]?.size, 0);
    assert.equal(closed, true);
    assert.deepEqual(checked, [8, 16]);
    assert.deepEqual(completed, []);
  });
}

for (const maximum of [8, Infinity]) {
  for (const chunks of [[], [""], ["\n"], ["12345678\n"], ["1234", "5678"], ["1234", "5678\n"],
    ["\na\nb\n", "c"], ["a\n1234", "5678\n\n"]]) {
    test(`lines preserves records and completion accounting with limit ${maximum}: ${JSON.stringify(chunks)}`, async () => {
      const source = async function* () { for (const chunk of chunks) yield encoder.encode(chunk); };
      const completed: number[] = [];
      const records = [];
      for await (const line of lines(source(), 10, size => { completed.push(size); }, size => {
        assert.ok(size <= maximum);
      })) records.push({ text: new TextDecoder().decode(line.bytes), terminated: line.terminated });
      const text = chunks.join("");
      const expected = text.split("\n").map((text, index, parts) => ({ text, terminated: index < parts.length - 1 }));
      if (!expected.at(-1)!.text) expected.pop();
      assert.deepEqual(records, expected);
      assert.deepEqual(completed, expected.map(line => line.text.length));
    });
  }
}

test("lines checks a complete first-chunk record before completion admission", async () => {
  const failure = new Error("line too large");
  let completed = 0;
  await assert.rejects(async () => {
    for await (const ignored of lines(toByteSource("123456789\n"), 10, () => { completed++; }, size => {
      if (size > 8) throw failure;
    })) assert.fail("oversized line was returned");
  }, error => error === failure);
  assert.equal(completed, 0);
});

test("lines accepts oversized records with an infinite check and rejects them with a finite check", async () => {
  for (const maximum of [8, Infinity]) {
    const failure = new Error("line too large");
    const read = async () => {
      const records = [];
      for await (const line of lines(toByteSource("123456789"), 10, undefined, size => {
        if (size > maximum) throw failure;
      })) records.push(new TextDecoder().decode(line.bytes));
      return records;
    };
    if (maximum === Infinity) assert.deepEqual(await read(), ["123456789"]);
    else await assert.rejects(read, error => error === failure);
  }
});

test("lines closes its source on early return without reading the remaining tail", async () => {
  let closed = false;
  const source = async function* () {
    try {
      yield encoder.encode("ok\nremaining tail");
      assert.fail("read after early return");
    } finally { closed = true; }
  };
  const checked: number[] = [];
  const iterator = lines(source(), 10, undefined, size => { checked.push(size); });
  assert.deepEqual((await iterator.next()).value, { bytes: encoder.encode("ok"), terminated: true });
  await iterator.return(undefined);
  assert.deepEqual(checked, [2]);
  assert.equal(closed, true);
});

test("lines leaves legacy admission completion-only and owns returned records", async () => {
  const chunk = encoder.encode("abc");
  let closed = false;
  const source = async function* () {
    try {
      yield chunk;
      chunk.fill(120);
      yield encoder.encode("d\n\nend");
    } finally { closed = true; }
  };
  const completed: number[] = [];
  const records = [];
  for await (const line of lines(source(), 10, size => { completed.push(size); })) records.push(line);
  assert.deepEqual(records.map(line => new TextDecoder().decode(line.bytes)), ["abcd", "", "end"]);
  assert.deepEqual(completed, [4, 0, 3]);
  assert.equal(closed, true);
});
