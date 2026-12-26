import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { selectConditionalTarget } from "./package-export-target.mjs";
import { publishedOptions } from "./safe-bash-published.fixture.js";

const root = process.cwd();
const manifest = JSON.parse(readFileSync(path.join(root, "packages/safe-bash/package.json"), "utf8"));
const subpaths = ["search", ...[
  "pandoc", "csvkit", "ssconvert", "metadata", "archive", "table-text", "stream-inspection", "stream-format", "split",
  "time-env", "tree", "file", "grep-aliases", "column", "html-to-markdown", "du", "expr", "apply-patch",
].map(name => `commands/${name}`)];

it.each(subpaths)("publishes a portable bundle for %s", route => {
  const entry = manifest.exports[`./${route}`];
  const target = entry.import.slice(0, -3) + ".browser.js";
  expect(selectConditionalTarget(entry, new Set(["workerd", "browser", "import", "default"]))).toBe(target);
  expect(entry.browser).toBe(target);
  expect(entry.types).toBe(entry.import.slice(0, -3) + ".d.ts");
  expect(existsSync(path.join(root, "packages/safe-bash", target))).toBe(true);
});

it("retains portable contract types and rejects Node-only runtimes", () => {
  for (const route of ["contracts", "contracts/index", "contracts/path"]) {
    const entry = manifest.exports[`./${route}`];
    expect(selectConditionalTarget(entry, new Set(["workerd", "browser", "import", "default"]))).toBe(entry.browser);
    expect(selectConditionalTarget(entry.types, new Set(["workerd", "browser", "default"]))).toBe(entry.types.browser);
    expect(entry.types.browser).not.toContain("node");
  }
  for (const route of ["commands/docx", "commands/python", "commands/python/worker"]) {
    expect(selectConditionalTarget(manifest.exports[`./${route}`], new Set(["workerd", "browser", "import", "default"]))).toBe(manifest.exports[`./${route}`].browser);
  }
  for (const route of ["node", "commands/python/node", "commands/python/docker"]) {
    expect(selectConditionalTarget(manifest.exports[`./${route}`], new Set(["workerd", "browser", "import", "default"]))).toBeNull();
    expect(selectConditionalTarget(manifest.exports[`./${route}`].types, new Set(["workerd", "browser", "default"]))).toBe("./dist/node-unavailable.d.ts");
    expect(manifest.exports[`./${route}`].types.browser).toBe("./dist/node-unavailable.d.ts");
  }
});

it("executes every reported subpath in workerd without nodejs_compat", async () => {
  const { build } = await import("esbuild");
  const { Miniflare } = await import("miniflare");
  const consumer = await build({
    stdin: { contents: `
      import { verifyPortableSubpaths } from './scripts/fixtures/safe-packages-portable-subpaths.mjs';
      export default { async fetch() { await verifyPortableSubpaths(); return new Response('ok'); } };
    `, resolveDir: root },
    ...publishedOptions("workerd"),

  });
  const runtime = new Miniflare({ modules: [...consumer.outputFiles].sort((a, b) => Number(b.path.endsWith("stdin.js")) - Number(a.path.endsWith("stdin.js"))).map(file => file.path.endsWith(".wasm")
      ? { type: "CompiledWasm" as const, path: file.path, contents: file.contents }
      : { type: "ESModule" as const, path: file.path, contents: file.text }),
    modulesRoot: publishedOptions("workerd").outdir, compatibilityDate: "2026-07-01", cf: false });
  try {
    const response = await runtime.dispatchFetch("https://portable.test");
    const body = await response.text();
    expect(response.status, body).toBe(200);
    expect(body).toBe("ok");
  } finally { await runtime.dispose(); }
}, 120_000);

it("resolves portable and Node declarations using TypeScript package conditions", async () => {
  const ts = await import("typescript");
  const { Volume } = await import("memfs");
  const directory = "/consumer/node_modules/@poe-platform/safe-bash";
  const volume = Volume.fromJSON({ [`${directory}/package.json`]: JSON.stringify(manifest) });
  const declarations = ["./dist/node-unavailable.d.ts", "./dist/contracts/index.d.ts", "./dist/contracts/path.d.ts",
    "./dist/contracts/node.d.ts", "./dist/contracts/node-path.d.ts", "./dist/node.d.ts",
    "./dist/commands/python/node.d.ts", "./dist/commands/python/docker.d.ts",
    ...subpaths.map(route => manifest.exports[`./${route}`].types)];
  for (const declaration of declarations) {
    const filename = path.posix.join(directory, declaration);
    volume.mkdirSync(path.posix.dirname(filename), { recursive: true });
    volume.writeFileSync(filename, "export {};\n");
  }
  const host = {
    fileExists: (filename: string) => volume.existsSync(filename),
    readFile: (filename: string) => volume.existsSync(filename) ? volume.readFileSync(filename, "utf8").toString() : undefined,
  };
  for (const condition of ["workerd", "browser", "node"]) {
    for (const route of [...subpaths, "contracts", "contracts/index", "contracts/path", "node", "commands/python/node", "commands/python/docker"]) {
      const types = manifest.exports[`./${route}`].types;
      const expected = typeof types === "string" ? types : selectConditionalTarget(types, new Set([condition, ...(condition === "node" ? [] : ["browser"]), "default"]));
      const result = ts.resolveModuleName(`@poe-platform/safe-bash/${route}`, "/consumer/index.mts", {
        moduleResolution: ts.ModuleResolutionKind.Bundler, customConditions: [condition, ...(condition === "node" ? [] : ["browser"])],
      }, host);
      expect(result.resolvedModule?.resolvedFileName, `${condition}: ${route}`).toBe(path.posix.join(directory, expected));
    }
  }
});
