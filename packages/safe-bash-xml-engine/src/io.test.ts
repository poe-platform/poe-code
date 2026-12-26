import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { readXmlChunks, readXmlInput, type XmlCommandRuntime } from "./io.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";

const runtime: XmlCommandRuntime = {
  yieldTurn: async () => {},
  pathOf: (_context, path) => path,
  interruptible: async operation => operation(),
  writeDiagnostic: async () => {}
};

for (const little of [true, false]) for (const bom of [true, false]) for (const size of [1, 3]) {
test(`XML decodes fragmented UTF-16 (little=${little}, bom=${bom}, size=${size})`, async () => {
  const encoding = little ? "UTF-16LE" : "UTF-16BE";
  const text = `<?xml version="1.0" encoding="${bom ? "UTF-16" : encoding}"?><r>café Ł € 日本 😀</r>`;
  const offset = bom ? 2 : 0;
  const bytes = new Uint8Array(offset + text.length * 2);
  const view = new DataView(bytes.buffer);
  if (bom) view.setUint16(0, 0xfeff, little);
  for (let i = 0; i < text.length; i++) view.setUint16(offset + i * 2, text.charCodeAt(i), little);
  const context = {
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      const reused = new Uint8Array(size);
      for (let i = 0; i < bytes.length; i += size) {
        const part = bytes.subarray(i, i + size);
        reused.set(part);
        yield reused.subarray(0, part.length);
      }
    } }
  } as unknown as CommandContext;
  const budget = new XmlBudget(resolveXmlQueryLimits(), context.signal, runtime.yieldTurn);
  assert.equal(await readXmlInput(context, undefined, budget, runtime), text);
  assert.equal(budget.inputBytes, bytes.length);
  assert.equal(budget.inputEncoding, encoding);
});
}

for (const bytes of [[0xff], [0xff, 0xfe, 0x3c], [0xfe, 0xff, 0xd8, 0x00], [0xc3]]) {
  test(`XML rejects incomplete encoded input ${bytes}`, async () => {
    const context = { signal: new AbortController().signal, stdin: toByteSource(Uint8Array.from(bytes)) } as CommandContext;
    const budget = new XmlBudget(resolveXmlQueryLimits(), context.signal, runtime.yieldTurn);
    await assert.rejects(readXmlInput(context, undefined, budget, runtime));
  });
}

for (const input of ["stdin", "stream", "file"] as const) {
  for (const maximum of [6, 7]) {
    test(`XML ${input} honors host byte ceiling ${maximum}`, async () => {
      const failure = new Error("host input limit");
      const totals: number[] = [];
      const fs = createMemoryFuseFileSystem();

      await writeFuseFile(fs, "/input.xml", new TextEncoder().encode("<root/>"));
      const context = {
        signal: new AbortController().signal,
        stdin: toByteSource("<root/>"),
        fs: { ...fs, async fileInfo() { return { seekable: input !== "stream" }; } },
        inputBudget: {
          maxBytes: maximum,
          check(total: number) {
            totals.push(total);
            if (total > maximum) throw failure;
          }
        }
      } as unknown as CommandContext;
      const budget = new XmlBudget(resolveXmlQueryLimits(), context.signal, runtime.yieldTurn);
      const result = readXmlInput(context, input === "stdin" ? undefined : "/input.xml", budget, runtime);
      if (maximum === 6) await assert.rejects(result, error => error === failure);
      else assert.equal(await result, "<root/>");
      assert.deepEqual(totals, input !== "stdin" && maximum === 6 ? [6, 7] : [7]);
    });
  }
}

test("XML charges cumulative UTF-8 chunks before requesting more input", async () => {
  const failure = new Error("host input limit");
  const totals: number[] = [];
  let closed = false;
  const context = {
    signal: new AbortController().signal,
    stdin: (async function* () {
      try {
        yield new TextEncoder().encode("<r>");
        yield new TextEncoder().encode("é");
        assert.fail("over-budget reader requested another chunk");
      } finally { closed = true; }
    })(),
    inputBudget: { maxBytes: 4, check(total: number) {
      totals.push(total);
      if (total > 4) throw failure;
    } }
  } as unknown as CommandContext;
  const budget = new XmlBudget(resolveXmlQueryLimits(), context.signal, runtime.yieldTurn);
  await assert.rejects(readXmlInput(context, undefined, budget, runtime), error => error === failure);
  assert.deepEqual(totals, [3, 5]);
  assert.equal(closed, true);
});

for (const [commandMaximum, hostMaximum, used, expected] of [
  [10, 20, 3, 7], [20, 10, 3, 7], [10, 3, 3, 0]
] as const) {
  test(`retained XML read caps remaining window at ${expected} (${commandMaximum}, ${hostMaximum}, ${used})`, async () => {
    const fs = createMemoryFuseFileSystem();

    await writeFuseFile(fs, "/input.xml", new Uint8Array());
    const context = {
      signal: new AbortController().signal,
      fs: { ...fs, async read(...args: Parameters<typeof fs.read>) {
        assert.equal(args[3], Math.max(1, expected)); return new Uint8Array();
      } },
      inputBudget: { maxBytes: hostMaximum, check() {} }
    } as unknown as CommandContext;
    const budget = new XmlBudget(resolveXmlQueryLimits({ maxInputBytes: commandMaximum }), context.signal, runtime.yieldTurn);
    budget.inputBytes = used;
    assert.equal(await readXmlInput(context, "/input.xml", budget, runtime), "");
  });
}


test("XML incremental decoding preserves reused UTF-8 bytes and waits for its consumer", async () => {
  const encoded = new TextEncoder().encode("<r>é😀</r>");
  let consumed = 0, closed = false;
  const context = {
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      const reused = new Uint8Array(1);
      try {
        for (let index = 0; index < encoded.length; index++) {
          assert.equal(consumed, index, "reader advanced while decoded output was outstanding");
          reused[0] = encoded[index]!;
          yield reused;
        }
      } finally { closed = true; }
    } }
  } as unknown as CommandContext;
  const budget = new XmlBudget(resolveXmlQueryLimits(), context.signal, runtime.yieldTurn);
  let text = "";
  for await (const part of readXmlChunks(context, undefined, budget, runtime)) {
    await Promise.resolve();
    text += part;
    consumed++;
  }
  assert.equal(text, "<r>é😀</r>");
  assert.equal(budget.inputBytes, encoded.length);
  assert.equal(closed, true);
});

for (const failure of [new Error("consumer failed"), null, false]) test(`XML decoder preserves consumer failure ${String(failure)}`, async () => {
  let closed = false;
  const context = {
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try { yield new TextEncoder().encode("<r/>"); }
      finally { closed = true; }
    } }
  } as unknown as CommandContext;
  const budget = new XmlBudget(resolveXmlQueryLimits(), context.signal, runtime.yieldTurn);
  const reader = readXmlChunks(context, undefined, budget, runtime);
  assert.equal((await reader.next()).value, "<r/>");
  await assert.rejects(reader.throw(failure), error => error === failure);
  assert.equal(closed, true);
});

for (const encoding of ["ISO-8859-1", "latin1"]) test(`XML decodes declared ${encoding} across reused single-byte chunks`, async () => {
  const text = `<?xml version='1.0' encoding = '${encoding}'?><r>é\u0080</r>`;
  const context = {
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      const reused = new Uint8Array(1);
      for (const character of text) { reused[0] = character.charCodeAt(0); yield reused; }
    } }
  } as unknown as CommandContext;
  const budget = new XmlBudget(resolveXmlQueryLimits(), context.signal, runtime.yieldTurn);
  assert.equal(await readXmlInput(context, undefined, budget, runtime), text);
  assert.equal(budget.inputBytes, text.length);
});

test("XML rejects unsupported declared encodings", async () => {
  const context = { signal: new AbortController().signal,
    stdin: toByteSource('<?xml version="1.0" encoding="unknown"?><r/>') } as CommandContext;
  const budget = new XmlBudget(resolveXmlQueryLimits(), context.signal, runtime.yieldTurn);
  await assert.rejects(readXmlInput(context, undefined, budget, runtime));
});
