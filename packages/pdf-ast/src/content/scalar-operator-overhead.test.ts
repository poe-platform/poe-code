import { createHook } from "node:async_hooks";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it } from "vitest";
import { PdfFileSource } from "../source.js";
import { parseContentRangeOperators } from "./range-operator-parser.js";

it("parses resident transform operands without asynchronous materialization per number", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode("1 0 0 1 10 20 cm ".repeat(100));
  const source = await PdfFileSource.fromDecodedStream(fs, "/", [bytes], { chunkBytes: 4096, maxInputBytes: 4096 });
  const data = new Uint8Array(65536); let end = 0;
  const pathStorage = {
    allocate(length: number) { const at = end; end += length; return at; },
    async read(at: number, length: number) { return data.slice(at, at + length); },
    async write(at: number, bytes: Uint8Array) { data.set(bytes, at); }
  };
  let promises = 0, count = 0;
  const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
  try {
    hook.enable();
    for await (const operator of parseContentRangeOperators(source, { fs, directory: "/" }, {
      pathStorage, compactNumbers: true, compactKeywords: true
    })) {
      expect(operator.operator).toBe("cm");
      expect(operator.operands.map(node => node.kind === "number" ? node.value : undefined)).toEqual([1, 0, 0, 1, 10, 20]);
      count++;
    }
  } finally {
    hook.disable();
    await source.close();
    await fs.destroy();
  }
  expect(count).toBe(100);
  // Token and operator I/O still suspends; scalar materialization must not add
  // another promise and continuation for each of the 600 resident numbers.
  expect(promises).toBeLessThan(3500);
});
