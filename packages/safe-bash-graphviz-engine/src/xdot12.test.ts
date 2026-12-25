import { expect, test } from "vitest";
import { parseDot, type Attributes, type Statement } from "@poe-code/graphviz-ast";
import { renderGraph } from "./render.js";
import { settings } from "./common.js";
import { xdotAttributes } from "./xdot-input.js";
import type { Operation } from "./structured-output.js";
import reference from "./fixtures/xdot12-16.1.3.json" with { type: "json" };

function attributes(statements: Statement[]): Attributes[] {
  return statements.flatMap((statement): Attributes[] =>
    statement.kind === "subgraph" ? attributes(statement.statements) : [statement.attributes]
  );
}

function operations(attrs: Attributes[], key: string): Operation[] {
  return attrs.flatMap((value) => (xdotAttributes(value)[key] as Operation[] | undefined) ?? []);
}

test.each(reference.cases)(
  "xdot1.2 retains the upstream $name dialect",
  async ({ source, output }) => {
    const bytes = await renderGraph(source, "xdot1.2", "dot", {}, settings({}));
    const actual = parseDot(new TextDecoder().decode(bytes));
    const expected = parseDot(output);
    expect(actual).toMatchObject({ id: expected.id, directed: expected.directed });
    const attrs = attributes(actual.statements);
    const upstream = attributes(expected.statements);
    for (const values of [attrs, upstream]) {
      expect(values[0]).toHaveProperty("xdotversion", "1.2");
      const labels = operations(values, "_ldraw_");
      expect(labels.some((operation) => operation.op === "t")).toBe(false);
      expect(
        labels
          .filter((operation) => operation.op === "T" && operation.text !== "")
          .map((operation) => operation.text)
          .sort()
      ).toEqual(
        operations(upstream, "_ldraw_")
          .filter((operation) => operation.op === "T" && operation.text !== "")
          .map((operation) => operation.text)
          .sort()
      );
      for (const operation of operations(values, "_draw_"))
        if (operation.op === "C") expect(operation.grad).toBe("none");
    }
    const edges = actual.statements.filter((statement) => statement.kind === "edge");
    for (const edge of edges) {
      // xdot uses B for unfilled splines; decoded Graphviz JSON uses b.
      expect(operations([edge.attributes], "_draw_")).toContainEqual(
        expect.objectContaining({ op: "b" })
      );
      expect(operations([edge.attributes], "_hdraw_")).toContainEqual(
        expect.objectContaining({ op: "P" })
      );
    }
    if (source.includes("red:blue"))
      expect(operations(attrs, "_draw_")).toContainEqual(
        expect.objectContaining({ op: "C", color: "red" })
      );
    if (source.includes("rounded"))
      for (const values of [attrs, upstream])
        expect(operations(values, "_draw_")).toContainEqual(expect.objectContaining({ op: "B" }));
  }
);

test("xdot keeps its newer font operations alongside xdot1.2", async () => {
  const source = reference.cases[1]!.source;
  const result = parseDot(
    new TextDecoder().decode(await renderGraph(source, "xdot", "dot", {}, settings({})))
  );
  const attrs = attributes(result.statements);
  expect(attrs[0]).toHaveProperty("xdotversion", "1.7");
  expect(operations(attrs, "_ldraw_")).toContainEqual({ op: "t", fontchar: 1 });
});

test.each(["filled", "radial"])("xdot1.2 resolves %s gradients to their first stop", async style => {
  const source = `graph { a [style=${style},fillcolor="red:blue",label=""] }`;
  const result = parseDot(new TextDecoder().decode(await renderGraph(source, "xdot1.2", "dot", {}, settings({}))));
  const colors = operations(attributes(result.statements), "_draw_").filter(operation => operation.op === "C");
  expect(colors).toContainEqual({ op: "C", grad: "none", color: "red" });
  expect(colors.some(operation => String(operation.color).startsWith("url("))).toBe(false);
});
