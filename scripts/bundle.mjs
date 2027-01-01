import * as esbuild from "esbuild";
import path from "node:path";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { resolveGithubWorkflowAssetCopies } from "./bundle-assets.mjs";
import { versionGateSnippet } from "./node-version-gate.mjs";
import { assertSafeBundleOutputs, assertSafeOutputDirectory } from "./guard-package-dist.mjs";
import { resolveBundleGraph, resolveConsumerGraph, resolveSharedRuntimeBuilds, resolveBundleWorkspaceBuilds, pinInstalledDependencies } from "./bundle-graph.mjs";
import { buildWorkspaces, createWorkspaceBuildPlan, selectBuildStages } from "./build-workspaces.mjs";
import { publishBundleOutputs } from "./publish-bundle.mjs";
import { collectPackageFiles, findBundleIssues, canonicalFs, collectCanonicalDeclarations } from "../packages/package-lint/dist/bundle-policy.js";
import { publishDeclarations } from "./publish-declarations.mjs";
import { resolveCanonicalFsBuilds } from "./bundle-fs.mjs";
import { publishedExportFiles } from "./published-package-exports.mjs";
import { selectConditionalTarget } from "./package-export-target.mjs";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, "..");

await assertSafeBundleOutputs(rootDir);

const packageJson = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
// Only declared workspaces belong to the root source graph. Independent packages
// are installed dependencies, even though their source directories remain here.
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
  if (packageJson.workspaces.includes("packages/*") || packageJson.workspaces.includes("packages/" + dir.name))
    packageJsons.push({ dir: dir.name, pkg });
}

const workspaceGraph = await resolveBundleGraph(rootDir, packageJsons);
const sharedWorkspaces = packageJsons.filter(({ pkg }) => pkg.poeCode?.bundle?.sharedRuntime === true)
  .map(({ dir, pkg }) => ({ directory: path.join(packagesDir, dir), outdir: path.join(rootDir, "dist/shared", dir), pkg,
    ...(pkg.name === "safe-bash-contracts" ? { specifier: "@poe-platform/safe-bash/contracts" } : {}),
  }));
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
// Poe Code uses token counting only; the full entry eagerly loads a 12 MB corpus.
workspaceAliases.tokenfill = path.join(rootDir, "packages/tokenfill/src/tokenizer.ts");
workspaceAliases["safe-bash-command-rg"] = "#poe-code-search";
portableConsumerGraph.alias["safe-bash-command-rg"] = "#poe-code-search";
const installedExports = [];
for (const directory of workspaceDirs.filter(directory => directory.isDirectory() && !packageJsons.some(pkg => pkg.dir === directory.name))) {
  const prefix = "./dist/types/" + directory.name + "/";
  if (!JSON.stringify(packageJson.exports).includes(prefix)) continue;
  const source = JSON.parse(await readFile(path.join(packagesDir, directory.name, "package.json"), "utf8"));
  const name = directory.name === "safe-fs" ? "@poe-platform/safe-fs" : source.name;
  const installed = path.join(rootDir, "node_modules", name);
  const pkg = JSON.parse(await readFile(path.join(installed, "package.json"), "utf8"));
  const files = (await readdir(path.join(installed, "dist"), { recursive: true })).map(filename => "./dist/" + filename.split(path.sep).join("/"));
  const declarations = Object.fromEntries(await Promise.all(files.filter(filename => filename.endsWith(".d.ts"))
    .map(async filename => [filename, await readFile(path.join(installed, filename), "utf8")])));
  installedExports.push({ dir: directory.name, name: directory.name === "safe-bash-contracts" ? "@poe-platform/safe-bash/contracts" : name, pkg, files, declarations });
}
const forwarders = publishedExportFiles(packageJson, installedExports);

// Forwarded public packages keep their own runtime and conditional exports.
const inlinedDependencies = packageJson.bundleDependencies.filter(name => !installedExports.some(owner => owner.name === name));

const consumerBuildOptions = {
  alias: workspaceAliases,
  external: [...externalDeps.filter(name => name !== "safe-bash-command-rg" && !inlinedDependencies.includes(name)), "#poe-code-search"],
  absWorkingDir: rootDir,
  metafile: true,
  minify: true,
  keepNames: true,
  plugins: [...sharedRuntimePlugins, pinInstalledDependencies(rootDir, inlinedDependencies)]
};
const consumerBuilds = [];
// Search keeps one portable runtime; unused shell engines stay out of the package.
// Use rg's selected runtime pins throughout the bundle, as in its owning build.
const searchManifestPath = path.join(rootDir, "node_modules/safe-bash-command-rg/package.json");
const searchManifest = JSON.parse(await readFile(searchManifestPath, "utf8"));
const searchRequire = createRequire(searchManifestPath);
const searchAliases = { ...workspaceAliases };
for (const name of Object.keys(searchManifest.dependencies).filter(name => name.startsWith("safe-bash-"))) {
  const directory = searchRequire.resolve.paths(name).map(parent => path.join(parent, name))
    .find(directory => existsSync(path.join(directory, "package.json")));
  const manifest = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
  for (const [key, target] of Object.entries(manifest.exports)) {
    const entry = selectConditionalTarget(target, new Set(["workerd", "browser", "import", "default"]));
    if (typeof entry === "string") searchAliases[name + (key === "." ? "" : key.slice(1))] = path.join(directory, entry);
  }
  if (name === "safe-bash-regex-engine") {
    await mkdir(path.join(rootDir, "dist/shared"), { recursive: true });
    await copyFile(path.join(directory, "UNICODE-LICENSE.txt"), path.join(rootDir, "dist/shared/search-UNICODE-LICENSE.txt"));
  }
}
consumerBuilds.push(await esbuild.build({
  entryPoints: [path.join(rootDir, "node_modules/safe-bash-command-rg/dist/index.js")],
  bundle: true, platform: "neutral", mainFields: ["module", "main"],
  format: "esm", target: "es2022", minify: true, keepNames: true,
  alias: searchAliases, external: [canonicalFs.specifier],
  absWorkingDir: rootDir, metafile: true,
  outfile: path.join(rootDir, packageJson.imports["#poe-code-search"])
}));
for (const workspace of sharedWorkspaces.filter(workspace => workspace.specifier)) {
  await mkdir(workspace.outdir, { recursive: true });
  for (const target of Object.values(workspace.pkg.exports)) {
    const entry = target.import.slice("./dist/".length, -3);
    await writeFile(path.join(workspace.outdir, entry + ".js"), `export * from ${JSON.stringify(workspace.specifier + "/" + entry)};\n`);
  }
}
for (const options of resolveSharedRuntimeBuilds(workspaceGraph, canonicalFs, sharedWorkspaces)) {
  consumerBuilds.push(await esbuild.build(options));
}


const canonicalBuilds = {};
for (const [profile, options] of Object.entries(resolveCanonicalFsBuilds(rootDir, workspaceGraph))) {
  const result = await esbuild.build(options);
  await publishBundleOutputs(result, { outdir: options.outdir, entryPoints: Object.values(options.entryPoints), workingDirectory: rootDir });
  canonicalBuilds[profile] = { entryPoints: Object.values(result.metafile.outputs).flatMap(output => output.entryPoint ? [output.entryPoint] : []), metafile: result.metafile };
}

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

const { entryPoints: providerEntryPoints, sourceNames: providerSourceNames } = await getProviderEntryPoints(rootDir);
const mainEntryPoints = {
  "safe-bash/falstad": "packages/safe-bash-command-falstad/src/index.ts",
  ...Object.fromEntries([
    "index", "cli-entry", "cli/poe-agent-main", "remote-execution", "remote-execution-server",
    "agent", "credentials", "config", "config-testing", "skills"
  ].map(entry => [entry, path.join(rootDir, `src/${entry}.ts`)])),
  memory: path.join(rootDir, "packages/memory/src/index.ts"),
  "superintendent-mcp": path.join(rootDir, "packages/superintendent/src/mcp.ts"),
  ...Object.fromEntries(providerEntryPoints.map(entry => ["providers/" + path.basename(entry, ".ts"), entry]))
};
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
  entryPoints: Object.values(mainEntryPoints),
  workingDirectory: rootDir
});
consumerBuilds.push(mainBuild);
// Browser entry points share portable code without bringing Node modules into Workers.
const browserEntryPoints = {
  "safe-bash/falstad/browser": "packages/safe-bash-command-falstad/src/browser.ts",
  "agent.browser": path.join(rootDir, "src/agent.ts"),
  "memory.browser": path.join(rootDir, "packages/memory/src/index.ts")
};
const browserBuild = await esbuild.build({
  entryPoints: browserEntryPoints,
  bundle: true,
  platform: "browser",
  target: "es2022",
  conditions: ["workerd", "browser"],
  format: "esm",
  outdir: path.join(rootDir, "dist"),
  chunkNames: "browser/[name]-[hash]",
  splitting: true,
  write: false,
  ...consumerBuildOptions,
  alias: portableConsumerGraph.alias,
  sourcemap: true,
  plugins: [...consumerBuildOptions.plugins, stripShebangPlugin],
  loader: { ".md": "text", ".mustache": "text", ".log": "text", ".wasm": "copy" }
});
await publishBundleOutputs(browserBuild, {
  outdir: path.join(rootDir, "dist"),
  entryPoints: Object.values(browserEntryPoints),
  workingDirectory: rootDir
});
consumerBuilds.push(browserBuild);

const buildPlan = createWorkspaceBuildPlan(rootDir);
const prepared = new Set(selectBuildStages(buildPlan, buildPlan.rootDependencies).stages.map(stage => stage.name));
for (const name of resolveBundleWorkspaceBuilds(rootDir, packageJsons, consumerBuilds.map(build => build.metafile))) {
  if (prepared.has(name)) continue;
  await buildWorkspaces(rootDir, { workspace: name });
  for (const stage of selectBuildStages(buildPlan, [name]).stages) prepared.add(stage.name);
}

for (const [filename, contents] of forwarders) {
  if (filename.endsWith(".d.ts")) continue;
  const target = path.join(rootDir, filename);
  await assertSafeOutputDirectory(rootDir, target);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents);
}
await publishDeclarations(rootDir, packageJson, packageJsons, { forwarders });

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
    path.join(rootDir, "node_modules", "@poe-code", "agent-skill-config", "dist", "templates", "poe-generate.md"),
    path.join(skillTemplateDir, "poe-generate.md")
  ),
  copyFile(
    path.join(rootDir, "node_modules", "@poe-code", "agent-skill-config", "dist", "templates", "terminal-pilot.md"),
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
  inlinedDependencies,
  inputs: Object.assign({}, ...consumerBuilds.map(result => result.metafile.inputs)),
  outputs: Object.assign({}, ...consumerBuilds.map(result => result.metafile.outputs)),
  canonicalBundle: canonicalBuilds.node,
  browserCanonicalBundle: canonicalBuilds.browser,
  ...await collectCanonicalDeclarations(rootDir, { readdir: directory => readdir(directory, { withFileTypes: true }), readFile: filename => readFile(filename, "utf8") }),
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

console.log("Bundle complete: dist/index.js + dist/bin.cjs");
