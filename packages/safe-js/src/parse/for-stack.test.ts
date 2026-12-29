import { expect, it } from "vitest";
import { parseEvalScript, parseExecutableModule, parseModule, parseSourceModule } from "./parser.js";

const parsers = [
  { name: "diagnostic", parse: (source: string) => parseModule(source) },
  { name: "executable", parse: (source: string) => parseExecutableModule(source) },
  { name: "compact module", parse: (source: string) =>
    parseSourceModule(source, "for.js", undefined, { compactAst: true }).module },
  { name: "compact script", parse: (source: string) =>
    parseEvalScript(source, {}, undefined, "for.js", { compactAst: true }).node }
];

it.each(parsers.flatMap(parser => [
  { ...parser, syntax: "classic", source: "for(;;)".repeat(1024) + ";" },
  { ...parser, syntax: "for in", source: "for(const x in {})".repeat(512) + ";" },
  { ...parser, syntax: "for of", source: "for(const x of [])".repeat(512) + ";" },
  { ...parser, syntax: "for await", source: "async function f(){" + "for await(const x of [])".repeat(512) + ";}" },
  { ...parser, syntax: "mixed statements", source: "if(true){for(;;)try{while(false)".repeat(512) + ";" + "}finally{}}".repeat(512) }
]))("parses deeply nested for $syntax: $name", ({ parse, source }) => {
  expect(() => parse(source)).not.toThrow();
});
