import { expect, it } from "vitest";
import { build } from "esbuild";
import {runInThisContext} from "node:vm";
import {createRequire} from "node:module";
import { packageRoot, publishedOptions } from "./safe-bash-published.fixture.js";

it("shares Python failure identity with its published executor entry", async () => {
  const consumer = await build({ ...publishedOptions(), platform: "node", format: "cjs",
    stdin: { resolveDir: packageRoot, contents: `
      import { PythonFailure } from "@poe-platform/safe-bash/commands/python";
      import { PythonFailure as ExecutorFailure } from "safe-bash-command-python/executor";
      export const failure = new ExecutorFailure("deadline");
      export const recognized = failure instanceof PythonFailure;` } });
  const module = {exports: {} as {recognized: boolean; failure: {category: string; message: string}}};
  runInThisContext(`(function(require,module,exports){${consumer.outputFiles![0]!.text}})`)(createRequire(import.meta.url), module, module.exports);
  const output = module.exports;
  expect(output.recognized).toBe(true);
  expect(output.failure.category).toBe("deadline");
  expect(output.failure.message).toContain("host deadline");
});

it("tree-shakes unused published OCR imports without a native or model payload", async () => {
  const result = await build({ ...publishedOptions("node"), platform: "node", external: ["*.node"],
    stdin: { contents: 'import { recognize } from "@poe-platform/tesseract"; export const answer = 42;', resolveDir: packageRoot } });
  expect(result.outputFiles![0]!.text).not.toContain("tesseract");
  expect(result.outputFiles![0]!.text).not.toContain("traineddata");
  expect(result.outputFiles![0]!.text.length).toBeLessThan(100);
});

it.each(["shell", "core"])("provides composable public %s without optional command engines", async route => {
  const result = await build({ ...publishedOptions(),
    stdin: { contents: `export { Shell, CommandRegistry, createCommandArguments } from "@poe-platform/safe-bash/${route}";`, resolveDir: packageRoot } });
  const inputs = Object.values(result.metafile!.outputs).flatMap(output => Object.entries(output.inputs)
    .filter(([, input]) => input.bytesInOutput > 0).map(([filename]) => filename));
  const forbidden = ["tesseract", "ocrmypdf", "pdf-ast", "spreadsheet", "ssconvert", "ffmpeg", "git-rust", "wasm.generated", "/commands/python/", "/commands/llm/"];
  expect(inputs.filter(input => forbidden.some(name => input.includes(name)))).toEqual([]);
  expect(result.outputFiles![0]!.text).toContain("class");
});
