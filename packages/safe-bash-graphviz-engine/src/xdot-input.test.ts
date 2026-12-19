import { expect, test } from "vitest";
import { xdotAttributes } from "./xdot-input.js";

const drawing = (color: string) => `C ${new TextEncoder().encode(color).length} -${color}`;

test("gradient stop strings retain byte lengths, whitespace and input order", () => {
  expect(xdotAttributes({ _draw_: drawing("[1 2 3 4 3 1 5 -café 0.5 10 -light blue 0 4 -💙]") + " c 3 -red" })).toEqual({
    _draw_: [
      {
        op: "C", grad: "linear", p0: [1, 2], p1: [3, 4],
        stops: [{ frac: 1, color: "café" }, { frac: 0.5, color: "light blue" }, { frac: 0, color: "💙" }]
      },
      { op: "c", grad: "none", color: "red" }
    ]
  });
});

test.each([
  "[0 0 1 1 9999999999999999]",
  "[0 0 1 1 -1]",
  "[0 0 1 1 0.5]",
  "[0 0 1 1 2 0 3 -red]",
  "[0 0 1 1 1 0 999999999 -red]",
  "[0 0 1 1 1 0 1 -é]",
  "[0 0 1 1 1 Infinity 3 -red]",
  "[NaN 0 1 1 0]",
  "[0 0 1 1 0)",
  "(0 0 1 1 1 1 0]",
  "[0 0 1 1 0] extra",
  "[0 0 1 1 0 extra]",
  "[0 0 1 1 1 0 3 -red"
])("rejects malformed gradients within their declared bytes: %s", (color) => {
  expect(() => xdotAttributes({ _draw_: drawing(color) + " E 1 2 3 4" })).toThrow(SyntaxError);
});
