import { expect, it } from "vitest";
import { collectCanonicalDeclarations, findBundleIssues } from "./bundle-policy.js";
import { canonicalBundleFixture, memLintFs } from "./fixtures.js";

it.each(["index", "stream", "errors", "characters", "source", "frames", "attributes"])("refuses independently bundled XML %s code in a consumer", module => {
  const {manifest, metafile, packed} = canonicalBundleFixture();
  metafile.inputs[`packages/xml-ast/src/${module}.ts`] = {};
  expect(findBundleIssues(manifest, new Set(), metafile, packed)).toContainEqual({external: "poe-code/safe-fs", reason: "duplicate-canonical-runtime"});
});

it("refuses a second packed XML runtime outside the canonical bundle", () => {
  const {manifest, metafile, packed} = canonicalBundleFixture();
  packed.add("dist/types/xml-ast/index.js");
  expect(findBundleIssues(manifest, new Set(), metafile, packed)).toContainEqual({external: "poe-code/safe-fs", reason: "duplicate-packed-runtime"});
});

it.each((["node", "browser"] as const).flatMap(profile =>
  ["index", "characters", "source", "frames", "attributes"].map(module => ({ profile, module }))))("refuses duplicated XML $module code within the $profile canonical graph", ({ profile, module }) => {
  const {manifest, metafile, packed} = canonicalBundleFixture();
  const graph = profile === "node" ? metafile.canonicalBundle : metafile.browserCanonicalBundle;
  const directory = `dist/shared/safe-js/${profile === "browser" ? "browser/" : ""}`;
  graph.metafile.inputs[`packages/xml-ast/src/${module}.ts`] = {};
  for (const filename of [`${directory}safe-fs.js`, `${directory}chunks/fs.js`]) graph.metafile.outputs[filename]!.inputs[`packages/xml-ast/src/${module}.ts`] = {};
  expect(findBundleIssues(manifest, new Set(), metafile, packed)).toContainEqual({external: "poe-code/safe-fs", reason: "duplicate-canonical-runtime"});
});

it("collects emitted XML declarations for canonical closure inspection", async () => {
  const fs = memLintFs({
    "/repo/dist/types/safe-fs/xml.d.ts": 'export * from "../xml-ast/index.js";',
    "/repo/dist/types/xml-ast/index.d.ts": "export declare class XmlLimitError extends SyntaxError { readonly limit: string; }",
    "/repo/dist/types/xml-ast/stream.d.ts": 'import type { XmlElement } from "./index.js";',
    "/repo/dist/types/xml-ast/errors.d.ts": "export declare class XmlLimitError extends SyntaxError {}",
    "/repo/dist/types/xml-ast/characters.d.ts": "export declare function validCharacter(point: number): boolean;",
    "/repo/dist/types/xml-ast/source.d.ts": "export declare class XmlSource {}",
    "/repo/dist/types/xml-ast/frames.d.ts": 'import type { XmlElement } from "./index.js";',
    "/repo/dist/types/xml-ast/attributes.d.ts": "export declare class XmlAttributes {}",
    "/repo/dist/types/xml-ast/unapproved.d.ts": "export {};",
  });
  const result = await collectCanonicalDeclarations("/repo", fs);
  expect(result.canonicalTypes).toEqual({
    "dist/types/safe-fs/xml.d.ts": ["../xml-ast/index.js"],
    "dist/types/xml-ast/index.d.ts": [],
    "dist/types/xml-ast/stream.d.ts": ["./index.js"],
    "dist/types/xml-ast/errors.d.ts": [],
    "dist/types/xml-ast/characters.d.ts": [],
    "dist/types/xml-ast/source.d.ts": [],
    "dist/types/xml-ast/frames.d.ts": ["./index.js"],
    "dist/types/xml-ast/attributes.d.ts": [],
  });
});

it("collects the streaming declaration cycle without admitting unrelated XML modules", async () => {
  const result = await collectCanonicalDeclarations("/repo", memLintFs({
    "/repo/dist/types/xml-ast/index.d.ts": 'export * from "./stream.js";',
    "/repo/dist/types/xml-ast/stream.d.ts": 'import type { XmlElement } from "./index.js"; export declare function parse(): XmlElement;',
    "/repo/dist/types/xml-ast/unapproved.d.ts": "export {};"
  }));
  expect(result.canonicalTypes).toEqual({
    "dist/types/xml-ast/index.d.ts": ["./stream.js"],
    "dist/types/xml-ast/stream.d.ts": ["./index.js"]
  });
});
