import { expect, it } from "vitest";
import { parseEvalScript, parseExecutableModule, parseModule, parseSourceModule } from "./parser.js";

const parsers = [
  { name: "diagnostic", parse: (source: string) => parseModule(source) },
  { name: "executable", parse: (source: string) => parseExecutableModule(source) },
  { name: "compact module", parse: (source: string) =>
    parseSourceModule(source, "labels.js", undefined, { compactAst: true }).module },
  { name: "compact script", parse: (source: string) =>
    parseEvalScript(source, {}, undefined, "labels.js", { compactAst: true }).node }
];

it.each(parsers.flatMap(parser => [
  { ...parser, syntax: "block", source: Array.from({ length: 1024 }, (_, i) => `L${i}:{`).join("") + "break L0;" + "}".repeat(1024) },
  { ...parser, syntax: "loop", source: Array.from({ length: 1024 }, (_, i) => `L${i}:for(;;)`).join("") + "continue L0;" },
  { ...parser, syntax: "label chain", source: Array.from({ length: 2048 }, (_, i) => `L${i}:`).join("") + "while(false){break L0;}" }
]))("parses deeply nested labeled $syntax statements: $name", ({ parse, source }) => {
  expect(() => parse(source)).not.toThrow();
});
