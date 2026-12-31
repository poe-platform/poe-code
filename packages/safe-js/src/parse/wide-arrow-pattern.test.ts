import {expect, it} from "vitest";
import {parseModule} from "./parser.js";

it("parses a wide destructured arrow parameter without exhausting the host argument stack", () => {
  const count = 131072;
  const statement = parseModule(`([${",".repeat(count)}last = 42]) => last`).body[0];
  expect(statement.type).toBe("ExpressionStatement");
  if (statement.type !== "ExpressionStatement") throw new Error("Missing expression statement");
  const arrow = statement.expression;
  expect(arrow.type).toBe("ArrowFunctionExpression");
  if (arrow.type !== "ArrowFunctionExpression") throw new Error("Missing arrow function");
  const pattern = arrow.params[0];
  expect(pattern.type).toBe("ArrayPattern");
  if (pattern.type !== "ArrayPattern") throw new Error("Missing array pattern");
  expect(pattern.elements).toHaveLength(count + 1);
  expect(pattern.elements.slice(0, -1).every(element => element === null)).toBe(true);
  expect(pattern.elements.at(-1)).toMatchObject({type: "AssignmentPattern",
    left: {type: "Identifier", name: "last"}, right: {type: "NumericLiteral", value: 42}});
});
