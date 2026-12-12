import { expect, it } from "vitest";
import { rewriteModuleSpecifiers } from "./module-specifiers.mjs";

it("rewrites imports in long generated expressions without exhausting the call stack", () => {
  const prefix = 'import "first"; const value = ' + '0 + '.repeat(30000);
  const source = prefix + 'import("second"); export * from "third";';
  const seen: string[] = [];
  const result = rewriteModuleSpecifiers("generated.mjs", source, (specifier: string) => {
    seen.push(specifier);
    return "./" + specifier;
  });
  expect(seen).toEqual(["first", "second", "third"]);
  expect(result).toBe(prefix.replace('"first"', '"./first"') + 'import("./second"); export * from "./third";');
});

it("visits module expressions in source order and leaves ordinary strings alone", () => {
  const source = 'const label = "unchanged"; const values = [require("a"), import("b"), new URL("c", import.meta.url)];';
  const seen: string[] = [];
  const result = rewriteModuleSpecifiers("module.mjs", source, (specifier: string) => {
    seen.push(specifier);
    return "./" + specifier;
  });
  expect(seen).toEqual(["a", "b", "c"]);
  expect(result).toBe('const label = "unchanged"; const values = [require("./a"), import("./b"), new URL("./c", import.meta.url)];');
});

it("rewrites the deferred native addon loaded through a CommonJS createRequire", () => {
  const source = "exports.loadNative = () => require('node:module').createRequire(__filename)('./engine.node');";
  const seen: string[] = [];
  const result = rewriteModuleSpecifiers("native-loader.cjs", source, (specifier: string) => {
    seen.push(specifier);
    return specifier === "./engine.node" ? "./copied/engine.node" : specifier;
  });
  expect(seen).toContain("./engine.node");
  expect(result).toBe('exports.loadNative = () => require(\'node:module\').createRequire(__filename)("./copied/engine.node");');
});

it("rewrites module references without touching ordinary strings", () => {
  const source = 'import { FsError } from "poe-code/safe-fs"; export type F = import("poe-code/safe-js").F; const label = "poe-code/safe-fs"; new URL("poe-code/safe-fs", "https://example.com");';
  const result = rewriteModuleSpecifiers("api.d.ts", source, specifier => specifier.replace("poe-code/", "@poe-platform/"));
  expect(result).toContain('from "@poe-platform/safe-fs"');
  expect(result).toContain('import("@poe-platform/safe-js")');
  expect(result).toContain('label = "poe-code/safe-fs"');
  expect(result).toContain('new URL("poe-code/safe-fs", "https://example.com")');
});

it('rewrites imports in deeply nested generated expressions without consuming the call stack', () => {
  const prefix = 'export const generated = ' + '0 + '.repeat(120000);
  const source = prefix + "import('poe-code/safe-fs');\n";
  expect(rewriteModuleSpecifiers('generated.js', source, specifier => specifier === 'poe-code/safe-fs' ? '@poe-platform/safe-fs' : specifier))
    .toBe(prefix + 'import("@poe-platform/safe-fs");\n');
});
