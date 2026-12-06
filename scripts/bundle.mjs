import * as esbuild from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile, lstat, realpath } from "node:fs/promises";
import { versionGateSnippet } from "./node-version-gate.mjs";
import { resolveGithubWorkflowAssetCopies } from "./bundle-assets.mjs";
import { assertSafeBundleOutputs, assertSafeOutputDirectory } from "./guard-package-dist.mjs";
import { resolveBundleGraph, resolveConsumerGraph, resolveSharedRuntimeBuilds } from "./bundle-graph.mjs";
import { publishSafeBashRuntime } from "./safe-bash-runtime.mjs";
import { publishBundleOutputs } from "./publish-bundle.mjs";
import { collectPackageFiles, findBundleIssues, canonicalFs, canonicalFsRoutes, collectCanonicalDeclarations, collectCanonicalNativeAssets } from "../packages/package-lint/dist/bundle-policy.js";
import { publishDeclarations } from "./publish-declarations.mjs";
import { resolveCanonicalFsBuilds, resolveWorkerdRuntimeBuild } from "./bundle-fs.mjs";
import { readBuiltNativeAssets, copyNativeAssets } from "../packages/safe-fs/scripts/native-assets.mjs";
import { resolveBrowserShellBuild, resolvePortableBufferBuild, publishDocumentConverterLicenses } from "./bundle-safe-bash.mjs";
import { resolveSpreadsheetSdkBuilds } from "./bundle-spreadsheets.mjs";
import { publishRootImagePackage } from "./bundle-image.mjs";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, "..");

await assertSafeBundleOutputs(rootDir);

// Read every workspace package.json once, then compute the shared esbuild
// graph (source aliases + externals) from the bundle-graph helper.
const packagesDir = path.join(rootDir, "packages");
const workspaceDirs = await readdir(packagesDir, { withFileTypes: true });
const packageJsons = [];
for (const dir of workspaceDirs.filter((d) => d.isDirectory())) {
  let pkgContents;
  try {
    pkgContents = await readFile(path.join(packagesDir, dir.name, "package.json"), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") continue;
    throw error;
  }
  const pkg = JSON.parse(pkgContents);
  packageJsons.push({ dir: dir.name, pkg });
}

const workspaceGraph = await resolveBundleGraph(rootDir, packageJsons);
const sharedWorkspaces = packageJsons.filter(({ pkg }) => pkg.poeCode?.bundle?.sharedRuntime === true)
  .map(({ dir, pkg }) => ({ directory: path.join(packagesDir, dir), outdir: path.join(rootDir, "dist/shared", dir), pkg }));
const {
  alias: workspaceAliases,
  external: externalDeps,
  plugins: sharedRuntimePlugins = [],
  workspacePackageNames
} = { ...resolveConsumerGraph(workspaceGraph, canonicalFs, sharedWorkspaces), workspacePackageNames: workspaceGraph.workspacePackageNames };
// Source aliases must follow the consumer's export conditions as well. Node
// aliases bypass package exports and otherwise pull desktop OAuth into Workers.
const portableWorkspaceGraph = await resolveBundleGraph(rootDir, packageJsons, undefined, ["workerd", "browser"]);
const portableConsumerGraph = resolveConsumerGraph(portableWorkspaceGraph, canonicalFs, sharedWorkspaces);
const consumerBuildOptions = {
  alias: workspaceAliases,
  external: externalDeps,
  absWorkingDir: rootDir,
  metafile: true,
  plugins: sharedRuntimePlugins
};
const consumerBuilds = [];
for (const options of resolveSharedRuntimeBuilds(workspaceGraph, canonicalFs, sharedWorkspaces)) {
  consumerBuilds.push(await esbuild.build(options));
}


// Root package.json is reused below to verify external imports are declared.
const packageJson = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
const nativeAssets = await readBuiltNativeAssets({ rootDir });
const canonicalBuilds = {};
for (const [profile, options] of Object.entries(resolveCanonicalFsBuilds(rootDir, workspaceGraph, {
  index: path.join(rootDir, "packages/safe-js/src/index.ts"),
  core: path.join(rootDir, "packages/safe-js/src/core.ts"),
  cli: path.join(rootDir, "packages/safe-js/src/cli.ts"),
}, nativeAssets.registry))) {
  const result = await esbuild.build(options);
  await publishBundleOutputs(result, { outdir: options.outdir, entryPoints: Object.values(options.entryPoints), workingDirectory: rootDir });
  canonicalBuilds[profile] = { entryPoints: Object.values(options.entryPoints).map(filename => path.relative(rootDir, filename).split(path.sep).join("/")), metafile: result.metafile };
}
await copyNativeAssets({ rootDir, outDir: path.join(rootDir, "dist/shared/safe-js") });
const workerdOptions = resolveWorkerdRuntimeBuild(rootDir, portableConsumerGraph);
const workerdResult = await esbuild.build(workerdOptions);
await publishBundleOutputs(workerdResult, {
  outdir: workerdOptions.outdir,
  entryPoints: Object.values(workerdOptions.entryPoints),
  workingDirectory: rootDir
});
consumerBuilds.push(workerdResult);


// Plugin to strip shebangs from source files
const stripShebangPlugin = {
  name: "strip-shebang",
  setup(build) {
    build.onLoad({ filter: /\.ts$/ }, async (args) => {
      let contents = await readFile(args.path, "utf8");
      if (contents.startsWith("#!")) {
        contents = contents.slice(contents.indexOf("\n") + 1);
      }
      return { contents, loader: "ts" };
    });
  }
};

function isProviderSourceFile(filename) {
  if (!filename.endsWith(".ts")) {
    return false;
  }
  if (filename.endsWith(".d.ts")) {
    return false;
  }
  if (filename.endsWith(".test.ts")) {
    return false;
  }
  if (
    filename === "index.ts" ||
    filename === "create-provider.ts" ||
    filename === "spawn-options.ts"
  ) {
    return false;
  }
  return true;
}

async function getProviderEntryPoints(root) {
  const providersDir = path.join(root, "src", "providers");
  const entries = await readdir(providersDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!isProviderSourceFile(entry.name)) continue;
    files.push(path.join(providersDir, entry.name));
  }
  return {
    entryPoints: files,
    sourceNames: new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name))
  };
}

const mainEntryPoints = ["index", "cli-entry", "safe-bash", "safe-bash-shell", "safe-bash-registry", "safe-bash-full", "safe-bash-worker-entry", "safe-bash-media", "media", "remote-execution", "media-server", "remote-execution-server"]
  .map(entry => path.join(rootDir, `src/${entry}.ts`));
const mainBuild = await esbuild.build({
  entryPoints: mainEntryPoints,
  bundle: true,
  platform: "node",
  target: "node18",
  format: "esm",
  outdir: path.join(rootDir, "dist"),
  splitting: true,
  write: false,
  ...consumerBuildOptions,
  banner: undefined,
  sourcemap: true,
  plugins: [...consumerBuildOptions.plugins, stripShebangPlugin],
  loader: { ".md": "text", ".mustache": "text", ".log": "text" },
  metafile: true
});

await publishBundleOutputs(mainBuild, {
  outdir: path.join(rootDir, "dist"),
  entryPoints: mainEntryPoints,
  workingDirectory: rootDir
});
consumerBuilds.push(mainBuild);
const browserShellOptions = resolveBrowserShellBuild(rootDir);
browserShellOptions.plugins.unshift(...sharedRuntimePlugins);
browserShellOptions.alias = { ...portableConsumerGraph.alias, ...browserShellOptions.alias };
browserShellOptions.external = [...new Set([...browserShellOptions.external, ...canonicalFsRoutes.map(route => route.specifier)])];
const browserShellBuild = await esbuild.build(browserShellOptions);
await publishBundleOutputs(browserShellBuild, {
  outdir: browserShellOptions.outdir, entryPoints: Object.values(browserShellOptions.entryPoints), workingDirectory: rootDir,
});
consumerBuilds.push(browserShellBuild);
await publishDocumentConverterLicenses(rootDir);
const portableBufferOptions = resolvePortableBufferBuild(rootDir);
const portableBufferBuild = await esbuild.build(portableBufferOptions);
await publishBundleOutputs(portableBufferBuild, {
  outdir: portableBufferOptions.outdir, entryPoints: Object.values(portableBufferOptions.entryPoints), workingDirectory: rootDir,
});
consumerBuilds.push(portableBufferBuild);

for (const platform of ["node", "browser"]) {
  consumerBuilds.push(
    await esbuild.build({
      entryPoints: [path.join(rootDir, "src/agent.ts")],
      bundle: true,
      platform,
      target: platform === "node" ? "node18" : "es2022",
      conditions: platform === "browser" ? ["workerd", "browser"] : ["node"],
      format: "esm",
      outfile: path.join(rootDir, "dist", platform === "node" ? "agent.js" : "agent.browser.js"),
      ...consumerBuildOptions,
      ...(platform === "browser" ? {
        alias: portableConsumerGraph.alias
      } : {}),
      sourcemap: true,
      plugins: [...consumerBuildOptions.plugins, stripShebangPlugin],
      loader: { ".md": "text", ".mustache": "text", ".log": "text", ".wasm": "copy" }
    })
  );
}

consumerBuilds.push(
  await esbuild.build({
    entryPoints: [path.join(rootDir, "src/credentials.ts")],
    bundle: true,
    platform: "node",
    target: "node18",
    format: "esm",
    outfile: path.join(rootDir, "dist/credentials.js"),
    ...consumerBuildOptions,
    sourcemap: true,
    plugins: [...consumerBuildOptions.plugins, stripShebangPlugin]
  })
);

for (const entryPoint of ["config", "config-testing"]) {
  consumerBuilds.push(
    await esbuild.build({
      entryPoints: [path.join(rootDir, `src/${entryPoint}.ts`)],
      bundle: true,
      platform: "node",
      target: "node18",
      format: "esm",
      outfile: path.join(rootDir, `dist/${entryPoint}.js`),
      ...consumerBuildOptions,
      sourcemap: true,
      plugins: [...consumerBuildOptions.plugins, stripShebangPlugin]
    })
  );
}

consumerBuilds.push(
  await esbuild.build({
    entryPoints: [path.join(rootDir, "src/skills.ts")],
    bundle: true,
    platform: "node",
    target: "node18",
    format: "esm",
    outfile: path.join(rootDir, "dist/skills.js"),
    ...consumerBuildOptions,
    sourcemap: true,
    plugins: [...consumerBuildOptions.plugins, stripShebangPlugin],
    loader: { ".md": "text", ".mustache": "text", ".log": "text" }
  })
);

const { entryPoints: providerEntryPoints, sourceNames: providerSourceNames } = await getProviderEntryPoints(rootDir);
if (providerEntryPoints.length > 0) {
  consumerBuilds.push(
    await esbuild.build({
      entryPoints: providerEntryPoints,
      bundle: true,
      platform: "node",
      target: "node18",
      format: "esm",
      outdir: path.join(rootDir, "dist", "providers"),
      entryNames: "[name]",
      ...consumerBuildOptions,
      banner: undefined,
      sourcemap: true,
      plugins: [...consumerBuildOptions.plugins, stripShebangPlugin],
      loader: { ".md": "text", ".mustache": "text", ".log": "text" }
    })
  );
}

// Publish host and Worker memory bundles without overwriting the workspace's
// condition-aware TypeScript output.
for (const platform of ["node", "browser"]) {
  consumerBuilds.push(
    await esbuild.build({
      entryPoints: [path.join(rootDir, "packages/memory/src/index.ts")],
      bundle: true,
      platform,
      target: platform === "node" ? "node18" : "es2022",
      conditions: platform === "browser" ? ["workerd", "browser"] : ["node"],
      format: "esm",
      outfile: path.join(rootDir, "dist", platform === "node" ? "memory.js" : "memory.browser.js"),
      ...consumerBuildOptions,
      ...(platform === "browser" ? { alias: portableConsumerGraph.alias } : {}),
      sourcemap: true,
      plugins: [...consumerBuildOptions.plugins, stripShebangPlugin]
    })
  );
}

for (const options of resolveSpreadsheetSdkBuilds(rootDir, consumerBuildOptions, packageJson)) {
  consumerBuilds.push(await esbuild.build(options));
}
await publishRootImagePackage(rootDir);

// The superintendent MCP entry is shipped as a root bin, so inline its
// private workspace dependencies instead of requiring them from the install.
consumerBuilds.push(
  await esbuild.build({
    entryPoints: [path.join(rootDir, "packages/superintendent/src/mcp.ts")],
    bundle: true,
    platform: "node",
    target: "node18",
    format: "esm",
    outfile: path.join(rootDir, "packages/superintendent/dist/mcp.js"),
    ...consumerBuildOptions,
    sourcemap: true,
    plugins: [...consumerBuildOptions.plugins, stripShebangPlugin],
    loader: { ".md": "text", ".mustache": "text", ".log": "text" },
    banner: { js: "#!/usr/bin/env node" }
  })
);

for (const { entryPoint, outfile } of [
  {
    entryPoint: "packages/tiny-oauth-test-server/src/cli.ts",
    outfile: "packages/tiny-oauth-test-server/dist/cli.js"
  },
  {
    entryPoint: "packages/tiny-stdio-mcp-test-server/src/cli.ts",
    outfile: "packages/tiny-stdio-mcp-test-server/dist/cli.js"
  }
]) {
  consumerBuilds.push(
    await esbuild.build({
      entryPoints: [path.join(rootDir, entryPoint)],
      bundle: true,
      platform: "node",
      target: "node18",
      format: "esm",
      outfile: path.join(rootDir, outfile),
      ...consumerBuildOptions,
      sourcemap: false,
      plugins: [...consumerBuildOptions.plugins, stripShebangPlugin],
      loader: { ".json": "json" },
      banner: { js: "#!/usr/bin/env node" }
    })
  );
}

await publishDeclarations(rootDir, packageJson, packageJsons);

// Generate a CJS entry point with a Node.js version gate.
// Written in ES5 syntax so even ancient Node versions parse it and
// print a friendly error instead of crashing on modern syntax.
const wrapperPath = path.join(rootDir, "dist/bin.cjs");
const wrapper = [
  "#!/usr/bin/env node",
  versionGateSnippet("poe-code"),
  'import("./cli-entry.js").then(function (m) { m.main(); }).catch(function (err) { console.error(err); process.exit(1); });',
  ""
].join("\n");
await writeFile(wrapperPath, wrapper, { encoding: "utf8" });

const pipelineTemplateDir = path.join(rootDir, "dist", "templates", "pipeline");
const skillTemplateDir = path.join(rootDir, "dist", "templates", "skill");
const distDir = path.join(rootDir, "dist");
const binDir = path.join(distDir, "bin");
await Promise.all([
  mkdir(binDir, { recursive: true }),
  mkdir(pipelineTemplateDir, { recursive: true }),
  mkdir(skillTemplateDir, { recursive: true })
]);
await Promise.all([
  copyFile(
    path.join(rootDir, "src", "templates", "pipeline", "SKILL_plan.md"),
    path.join(pipelineTemplateDir, "SKILL_plan.md")
  ),
  copyFile(
    path.join(rootDir, "src", "templates", "pipeline", "steps.yaml.mustache"),
    path.join(pipelineTemplateDir, "steps.yaml.mustache")
  ),
  copyFile(
    path.join(rootDir, "packages", "poe-agent", "src", "SYSTEM_PROMPT.md"),
    path.join(distDir, "SYSTEM_PROMPT.md")
  ),
  copyFile(
    path.join(rootDir, "packages", "agent-skill-config", "src", "templates", "poe-generate.md"),
    path.join(skillTemplateDir, "poe-generate.md")
  ),
  copyFile(
    path.join(rootDir, "packages", "agent-skill-config", "src", "templates", "terminal-pilot.md"),
    path.join(skillTemplateDir, "terminal-pilot.md")
  )
]);

await Promise.all(
  resolveGithubWorkflowAssetCopies(rootDir).map(async ({ sourceDir, targetDir, extension }) => {
    await mkdir(targetDir, { recursive: true });
    const files = (await readdir(sourceDir)).filter((file) => file.endsWith(extension));
    await Promise.all(
      files.map((file) => copyFile(path.join(sourceDir, file), path.join(targetDir, file)))
    );
  })
);

const metafile = {
  inputs: Object.assign({}, ...consumerBuilds.map(result => result.metafile.inputs)),
  outputs: Object.assign({}, ...consumerBuilds.map(result => result.metafile.outputs)),
  canonicalBundle: canonicalBuilds.node,
  browserCanonicalBundle: canonicalBuilds.browser,
  ...await collectCanonicalDeclarations(rootDir, { readdir: directory => readdir(directory, { withFileTypes: true }), readFile: filename => readFile(filename, "utf8") }),
  ...await collectCanonicalNativeAssets(rootDir, { readdir: directory => readdir(directory, { withFileTypes: true }), readFile: filename => readFile(filename, "utf8"), readBytes: filename => readFile(filename), lstat, realpath }),
};
const packedFiles = await collectPackageFiles(rootDir, packageJson.files, {
  readdir: (directory) => readdir(directory, { withFileTypes: true }),
  stat
});
const issues = findBundleIssues(packageJson, workspacePackageNames, metafile, packedFiles);
if (issues.length)
  throw new Error(
    `Bundle publication policy failed:\n${issues.map((issue) => `${issue.external}: ${issue.reason}`).join("\n")}`
  );
const providerOutputDirectory = path.join(rootDir, "dist", "providers");
await assertSafeOutputDirectory(rootDir, providerOutputDirectory);
const providerOutputs = await readdir(providerOutputDirectory, { withFileTypes: true }).catch(error => {
  if (error.code !== "ENOENT") throw error;
  return [];
});
for (const entry of providerOutputs) {
  const suffix = [".d.ts.map", ".js.map", ".d.ts", ".js"].find(extension => entry.name.endsWith(extension));
  if (entry.isFile() && suffix && !providerSourceNames.has(`${entry.name.slice(0, -suffix.length)}.ts`)) {
    await rm(path.join(providerOutputDirectory, entry.name));
  }
}
await writeFile(path.join(rootDir, "dist/metafile.json"), JSON.stringify(metafile));

await publishSafeBashRuntime(rootDir, await collectPackageFiles(rootDir, packageJson.files, {
  readdir: (directory) => readdir(directory, { withFileTypes: true }),
  stat
}));

console.log("Bundle complete: dist/index.js + dist/bin.cjs");
