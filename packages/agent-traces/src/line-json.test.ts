import { describe, expect, it, vi } from "vitest";
import { parseJsonLines } from "./line-json.js";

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
