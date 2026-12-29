import { expect, it } from "vitest";
import { parseEvalScript, parseExecutableModule, parseModule, parseSourceModule } from "./parser.js";

const parsers = [
  { name: "diagnostic", parse: (source: string) => parseModule(source) },
  { name: "executable", parse: (source: string) => parseExecutableModule(source) },
  { name: "compact module", parse: (source: string) =>
    parseSourceModule(source, "try.js", undefined, { compactAst: true }).module },
  { name: "compact script", parse: (source: string) =>
    parseEvalScript(source, {}, undefined, "try.js", { compactAst: true }).node }
];

it.each(parsers.flatMap(parser => [
  { ...parser, syntax: "try blocks", source: "try{".repeat(1024) + "0;" + "}finally{}".repeat(1024) },
  { ...parser, syntax: "catch bodies", source: "try{}catch(error){".repeat(1024) + "0;" + "}".repeat(1024) },
  { ...parser, syntax: "finally bodies", source: "try{}finally{".repeat(1024) + "0;" + "}".repeat(1024) },
  { ...parser, syntax: "mixed try/loop/if blocks", source: "try{while(false)if(true){".repeat(1024) + ";" + "}}catch{}".repeat(1024) }
]))("parses deeply nested $syntax: $name", ({ parse, source }) => {
  expect(() => parse(source)).not.toThrow();
});

it.each([
  "try {}",
  "try ; catch {}",
  "try {} catch ;",
  "try {} finally ;",
  "try {} catch {} catch {}",
  "try {} finally {} catch {}",
  "try {} catch (error) { let error; }",
  "try {} catch ({error}) { var error; }",
  "try {} catch ({error, other: error}) {}",
  "while(false) try {} finally {} break;"
])("preserves try grammar and scope errors: %s", source => {
  expect(() => parseExecutableModule(source)).toThrow();
});

it.each([
  "try {} catch (error) { var error; }",
  "try {} catch (error) { { let error; } }",
  "try {} catch ({error}) {} let error;",
  "try { let value; } catch { let value; } finally { let value; }",
  "outer: while(false) try { continue outer; } catch { break outer; } finally {}",
  "if (false) try {} catch {} else try {} finally {}"
])("preserves valid catch bindings and statement boundaries: %s", source => {
  expect(() => parseExecutableModule(source)).not.toThrow();
});
