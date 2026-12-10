import { expect, it, vi } from "vitest";
import {build} from "esbuild";
import { resolveConsumerGraph } from "./bundle-graph.mjs";
import { canonicalFs } from "../packages/package-lint/src/bundle-policy.js";
vi.mock(
  "../packages/package-lint/dist/bundle-policy.js",
  () => import("../packages/package-lint/src/bundle-policy.js")
);

it("uses the installed SafeFS runtime for every Poe filesystem entrypoint", async () => {
  const { resolveCanonicalFsBuilds } = await import("./bundle-fs.mjs");
  for (const options of Object.values(resolveCanonicalFsBuilds(process.cwd(), { alias: {}, external: [] }))) {
    const result = await build(options);
    expect(Object.keys(result.metafile!.inputs).some(input => input.includes("packages/safe-fs/src/"))).toBe(false);
    const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every(edge => edge.external && edge.path.startsWith("@poe-platform/safe-fs"))).toBe(true);
  }
});

it("ships checksum WASM as a compiled module in the Workerd runtime", async () => {
  const {resolveWorkerdRuntimeBuild} = await import("./bundle-fs.mjs");
  const options = resolveWorkerdRuntimeBuild(process.cwd(), {alias: {}, external: []});
  const result = await build({...options, entryPoints: undefined, outdir: "/memory/runtime",
    stdin: {contents: 'export {sha256} from "safe-bash-checksum-engine/sha256";', resolveDir: process.cwd()}});
  expect(result.outputFiles!.some(file => file.path.endsWith(".wasm"))).toBe(true);
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)
    .some(entry => entry.path.endsWith(".wasm"))).toBe(true);
});

it("builds the explicit workerd runtime separately from Node filesystem publishers", async () => {
  const { resolveWorkerdRuntimeBuild } = await import("./bundle-fs.mjs");
  const options = resolveWorkerdRuntimeBuild("/repo", { alias: { fs: "public-fs" }, external: ["public-fs"] });
  expect(options).toMatchObject({
    entryPoints: { "core.browser": "/repo/packages/safe-js/src/core.ts", workerd: "/repo/packages/safe-js/src/workerd.ts" },
    alias: { fs: "public-fs" }, external: ["public-fs"],
    conditions: ["workerd"], platform: "node", splitting: false,
    write: false, outdir: "/repo/packages/safe-js/dist",
  });
});

it("externalizes canonical routes without flattening core, node or bridge", () => {
  const result = resolveConsumerGraph(
    {
      alias: {
        "@poe-code/safe-fs": "public-safe-fs:@poe-platform/safe-fs",
        "@poe-code/safe-fs/core": "public-safe-fs:@poe-platform/safe-fs/core",
        "@poe-code/safe-fs/node": "/repo/packages/safe-fs/src/node/index.ts",
        "@poe-code/safe-fs/node/filesystem": "/repo/packages/safe-fs/src/node/index.ts",
        other: "/repo/packages/other/src/index.ts"
      },
      external: ["node:*", "jose"]
    },
    canonicalFs
  );
  expect(result.alias).toEqual({
    "@poe-code/safe-fs": "@poe-platform/safe-fs",
    "@poe-code/safe-fs/core": "@poe-platform/safe-fs/core",
    "@poe-code/safe-fs/node": "@poe-platform/safe-fs/node",
    "@poe-code/safe-fs/node/filesystem": "@poe-platform/safe-fs/node/filesystem",
    "@poe-code/safe-fs/runtime-core": "@poe-platform/safe-fs/core",
    "@poe-code/safe-fs/storage": "@poe-platform/safe-fs/core",
    "@poe-code/safe-fs/xml": "@poe-platform/safe-fs/core",
    "@poe-code/xml-ast": "@poe-platform/safe-fs/core",
    "poe-code/safe-fs": "@poe-platform/safe-fs",
    "poe-code/safe-fs/core": "@poe-platform/safe-fs/core",
    "poe-code/safe-fs/node": "@poe-platform/safe-fs/node",
    "poe-code/safe-fs/node/filesystem": "@poe-platform/safe-fs/node/filesystem",
    other: "/repo/packages/other/src/index.ts"
  });
  expect(result.external).toEqual(expect.arrayContaining([
    "node:*",
    "jose",
    "@poe-platform/safe-fs",
    "@poe-platform/safe-fs/core",
    "@poe-platform/safe-fs/node",
    "@poe-platform/safe-fs/node/filesystem"
  ]));
});

it("keeps Node SafeJS and all Node FS roots in one publisher-managed split build", async () => {
  const { resolveCanonicalFsBuilds } = await import("./bundle-fs.mjs");
  const builds = resolveCanonicalFsBuilds(
    "/repo",
    { alias: {}, external: ["node:*"] },
    { index: "/repo/packages/safe-js/src/index.ts" }
  );
  expect(builds.node).toMatchObject({
    write: false,
    splitting: true,
    conditions: ["node"],
    target: "node18.18",
    entryPoints: {
      index: "/repo/packages/safe-js/src/index.ts",
      "safe-fs": "public-safe-fs:@poe-platform/safe-fs",
      "safe-fs-core": "public-safe-fs:@poe-platform/safe-fs/core",
      "safe-fs-node": "public-safe-fs:@poe-platform/safe-fs/node"
    }
  });
  expect(builds.browser).toMatchObject({
    write: false,
    splitting: true,
    conditions: ["browser"],
    platform: "browser",
    external: expect.arrayContaining(["@poe-platform/safe-fs"]),
    outdir: "/repo/dist/shared/safe-js/browser"
  });
  expect(builds.browser.entryPoints).toEqual({
    "safe-fs": "public-safe-fs:@poe-platform/safe-fs",
    "safe-fs-core": "public-safe-fs:@poe-platform/safe-fs/core"
  });
});

it("keeps native loaders and signing dependencies inside public SafeFS", async () => {
  const { resolveCanonicalFsBuilds } = await import("./bundle-fs.mjs");
  const builds = resolveCanonicalFsBuilds("/repo", { alias: {}, external: ["node:*"] });
  for (const options of Object.values(builds)) {
    expect(options.external).toContain("@poe-platform/safe-fs");
    expect(options.external).not.toContain("#safe-fs-native-seek");
  }
});

it("keeps public runtime outputs intact when a private workspace rebuild clears its dist", async () => {
  const { createFsFromVolume, Volume } = await import("memfs");
  const { resolveCanonicalFsBuilds } = await import("./bundle-fs.mjs");
  const { canonicalFsRoutes } = await import("../packages/package-lint/src/bundle-policy.js");
  const builds = resolveCanonicalFsBuilds("/repo", { alias: {}, external: [] }, {
    index: "/repo/packages/safe-js/src/index.ts",
  });
  const volume = Volume.fromJSON({
    "/repo/packages/safe-js/dist/index.js": "workspace output",
    ...Object.fromEntries(Object.values(builds).flatMap(build =>
      Object.keys(build.entryPoints).map(name => [`${build.outdir}/${name}.js`, "public output"])
    )),
  });
  await createFsFromVolume(volume).promises.rm("/repo/packages/safe-js/dist", { recursive: true });
  for (const route of canonicalFsRoutes) {
    for (const runtime of Object.values(route.runtime)) {
      if (runtime) expect(volume.existsSync(`/repo/${runtime}`)).toBe(true);
    }
  }
  expect(volume.existsSync(`${builds.node.outdir}/index.js`)).toBe(true);
});

it("publishes separately built runtimes without pruning live canonical filesystem chunks", async () => {
  const { createFsFromVolume, Volume } = await import("memfs");
  const { publishBundleOutputs } = await import("./publish-bundle.mjs");
  const { resolveCanonicalFsBuilds, resolveWorkerdRuntimeBuild, mergeRuntimeBundleOutputs } = await import("./bundle-fs.mjs");
  const graph = { alias: {}, external: [] };
  const node = { ...resolveCanonicalFsBuilds("/repo", graph, { index: "/repo/packages/safe-js/src/index.ts" }).node, outdir: "/repo/packages/safe-js/dist" };
  const workerd = resolveWorkerdRuntimeBuild("/repo", graph);
  const chunk = "packages/safe-js/dist/chunks/canonical-NEW.js";
  const makeResult = (outputs: Record<string, { entryPoint?: string; imports?: { path: string }[] }>) => ({
    metafile: { inputs: {}, outputs: Object.fromEntries(Object.entries(outputs).map(([name, output]) => [name, { imports: [], ...output }])) },
    outputFiles: Object.keys(outputs).map(filename => ({ path: "/repo/" + filename, contents: new TextEncoder().encode(filename) })),
  });
  const nodeResult = makeResult({
    ...Object.fromEntries(Object.entries(node.entryPoints).map(([name, source]) => [
      `packages/safe-js/dist/${name}.js`, { entryPoint: source.startsWith("public-safe-fs:") ? source : source.slice("/repo/".length), imports: [{ path: chunk }] },
    ])),
    [chunk]: {},
  });
  const workerdResult = makeResult({
    "packages/safe-js/dist/core.browser.js": { entryPoint: "packages/safe-js/src/core.ts" },
    "packages/safe-js/dist/workerd.js": { entryPoint: "packages/safe-js/src/workerd.ts" },
  });
  const volume = Volume.fromJSON({ "/repo/packages/safe-js/dist/chunks/stale.js": "old" });
  await publishBundleOutputs(mergeRuntimeBundleOutputs(nodeResult, workerdResult), {
    outdir: node.outdir,
    entryPoints: [...Object.values(node.entryPoints), ...Object.values(workerd.entryPoints)],
    workingDirectory: "/repo",
  }, createFsFromVolume(volume).promises);
  expect(volume.existsSync("/repo/" + chunk)).toBe(true);
  expect(volume.existsSync("/repo/packages/safe-js/dist/core.browser.js")).toBe(true);
  expect(volume.existsSync("/repo/packages/safe-js/dist/workerd.js")).toBe(true);
  expect(volume.existsSync("/repo/packages/safe-js/dist/safe-fs.js")).toBe(true);
  expect(volume.existsSync("/repo/packages/safe-js/dist/chunks/stale.js")).toBe(false);
});
