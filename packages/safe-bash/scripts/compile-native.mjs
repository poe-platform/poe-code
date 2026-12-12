import assert from "node:assert/strict";
import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, parse, relative, resolve, sep } from "node:path";
import { API } from "@typescript/native/unstable/sync";

const require = createRequire(import.meta.url);
const compiler = join(dirname(require.resolve("@typescript/native/package.json")), "bin/tsc");

// The native API discovers the program through the admitted filesystem. Only
// the CLI can emit a complete program, so give it those same immutable bytes.
// Discovery does not typecheck; the CLI checks and emits once.
export function compileNative({ root, configName, configuration, host, checkCancellation, fileSystem = fs, invoke = spawnSync }) {
  const configPath = join(root, configName);
  const files = new Map();
  const api = new API({
    fs: {
      readFile(filename) {
        checkCancellation();
        if (filename === configPath) return JSON.stringify(configuration);
        const text = host.readFile(filename);
        if (text !== undefined) files.set(filename, text);
        return text ?? null;
      },
      fileExists: filename => filename === configPath || host.fileExists(filename),
      directoryExists: host.directoryExists,
      getAccessibleEntries: host.getAccessibleEntries,
      realpath: host.realpath,
    },
  });
  let sourceNames, discoveryDiagnostics;
  try {
    const snapshot = api.updateSnapshot({ openProjects: [configPath] });
    try {
      const project = snapshot.getProject(configPath);
      assert.ok(project, "Native compiler must load the selected project");
      sourceNames = [...project.program.getSourceFileNames()];
      // Closing the emit configuration removes its type/library directives.
      // Retain discovery errors before that rewrite can hide missing inputs.
      discoveryDiagnostics = [
        ...project.program.getConfigFileParsingDiagnostics(),
        ...project.program.getProgramDiagnostics(),
      ];
      for (const filename of sourceNames) {
        if (!files.has(filename)) {
          const text = host.readFile(filename);
          assert.notEqual(text, undefined, "Native source must be admitted: " + filename);
          files.set(filename, text);
        }
      }
    } finally { snapshot.dispose(); }
  } finally { api.close(); }
  checkCancellation();
  if (discoveryDiagnostics.length) return {
    status: 1,
    diagnostics: discoveryDiagnostics.map(diagnostic =>
      `${diagnostic.fileName ? diagnostic.fileName + ": " : ""}error TS${diagnostic.code}: ${diagnostic.text}\n`).join(""),
    sources: sourceNames.map(filename => ({ filename, text: files.get(filename) })),
    emitted: [],
  };
  const output = join(root, "out");
  fileSystem.mkdirSync(output, { recursive: true });
  const staging = fileSystem.mkdtempSync(join(output, "native-compiler-"));
  const volume = parse(root).root;
  const staged = filename => {
    assert.equal(parse(filename).root, volume, "Compiler inputs must share a filesystem volume");
    return join(staging, relative(volume, filename));
  };
  try {
    for (const [filename, text] of files) {
      const target = staged(filename);
      fileSystem.mkdirSync(dirname(target), { recursive: true });
      fileSystem.writeFileSync(target, text);
    }
    const config = structuredClone(configuration);
    // Relative paths retain their meaning in the mirrored directory tree.
    for (const [name, value] of Object.entries(config.compilerOptions)) {
      if (typeof value === "string" && value.startsWith(volume)) config.compilerOptions[name] = staged(value);
      else if (Array.isArray(value)) config.compilerOptions[name] = value.map(item => typeof item === "string" && item.startsWith(volume) ? staged(item) : item);
    }
    for (const [name, targets] of Object.entries(config.compilerOptions.paths ?? {})) {
      config.compilerOptions.paths[name] = targets.map(target => target.startsWith(volume) ? staged(target) : target);
    }
    // The API already found the complete program, including default libraries
    // and type directives. Do not let emit add files from the ambient checkout.
    config.files = sourceNames.map(staged);
    config.compilerOptions.noResolve = true;
    config.compilerOptions.noLib = true;
    delete config.compilerOptions.lib;
    config.compilerOptions.types = [];
    config.compilerOptions.listEmittedFiles = true;
    config.compilerOptions.pretty = false;
    const stagedConfig = staged(configPath);
    fileSystem.mkdirSync(dirname(stagedConfig), { recursive: true });
    fileSystem.writeFileSync(stagedConfig, JSON.stringify(config));
    checkCancellation();
    const result = invoke(process.execPath, [compiler, "-p", stagedConfig], {
      cwd: staged(root), encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    });
    checkCancellation();
    if (result.error) throw result.error;
    assert.equal(result.signal, null, "Native compiler must finish normally");
    assert.ok(Number.isInteger(result.status), "Native compiler must report an exit status");
    const emitted = [];
    const diagnostics = [];
    for (const line of result.stdout.split("\n")) {
      if (line.startsWith("TSFILE: ")) {
        const filename = resolve(staged(root), line.slice(8).trimEnd());
        assert.ok(filename.startsWith(staging + sep), "Native output must remain in its staging directory");
        emitted.push({ filename: join(volume, relative(staging, filename)), text: fileSystem.readFileSync(filename, "utf8") });
      } else if (line) diagnostics.push(line.split(staging + sep).join(volume));
    }
    if (result.stderr) diagnostics.push(result.stderr.split(staging + sep).join(volume));
    return {
      status: result.status,
      diagnostics: diagnostics.length ? diagnostics.join("\n") + "\n" : "",
      sources: sourceNames.map(filename => ({ filename, text: files.get(filename) })),
      emitted,
    };
  } finally { fileSystem.rmSync(staging, { recursive: true, force: true }); }
}
