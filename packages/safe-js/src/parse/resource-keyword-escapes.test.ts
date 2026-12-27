import {expect, it} from "vitest";
import {parseEvalScript, parseSourceModule} from "./parser.js";

const escapedUsing = [String.raw`\u0075sing`, String.raw`u\u0073ing`, String.raw`\u{75}sing`];

it.each(escapedUsing.flatMap(keyword => [
  `${keyword} value = null;`,
  `await ${keyword} value = null;`,
  `for (${keyword} value of []) {}`,
  `for (await ${keyword} value of []) {}`,
  `for await (${keyword} value of []) {}`,
  `for (${keyword} value = null; false;) {}`
]).concat([
  String.raw`\u0061wait using value = null;`,
  String.raw`for (\u0061wait using value of []) {}`
]))("requires literal resource keywords: %s", body => {
  const source = `async function f(){${body}}`;
  expect(() => parseSourceModule(source)).toThrow(SyntaxError);
  expect(() => parseEvalScript(source)).toThrow(SyntaxError);
});

it.each(escapedUsing)("allows escaped using as an identifier: %s", identifier => {
  for (const body of [
    `let ${identifier} = 0; for (${identifier} of []) {}`,
    `using ${identifier} = null;`,
    `await using ${identifier} = null;`
  ]) {
    const source = `async function f(){${body}}`;
    expect(() => parseSourceModule(source)).not.toThrow();
    expect(() => parseEvalScript(source)).not.toThrow();
  }
});
