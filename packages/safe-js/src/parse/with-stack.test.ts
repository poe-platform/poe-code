import { expect, it } from "vitest";
import { parseDynamicFunction, parseEvalScript } from "./parser.js";

const parsers = [
  ...(["normal", "async", "generator", "async-generator"] as const).map(kind => ({
    name: kind, parse: (source: string) => parseDynamicFunction(kind, "", source)
  })),
  ...[false, true].map(compactAst => ({
    name: compactAst ? "compact script" : "script",
    parse: (source: string) => parseEvalScript(source, { strict: false }, undefined, "with.js", { compactAst })
  }))
];

it.each(parsers.flatMap(parser => [
  { ...parser, syntax: "with", source: "with({})".repeat(1024) + ";" },
  { ...parser, syntax: "labeled with", source: Array.from({ length: 1024 }, (_, i) => `L${i}:with({})`).join("") + "break L0;" },
  { ...parser, syntax: "mixed", source: "with({})if(true){for(;;)".repeat(512) + "break;" + "}".repeat(512) }
]))("parses deeply nested $syntax statements: $name", ({ parse, source }) => {
  expect(() => parse(source)).not.toThrow();
});
