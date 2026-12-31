import {expect, it} from "vitest";
import {createEvalSource, registerModuleSource} from "./dynamic-source.js";
import {dynamicNodeSources} from "./function-source.js";
import {parseModule} from "./parser.js";

it("registers every statement in an eval source wider than the host argument limit", () => {
  const count = 131072;
  const {node, source} = createEvalSource("{}".repeat(count), {});
  expect(node.body).toHaveLength(count);
  expect(source.nodes.size).toBe(count + 1);
  expect(node.body.every(statement => source.nodes.get(statement.nodeId!) === statement
    && dynamicNodeSources.get(statement) === source)).toBe(true);
  const root = source.nodes.get(0)!;
  expect(root.type).toBe("BlockStatement");
  if (root.type !== "BlockStatement") throw new Error("Missing execution root");
  expect(root.body).toHaveLength(count);
  expect(root.body[0]).toBe(node.body[0]);
  expect(root.body.at(-1)).toBe(node.body.at(-1));
});

it("registers executable nodes without reading source coordinates", () => {
  const node = parseModule("{}");
  const statement = node.body[0];
  Object.defineProperty(statement.span, "start", {get() {throw new Error("Read source coordinates");}});
  const source = registerModuleSource(node, "{}");
  expect(source.nodes.size).toBe(2);
  expect(source.nodes.get(statement.nodeId!)).toBe(statement);
});
