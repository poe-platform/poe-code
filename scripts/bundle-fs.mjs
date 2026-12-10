import path from "node:path";
import {
  canonicalFsProfiles,
  canonicalFsRoutes,
  canonicalFs,
  publicFsSpecifier
} from "../packages/package-lint/dist/bundle-policy.js";
import { resolveConsumerGraph } from "./bundle-graph.mjs";

export function mergeRuntimeBundleOutputs(node, workerd) {
  return {
    outputFiles: [...node.outputFiles, ...workerd.outputFiles],
    metafile: {
      inputs: { ...node.metafile.inputs, ...workerd.metafile.inputs },
      outputs: { ...node.metafile.outputs, ...workerd.metafile.outputs }
    }
  };
}

export function resolveWorkerdRuntimeBuild(rootDir, graph) {
  return {
    loader: { ".wasm": "copy" },
    absWorkingDir: rootDir,
    entryPoints: {
      "core.browser": path.join(rootDir, "packages/safe-js/src/core.ts"),
      workerd: path.join(rootDir, "packages/safe-js/src/workerd.ts")
    },
    alias: {
      ...graph.alias,
      "safe-bash-command-mcp": path.join(rootDir, "packages/safe-bash-command-mcp/src/index.browser.ts"),
      "auth-store": path.join(rootDir, "packages/auth-store/src/index.browser.ts"),
      "mcp-oauth": path.join(rootDir, "packages/mcp-oauth/src/index.browser.ts"),
      "tiny-mcp-client": path.join(rootDir, "packages/tiny-mcp-client/src/index.browser.ts"),
      "terminal-name": path.join(rootDir, "packages/terminal-name/src/index.workerd.ts")
    },
    external: graph.external,
    bundle: true,
    splitting: false,
    platform: "node",
    conditions: ["workerd"],
    target: "es2022",
    format: "esm",
    outdir: path.join(rootDir, "packages/safe-js/dist"),
    sourcemap: true,
    metafile: true,
    write: false
  };
}

export function resolveCanonicalFsBuilds(rootDir, graph, nodeEntries = {}) {
  const consumer = resolveConsumerGraph(graph, canonicalFs);
  return Object.fromEntries(
    Object.entries(canonicalFsProfiles).map(([profile, settings]) => {
      const entryPoints = profile === "node" ? { ...nodeEntries } : {};
      for (const route of canonicalFsRoutes) {
        const runtime = route.runtime[profile];
        if (runtime === null) continue;
        entryPoints[path.basename(runtime, ".js")] = "public-safe-fs:" + publicFsSpecifier(route.specifier);
      }
      return [
        profile,
        {
          absWorkingDir: rootDir,
          entryPoints,
          alias: consumer.alias,
          plugins: [{ name: "public-safe-fs", setup(build) {
            build.onResolve({ filter: /^public-safe-fs:/ }, args => ({ path: args.path.slice("public-safe-fs:".length), namespace: "public-safe-fs" }));
            build.onLoad({ filter: /.*/, namespace: "public-safe-fs" }, args => ({ contents: `export * from ${JSON.stringify(args.path)};`, loader: "js" }));
          } }],
          bundle: true,
          splitting: true,
          platform: profile,
          conditions: [profile],
          target: profile === "node" ? "node18.18" : "es2022",
          format: "esm",
          outdir: path.join(rootDir, settings.outdir),
          chunkNames: "chunks/[name]-[hash]",
          external: consumer.external,
          sourcemap: true,
          metafile: true,
          write: false
        }
      ];
    })
  );
}
