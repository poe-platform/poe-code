import { describe, expect, it, vi } from "vitest";
import { createFs } from "../../../tests/helpers/config-filesystem.js";
import { parseJsonLines, readJsonLines } from "./line-json.js";

describe("readJsonLines", () => {
  it("reads lazily and releases the file when the consumer stops", async () => {
    const fs = await createFs({ "/trace.jsonl": '{"turn":1}\n' + "x".repeat(1_000_000) });
    const read = vi.spyOn(fs, "read");
    const release = vi.spyOn(fs, "release");
    const records = readJsonLines(fs, "/trace.jsonl");
    expect(read).not.toHaveBeenCalled();

    for await (const record of records) {
      expect(record).toEqual({ turn: 1 });
      break;
    }

    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0]![3]).toBeLessThan(1_000_000);
    expect(release).toHaveBeenCalledOnce();
  });

  it("preserves records, Unicode, and final lines across short reads", async () => {
    const content = '\n \r\n{"text":"hello 🌍"}\r\n{"partial":\nnull\n[1,2]\nfalse\n42';
    const storage = await createFs({ "/trace.jsonl": content });
    const fs = {
      ...storage,
      read: (...[ino, fh, offset, size, options]: Parameters<typeof storage.read>) =>
        storage.read(ino, fh, offset, Math.min(size, 2), options)
    };

    const records = [];
    for await (const record of readJsonLines(fs, "/trace.jsonl")) records.push(record);
    expect(records).toEqual([...parseJsonLines(content)]);
  });

  it("handles records larger than a stream chunk and an unfinished final record", async () => {
    const record = { text: "a".repeat(200_000) };
    const fs = await createFs({
      "/trace.jsonl": JSON.stringify(record) + '\n{"next":true}\n{"partial":'
    });

    const records = [];
    for await (const value of readJsonLines(fs, "/trace.jsonl")) records.push(value);
    expect(records).toEqual([record, { next: true }]);
  });

  it("propagates read failures and releases the file", async () => {
    const storage = await createFs({ "/trace.jsonl": "text" });
    const failure = new Error("read failed");
    const release = vi.fn(storage.release);
    const fs = {
      ...storage,
      release,
      read: async () => {
        throw failure;
      }
    };

    await expect(readJsonLines(fs, "/trace.jsonl").next()).rejects.toBe(failure);
    expect(release).toHaveBeenCalledOnce();
  });
});

describe("parseJsonLines", () => {
  it("parses records only as the reader consumes them", () => {
    const parse = vi.spyOn(JSON, "parse");
    try {
      const records = parseJsonLines('{"turn":1}\n{"turn":2}\n{"turn":3}');
      expect(parse).not.toHaveBeenCalled();

      for (const record of records) {
        expect(record).toEqual({ turn: 1 });
        break;
      }

      expect(parse).toHaveBeenCalledExactlyOnceWith('{"turn":1}');
    } finally {
      parse.mockRestore();
    }
  });

  it("skips blank and incomplete lines while preserving JSON values and the final line", () => {
    expect([
      ...parseJsonLines('\n \r\n{"text":"hello 🌍"}\r\n{"partial":\nnull\n[1,2]\nfalse\n42')
    ]).toEqual([{ text: "hello 🌍" }, null, [1, 2], false, 42]);
  });

  it.each(["", "\n", " \r\n", '{"partial":'])("handles no complete records: %j", (content) => {
    expect([...parseJsonLines(content)]).toEqual([]);
  });
});
