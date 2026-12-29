import {expect, it, vi} from "vitest";
import {parseEvalScript} from "./parser.js";
import * as tokenizer from "./tokenizer.js";

it("keeps arrow lookahead work linear for nested parenthesized expressions", () => {
  const tokenize = tokenizer.tokenize;
  const reads: number[] = [];
  for (const depth of [100, 200]) {
    let inspected = 0;
    const spy = vi.spyOn(tokenizer, "tokenize").mockImplementation((...args) =>
      tokenize(...args).map(token => ({
        ...token,
        get value() { inspected++; return token.value; }
      })));
    try {
      const parsed = parseEvalScript("(".repeat(depth) + "42" + ")".repeat(depth));
      expect(parsed.node.body).toMatchObject([{type: "ExpressionStatement", expression: {type: "NumericLiteral", value: 42}}]);
      reads.push(inspected);
    } finally { spy.mockRestore(); }
  }
  expect(reads[1]).toBeLessThan(reads[0] * 3);
});
