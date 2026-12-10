import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { selectConditionalTarget } from "../../../scripts/package-export-target.mjs";
import { loadBoundaries } from "./integration-inputs.mjs";
import { assertAdmittedInputPath, assertLiteralInputPath, readRegularInput } from "./typecheck-integration-inputs.mjs";
import { currentProfile } from "../tests/plugins/stream-five-public/current-profile.mjs";

export const historicalTypeModelDefinitions = Object.freeze([
  {
    path: "scripts/historical-type-models/gnu-oracle.d.mts.fixture",
    bytes: 229,
    sha256: "eb7edfd43ad49520012a43d27449005c4282e2f9b0b224f87827643ac640e06c",
    provenance: {
      commit: "4d4f5ca2338cc0020dd17bf2d6b3627c6bbeb78f",
      path: "tests/commands/diff-patch-stress/gnu-target/oracle.ts",
      blob: "ffc3617ce5d95d980144df0aa170726908ca684d",
      sha256: "ad9920197aa38291dfff5d04170c5e1b87cd225bf590c8073a8ebba8c68181cc",
      lastRetiredBlob: "d51b79cf421f48858a818abb9925fdf0f1191b95",
      lastRetiredSha256: "f5b758e894e3c867a39740d73f1fac06d9d76f40bcf716a1f59331aa24805095",
      scope: "shared one-argument caller slice, not the full last-retired API",
    },
    absentPaths: [
      "tests/commands/diff-patch-stress/gnu-target/oracle.ts",
      "tests/commands/diff-patch-stress/gnu-target/oracle.js",
      "tests/commands/diff-patch-stress/gnu-target/oracle.d.ts",
      "scripts/historical-type-models/gnu-oracle.d.mts",
    ],
    callers: [
      { path: "tests/commands/diff-patch-stress/emptyfile-delta/native.ts", bytes: 4509, sha256: "1ff5846fcbda25d94007d8f1cbbd54a1743864311664cc12b7e6fd926867e5a4", specifier: "../gnu-target/oracle.js" },
      { path: "tests/commands/diff-patch-stress/gnu-revised-acceptance/capture.ts", bytes: 2329, sha256: "603b54d264f79d7ea10a535b40c7cacce83b851b729250f3031c126140f9ac0e", specifier: "../gnu-target/oracle.js" },
      {
        path: "tests/commands/diff-patch-stress/gnu-revised-acceptance/lab.ts", bytes: 5448,
        sha256: "a62e60c75c7fe51acfc4f830c95e2656ca0cbe93b60d66e6c4ce7e9fa6085fdf", specifier: "../gnu-target/oracle.js",
        previousCaller: Object.freeze({ bytes: 5223, sha256: "e4d6ae1d40e98f47ddf56b38dab81e21521e39241b48e11b549079483ea24a43" }),
        review: "Current caller explicitly rejects character and unsupported namespace entries; retired oracle import and one-argument call shape are unchanged.",
      },
      { path: "tests/commands/diff-patch-stress/gnu-safety-strip-followup/capture.ts", bytes: 994, sha256: "0421e4f097441dd90df439528c39283e7a32bd046c71baa6b7bac64ebb142878", specifier: "../gnu-target/oracle.js" },
    ],
  },
  {
    path: "scripts/historical-type-models/native-delivery.d.mts.fixture",
    bytes: 1013,
    sha256: "a8d2bc1b767cd3b31ba1514c29c799dd7b3828dfe03f1886399d0762d2416b84",
    provenance: {
      commit: "fa4c80035848ce5eab1efe3ae47862eac03ae7c9",
      path: "tests/stress/harness-timing-20260827/native-delivery.ts",
      blob: "100db5ba504bcd9f75db882f7022ef1f95955067",
      sha256: "3e415abe8d16c9e42037fa16793632c9ea23feb199580c5e6837cb9d886f1bb4",
      bytes: 8550,
      lastRetiredBlob: "100db5ba504bcd9f75db882f7022ef1f95955067",
      lastRetiredSha256: "3e415abe8d16c9e42037fa16793632c9ea23feb199580c5e6837cb9d886f1bb4",
      scope: "NativeOptions, NativeEvidence, TimingEvent, NativeHarnessError, nativeDelivery only",
    },
    absentPaths: [
      "tests/stress/harness-timing-20260827/native-delivery.ts",
      "tests/stress/harness-timing-20260827/native-delivery.js",
      "tests/stress/harness-timing-20260827/native-delivery.d.ts",
      "scripts/historical-type-models/native-delivery.d.mts",
    ],
    callers: [
      { path: "tests/stress/harness-timing-20260827/native-baseline.ts", bytes: 803, sha256: "5ce78d4e29132b26c53391845ac76e7532129e58f1ebea122af1c540709b5520", specifier: "./native-delivery.js" },
      { path: "tests/stress/harness-timing-20260827/negative-controls.ts", bytes: 6156, sha256: "aa1824f5d9da016b7f77d2dfedaf14e5cc8fdb649ee26817cb2f129fe3fe6b85", specifier: "./native-delivery.js" },
    ],
  },
].map(definition => Object.freeze({
  ...definition,
  retirement: "94cf8b10de0189255be6a8e3ebdf8d3d448a6809",
  provenance: Object.freeze(definition.provenance),
  absentPaths: Object.freeze(definition.absentPaths),
  callers: Object.freeze(definition.callers.map(caller => Object.freeze(caller))),
})));

export const historicalMemoryTypeModelDefinition = Object.freeze({
  path: "scripts/historical-type-models/memory-filesystem.d.mts.fixture",
  bytes: 3789,
  sha256: "145bfd20db3d222130c65299d12a5784980dc1daed6b0ec9c7a350ae00532cc6",
  caller: "tests/commands/diff-patch-stress/gnu-revised-acceptance/lab.ts",
  specifier: "../../../../src/fs/memory/index.js",
  resolvedPath: "src/fs/memory/index.ts",
  absentPaths: Object.freeze([
    "scripts/historical-type-models/memory-filesystem.d.mts",
    "scripts/historical-type-models/memory-filesystem.mts",
    "scripts/historical-type-models/memory-filesystem.mjs",
  ]),
});

export const historicalPruningTypeModelDefinition = Object.freeze({
  "path": "scripts/historical-type-models/pruning-root.d.mts.fixture",
  "bytes": 1102,
  "sha256": "f887abec1225a4dfb6bd5d011df3e6718b725246cd7443b400cf7b875afead71",
  "originalHarnessSha256": "732f2187542b6ff5cf157b2f9ee63ca56e48e656cfe9115e5293c0f1e5177c7b",
  "qualification": "Compile-only retired facade API. Imported harness bytes already differ from the original seal; no original-evidence or current-runtime qualification.",
  "inputs": [
    {
      "path": "tests/commands/diff-patch-stress/pruning-adversarial/harness.ts",
      "imports": [
        { "specifier": "../../../../src/index.js", "resolvedPath": "src/index.ts" },
        { "specifier": "../../../../src/fs/real/index.js", "resolvedPath": "src/fs/real/index.ts" }
      ],
      "bytes": 11349,
      "sha256": "ccf98d2edf1079a6eb8f272b2d45349fb4a18ddfc8aca816b5d57e07a95a894d"
    },
    {
      "path": "tests/commands/diff-patch-stress/pruning-adversarial/pruning.acceptance.ts",
      "specifier": "../../../../src/index.js",
      "bytes": 19143,
      "sha256": "8356af070de69ed3c87cdf400a936192171cfb53b928ccacb5de7983092148f4"
    },
    {
      "path": "tests/commands/diff-patch-stress/gnu-revised-acceptance/lab.ts",
      "bytes": 5448,
      "sha256": "a62e60c75c7fe51acfc4f830c95e2656ca0cbe93b60d66e6c4ce7e9fa6085fdf",
      "imports": [
    {
      "specifier": "../safety/helpers.js",
      "resolvedPath": "tests/commands/diff-patch-stress/safety/helpers.ts"
    }
  ]
},
    {
      "path": "tests/commands/diff-patch-stress/pruning-adversarial/run.ts",
      "bytes": 4957,
      "sha256": "415af2fc6e4adb7bddd2400c727b77e418390ff9fc43bcef6e168a48b3c2c6ab"
    }
  ]
});

export const historicalWebDavTypeModelDefinition = Object.freeze({
  "path": "scripts/historical-type-models/webdav-filesystem.d.mts.fixture",
  "bytes": 146,
  "sha256": "d848b6231341ef8d18a376d620bb59a22a9c89c6a92afbeadb8305a3543d2276",
  "qualification": "Compile-only historical public filesystem type import; no runtime qualification.",
  "inputs": [
    {
      "path": "tests/fs/webdav/directory-access-independent-20260828/typed-inputs.ts",
      "bytes": 2352,
      "sha256": "ed7561849eb048fafabba46fb80201fd006be5fb62a442f307e69c1812700614",
      "specifier": "virtual-bash"
    }
  ]
});

export const historicalPruningConsumerTypeModelDefinition = Object.freeze({
  path: "scripts/historical-type-models/pruning-consumer.d.mts.fixture",
  bytes: 1106,
  sha256: "eb852f182cee988db4e825374da24dc88246e3f2229a4cc644c40b5d6fa3b701",
  originalHarnessSha256: "2a60f66ed9684b715ed3b9bccbc88566853f0a89fb238dc0a732c1dff12594a2",
  qualification: "Compile-only retired pruning internals. Imported consumer bytes already differ from the original seal; no original-evidence or current-runtime qualification.",
  inputs: [
    {
      path: "tests/commands/diff-patch/pruning-consumer/consumer.acceptance.ts",
      bytes: 15656,
      sha256: "1f18dcb881fbcbd23807e7e8815510fcbf66ad2a68a58b363ab91b9c7ab90dcb",
      imports: [
        { specifier: "../../../../src/commands/diff-patch/shared.js", resolvedPath: "src/commands/diff-patch/shared.ts" },
        { specifier: "../../../../src/commands/diff-patch/patch-gnu-paths.js", resolvedPath: "src/commands/diff-patch/patch-gnu-paths.ts" },
        { specifier: "../../../../src/fs/memory/index.js", resolvedPath: "src/fs/memory/index.ts" },
        { specifier: "../helpers.js", resolvedPath: "tests/commands/diff-patch/helpers.ts" },
        { specifier: "@poe-code/safe-fs/runtime-core", resolvedPath: "../safe-fs/src/runtime-core.ts", additionalResolvedPaths: ["../safe-fs/dist/runtime-core.d.ts"] },
      ],
    },
    {
      path: "tests/commands/diff-patch-stress/gnu-target-classification/probe.ts",
      bytes: 21907,
      sha256: "8bc4c13bc1fc064e27bcecae616bfbdaa84c0c0a279ccaf7d35ee96e03acf0de",
      qualification: "Frozen b92841a8 native comparison driver; REPORT.md and evidence.test.ts preserve its historical calibration. Compile-only current pathname import slice, no runtime qualification.",
      imports: [
        { specifier: "../../../../src/fs/memory/index.js", resolvedPath: "src/fs/memory/index.ts" },
        { specifier: "../formats/helpers.js", resolvedPath: "tests/commands/diff-patch-stress/formats/helpers.ts" },
      ],
    },
    {
      path: "tests/commands/diff-patch/pruning-consumer/run.mjs",
      bytes: 3831,
      sha256: "060212b2fe6bb63cc65eb84d0e1012c459ff0126fd38afd1e204af476f6ed741",
    },
  ],
});

export const historicalFacadeTypeModelDefinition = Object.freeze({
  path: "scripts/historical-type-models/facade-root.d.mts.fixture",
  bytes: 342,
  sha256: "bc84a9505f5afdffa911be87991287847930cddd749bbbaed9dee3cc060ab402",
  qualification: "Compile-only pathname API for dated network source-gated drivers, the source-pinned jq legacy proof and retired du old-stat type input. Imported bytes include earlier migrations; no original-evidence or current-runtime qualification.",
  inputs: [
  {
    "path": "tests/commands/network-stress/product.ts",
    "bytes": 11942,
    "sha256": "e0872ca2b2ad4112ac3ed1b31fe0aa405d373040dfc79979bf4b7cba675ea7d0",
    "imports": [
      {
        "specifier": "@poe-code/safe-fs/runtime-core",
        "resolvedPath": "../safe-fs/src/runtime-core.ts",
        "additionalResolvedPaths": [
          "../safe-fs/dist/runtime-core.d.ts"
        ]
      }
    ]
  },
  {
    "path": "tests/commands/network-stress/retry-lifecycle.ts",
    "bytes": 9700,
    "sha256": "dd243687ac26571b08a83dcc1810af9ef13085ec9bae414d68b6032ce37a8573",
    "imports": [
      {
        "specifier": "@poe-code/safe-fs/runtime-core",
        "resolvedPath": "../safe-fs/src/runtime-core.ts",
        "additionalResolvedPaths": [
          "../safe-fs/dist/runtime-core.d.ts"
        ]
      },
      {
        "specifier": "../../../src/index.js",
        "resolvedPath": "src/index.ts"
      }
    ]
  },
  {
    "path": "tests/commands/network-stress/retry-lifecycle-v2.ts",
    "bytes": 9841,
    "sha256": "08bffb1817d56c08d45beb03e6994c681b861243267d05886162fd237970a818",
    "imports": [
      {
        "specifier": "@poe-code/safe-fs/runtime-core",
        "resolvedPath": "../safe-fs/src/runtime-core.ts",
        "additionalResolvedPaths": [
          "../safe-fs/dist/runtime-core.d.ts"
        ]
      },
      {
        "specifier": "../../../src/index.js",
        "resolvedPath": "src/index.ts"
      }
    ]
  },
  {
    "path": "tests/commands/network-stress/supplement.ts",
    "bytes": 14274,
    "sha256": "1270ae3db6c79e5521d8999e7f9121aaa15e98bcabe29a4810b988e52822401e",
    "imports": [
      {
        "specifier": "@poe-code/safe-fs/runtime-core",
        "resolvedPath": "../safe-fs/src/runtime-core.ts",
        "additionalResolvedPaths": [
          "../safe-fs/dist/runtime-core.d.ts"
        ]
      },
      {
        "specifier": "../../../src/index.js",
        "resolvedPath": "src/index.ts",
        "occurrences": 2
      }
    ]
  },
  {
    "path": "tests/commands/network-stress/final-verification/independent.ts",
    "bytes": 10473,
    "sha256": "c03f1a8d6be62fbaa4938c0a8b2cb4f1814177411f441e6dc7d5782421e40604",
    "imports": [
      {
        "specifier": "../../../../src/index.js",
        "resolvedPath": "src/index.ts"
      }
    ]
  },
  {
    "path": "tests/commands/structured-stress/jq-42-independent-review/legacy-proof.ts",
    "bytes": 10750,
    "sha256": "7cb519fcca94f648e6073b0dc2a2105739bd7e15f0d31864fa777c5951c329b6",
    "imports": [
      {
        "specifier": "../../../../src/index.js",
        "resolvedPath": "src/index.ts"
      }
    ]
  },
  {
    "path": "tests/commands/du/independent/typed-oldstats.ts",
    "bytes": 190,
    "sha256": "e39bdbfa472c67dca513252fe855b3a8d6e444ee4bdecf8e7a101e8cd0df2338",
    "imports": [
      {
        "specifier": "@poe-code/safe-fs/runtime-core",
        "resolvedPath": "../safe-fs/src/runtime-core.ts",
        "additionalResolvedPaths": [
          "../safe-fs/dist/runtime-core.d.ts"
        ]
      }
    ]
  }
],
});

function assertAbsentInput(root, path, fileSystem, boundaries) {
  assertAdmittedInputPath(path, boundaries);
  let directory = root;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    if (!fileSystem.readdirSync(directory).includes(part)) return;
    assert.notEqual(index, parts.length - 1, `historical runtime/model path must remain absent: ${path}`);
    directory = join(directory, part);
    assert.ok(fileSystem.lstatSync(directory).isDirectory(), `historical path ancestor must be a regular directory: ${path}`);
  }
}

function readBoundInput(root, input, fileSystem, boundaries) {
  const bytes = readRegularInput(root, input.path, input.bytes, fileSystem, boundaries);
  assert.equal(bytes.length, input.bytes, `historical input size changed: ${input.path}`);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), input.sha256, `historical input hash changed: ${input.path}`);
  return bytes.toString("utf8");
}

export function admitHistoricalTypeModels(root, fileSystem = fs, boundaries = loadBoundaries(root, fileSystem)) {
  root = resolve(root);
  const callers = new Map();
  const models = new Map();
  for (const definition of historicalTypeModelDefinitions) {
    for (const path of definition.absentPaths) assertAbsentInput(root, path, fileSystem, boundaries);
    const modelFileName = join(root, definition.path.slice(0, -".fixture".length));
    models.set(modelFileName, readBoundInput(root, definition, fileSystem, boundaries));
    for (const caller of definition.callers) {
      const path = join(root, caller.path);
      const text = readBoundInput(root, caller, fileSystem, boundaries);
      const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
      assert.equal(source.statements.filter(statement => ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === caller.specifier).length, 1, `historical import edge changed: ${caller.path}`);
      callers.set(path, Object.freeze({ text, specifier: caller.specifier, modelFileName }));
    }
  }
  const definition = historicalMemoryTypeModelDefinition;
  for (const path of definition.absentPaths) assertAbsentInput(root, path, fileSystem, boundaries);
  const modelFileName = join(root, definition.path.slice(0, -".fixture".length));
  models.set(modelFileName, readBoundInput(root, definition, fileSystem, boundaries));
  const callerPath = join(root, definition.caller);
  const caller = callers.get(callerPath);
  assert.ok(caller, "raw-memory model requires an authenticated historical caller");
  const source = ts.createSourceFile(callerPath, caller.text, ts.ScriptTarget.Latest, true);
  assert.equal(source.statements.filter(statement => ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === definition.specifier).length, 1, `historical memory import edge changed: ${definition.caller}`);
  callers.set(callerPath, Object.freeze({ ...caller, memory: Object.freeze({
    specifier: definition.specifier, resolvedPath: join(root, definition.resolvedPath), modelFileName,
  }) }));
  return { callers, models };
}

export function createHistoricalCompilerHost(options, admission, baseHost = ts.createCompilerHost(options)) {
  const resolutionCaches = new WeakMap();
  const resolutionHost = { ...baseHost };
  for (const method of ["fileExists", "directoryExists"]) {
    if (typeof baseHost[method] !== "function") continue;
    const probes = new Map();
    resolutionHost[method] = filename => {
      if (!probes.has(filename)) probes.set(filename, baseHost[method](filename));
      return probes.get(filename);
    };
  }
  const host = {
    ...baseHost,
    getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile) {
      const text = admission.callers.get(fileName)?.text ?? admission.models.get(fileName);
      const source = text === undefined
        ? baseHost.getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile)
        : ts.createSourceFile(fileName, text, languageVersion, true);
      for (const reference of source?.referencedFiles ?? []) {
        assert.ok(!admission.models.has(resolve(dirname(fileName), reference.fileName.split("\\").join("/"))), `historical model cannot be referenced directly: ${fileName}`);
      }
      return source;
    },
    resolveModuleNameLiterals(literals, containingFile, redirectedReference, compilerOptions, containingSourceFile) {
      return literals.map(literal => {
        const admitted = admission.callers.get(containingFile);
        const caller = admitted?.imports?.get(literal.text) ?? admitted;
        // Historical callers retain fresh resolution probes before model admission.
        let cache;
        if (!caller) {
          cache = resolutionCaches.get(compilerOptions);
          if (!cache) {
            cache = ts.createModuleResolutionCache(host.getCurrentDirectory(), path => host.getCanonicalFileName(path), compilerOptions);
            resolutionCaches.set(compilerOptions, cache);
          }
        }
        // Authenticated declaration models may share another admitted declaration.
        if (admission.models.has(containingFile) && literal.text.startsWith(".") && literal.text.endsWith(".mjs")) {
          const model = resolve(dirname(containingFile), literal.text.slice(0, -4) + ".d.mts");
          assert.ok(admission.models.has(model), `historical model dependency must be admitted: ${containingFile} -> ${literal.text}`);
          return { resolvedModule: { resolvedFileName: model, extension: ts.Extension.Dmts, isExternalLibraryImport: false } };
        }
        const resolution = ts.resolveModuleName(literal.text, containingFile, compilerOptions, caller ? baseHost : resolutionHost, cache, redirectedReference, ts.getModeForUsageLocation(containingSourceFile, literal, compilerOptions));
        if (caller?.memory && literal.text === caller.memory.specifier) {
          assert.equal(containingSourceFile.text, caller.text, `historical compiler caller changed: ${containingFile}`);
          assert.equal(resolution.resolvedModule?.resolvedFileName, caller.memory.resolvedPath, `historical memory import must retain its current resolution: ${containingFile}`);
          return { resolvedModule: { resolvedFileName: caller.memory.modelFileName, extension: ts.Extension.Dmts, isExternalLibraryImport: false } };
        }
        if (!caller || literal.text !== caller.specifier) return resolution;
        assert.equal(containingSourceFile.text, caller.text, `historical compiler caller changed: ${containingFile}`);
        if (caller.resolvedPaths) assert.ok(caller.resolvedPaths.includes(resolution.resolvedModule?.resolvedFileName), `historical import resolution changed: ${containingFile}`);
        else assert.equal(resolution.resolvedModule, undefined, `retired historical import must remain unresolved: ${containingFile}`);
        return { resolvedModule: { resolvedFileName: caller.modelFileName, extension: ts.Extension.Dmts, isExternalLibraryImport: false } };
      });
    },
  };
  return host;
}

const buildFirstConfig = "tests/commands/table-text-stress/shared-stdin-review/tsconfig.consumer.json";

export function checkHistoricalSources(root, { fileSystem = fs, system = ts.sys, baseHost, boundaries = loadBoundaries(root, fileSystem), config = "tsconfig.json", incrementalFile, sourceDependencies = false } = {}) {
  root = resolve(root);
  assert.ok(["tsconfig.json", buildFirstConfig].includes(config), "historical checker requires an exact maintained configuration");
  const admission = admitHistoricalTypeModels(root, fileSystem, boundaries);
  const configPath = join(root, config);
  const configText = readRegularInput(root, config, 100000, fileSystem, boundaries).toString("utf8");
  const configDiagnostics = [];
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, { noEmit: true }, {
    ...system,
    readFile: path => path === configPath ? configText : system.readFile(path),
    onUnRecoverableConfigFileDiagnostic: diagnostic => configDiagnostics.push(diagnostic),
  });
  if (!parsed) return { status: 1, diagnostics: configDiagnostics };
  assert.equal(parsed.options.strict, true, "historical source typecheck requires existing strict configuration");
  for (const definition of [historicalPruningTypeModelDefinition, historicalWebDavTypeModelDefinition, historicalPruningConsumerTypeModelDefinition, historicalFacadeTypeModelDefinition]) {
    if (!definition.inputs.some(input => parsed.fileNames.includes(join(root, input.path)))) continue;
    const modelFileName = join(root, definition.path.slice(0, -".fixture".length));
    for (const extension of [".d.mts", ".mts", ".mjs"]) assertAbsentInput(root, definition.path.replace(".d.mts.fixture", extension), fileSystem, boundaries);
    admission.models.set(modelFileName, readBoundInput(root, definition, fileSystem, boundaries));
    for (const input of definition.inputs) {
      const text = readBoundInput(root, input, fileSystem, boundaries);
      const edges = input.imports ?? (input.specifier ? [{ specifier: input.specifier, resolvedPath: "src/index.ts" }] : []);
      if (!edges.length) continue;
      const source = ts.createSourceFile(input.path, text, ts.ScriptTarget.Latest, true);
      const imports = new Map();
      for (const { specifier, resolvedPath, additionalResolvedPaths = [], occurrences = 1 } of edges) {
        let count = 0;
        const inspect = node => {
          const literal = ts.isImportDeclaration(node) ? node.moduleSpecifier
            : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0]
            : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined;
          if (literal && ts.isStringLiteral(literal) && literal.text === specifier) count++;
          ts.forEachChild(node, inspect);
        };
        inspect(source);
        assert.equal(count, occurrences, `historical import edge changed: ${input.path}`);
        const resolvedPaths = [resolvedPath, ...additionalResolvedPaths].map(path => resolve(root, path));
        if (specifier === "virtual-bash") resolvedPaths.push(join(root, "dist/index.d.ts"));
        imports.set(specifier, { text, specifier, modelFileName, resolvedPaths });
      }
      const previous = admission.callers.get(join(root, input.path));
      admission.callers.set(join(root, input.path), { ...previous, text, imports: new Map([...(previous?.imports ?? []), ...imports]) });
    }
  }
  for (const path of parsed.fileNames) assert.ok(!admission.models.has(resolve(path)), `historical model cannot be a source root: ${path}`);
  const engineIndex = [resolve(root, "../safe-js/dist/index.d.ts")];
  const engineCore = [resolve(root, "../safe-js/dist/core.d.ts")];
  const engineAliases = {
    "poe-code/safe-js": engineIndex,
    "poe-code/safejs": engineIndex,
    "poe-code/safe-js/core": engineCore,
    "poe-code/safejs/core": engineCore,
    "@poe-code/safe-js": engineIndex,
  };
  const metadata = JSON.parse(readRegularInput(root, "package.json", 300000, fileSystem, boundaries).toString("utf8"));
  const privateWorkspaces = sourceDependencies ? [] : Object.keys(metadata.poeCode?.integration?.privateWorkspaces ?? {});
  const privateDirectories = privateWorkspaces.map(name => ["@poe-code/pdf-ast", "@poe-code/audio-ast", "@poe-code/ts-ast"].includes(name) ? name.slice("@poe-code/".length) : name);
  const dependencyPaths = Object.fromEntries(Object.entries(parsed.options.paths ?? {}).map(([specifier, targets]) => [specifier,
    targets.map(target => {
      const workspace = privateDirectories.find(directory => target.startsWith(`../${directory}/src/`));
      if (!workspace) return target;
      const declaration = `../${workspace}/dist/${target.slice(`../${workspace}/src/`.length)}`;
      return declaration.endsWith(".ts") ? `${declaration.slice(0, -3)}.d.ts` : declaration;
    }),
  ]));
  const paths = { ...dependencyPaths };
  const manifest = metadata;
  for (const [index, name] of privateWorkspaces.entries()) {
    const directory = privateDirectories[index];
    const profile = manifest.poeCode.integration.privateWorkspaces[name];
    assertLiteralInputPath(directory);
    assert.ok(!directory.includes("/"), "private workspace name must be a literal directory");
    assert.equal(manifest.devDependencies?.[name], "*", "private workspace must be an explicit local build dependency");
    const implementationRoot = resolve(root, "..", directory);
    const implementation = JSON.parse(readRegularInput(implementationRoot, "package.json", 65536, fileSystem));
    assert.equal(implementation.name, name, "private workspace identity");
    assert.equal(implementation.private, true, "implementation must remain private");
    assert.equal(implementation.version, profile.version, "private workspace version");
    assert.equal(implementation.type, "module", "private workspace must use ESM");
    // Remove source wildcards as well as exact aliases: only declared exports
    // may cross this workspace's compiler boundary.
    for (const specifier of Object.keys(paths)) if (specifier === name || specifier.startsWith(name + "/")) delete paths[specifier];
    const routes = Object.entries(implementation.exports ?? {});
    assert.ok(routes.length > 0 && routes.length <= 128, "private workspace has bounded explicit exports");
    for (const [route, target] of routes) {
      assert.ok(route === "." || route.startsWith("./"), "private export route must be relative");
      if (route !== ".") assertLiteralInputPath(route.slice(2));
      const conditions = new Set(["node", "import", "default", ...parsed.options.customConditions ?? []]);
      if (selectConditionalTarget(target, conditions) === null) continue;
      const types = selectConditionalTarget(target?.types, conditions);
      assert.ok(typeof types === "string" && types.startsWith("./dist/") && types.endsWith(".d.ts"), "private workspace declarations must remain below dist");
      assertLiteralInputPath(types.slice(2));
      paths[name + (route === "." ? "" : route.slice(1))] = [resolve(implementationRoot, types)];
    }
  }
  const parsedOptions = incrementalFile ? { ...parsed.options, incremental: true, tsBuildInfoFile: incrementalFile } : parsed.options;
  const compilerOptions = Object.keys(paths).length > 0 ? { ...parsedOptions, paths: { ...paths,
    ...Object.fromEntries(Object.entries(engineAliases).filter(([specifier]) => Object.hasOwn(paths, specifier))),
  } } : parsedOptions;
  const host = createHistoricalCompilerHost(compilerOptions, admission, baseHost);
  const getHistoricalSourceFile = host.getSourceFile;
  host.getSourceFile = (fileName, languageVersion, ...args) => {
    const source = getHistoricalSourceFile(fileName, languageVersion, ...args);
    if (fileName !== join(root, "tests/commands/stream-next-stress/independent.review.ts") || !source) return source;
    return ts.createSourceFile(fileName, currentProfile(source.text).source, languageVersion, true);
  };
  const filesystemRoot = resolve(root, "../safe-fs");
  const sourceCore = join(filesystemRoot, "src/core.ts");
  const sourceFilesystem = ["poe-code/safe-fs/core", "@poe-code/safe-fs/core"]
    .some(specifier => parsed.options.paths?.[specifier]?.some(path => resolve(root, path) === sourceCore));
  if (sourceFilesystem) {
    const owners = new Map(["core", "index", "xml", "contracts/object", "contracts/fuse"].map(name => [
      join(filesystemRoot, "dist", `${name}.d.ts`), join(filesystemRoot, "src", `${name}.ts`),
    ]));
    const originalResolve = host.resolveModuleNameLiterals;
    host.resolveModuleNameLiterals = (...args) => originalResolve(...args).map(resolution => {
      const declaration = resolution.resolvedModule?.resolvedFileName;
      const source = owners.get(declaration);
      if (!source) return resolution;
      for (const path of [declaration, source]) {
        const stat = fileSystem.lstatSync(path);
        assert.ok(stat.isFile() && !stat.isSymbolicLink() && fileSystem.realpathSync(path) === path, `source filesystem owner must be a canonical regular file: ${path}`);
      }
      return { ...resolution, resolvedModule: { ...resolution.resolvedModule,
        resolvedFileName: source, extension: ts.Extension.Ts, isExternalLibraryImport: false,
      } };
    });
  }
  if (incrementalFile) {
    const getSourceFile = host.getSourceFile;
    host.getSourceFile = (...args) => {
      const source = getSourceFile(...args);
      if (source) source.version = createHash("sha256").update(source.text).digest("hex");
      return source;
    };
  }
  const compilation = (incrementalFile ? ts.createIncrementalProgram : ts.createProgram)({
    rootNames: parsed.fileNames,
    options: compilerOptions,
    projectReferences: parsed.projectReferences,
    configFileParsingDiagnostics: parsed.errors,
    host,
  });
  const program = incrementalFile ? compilation.getProgram() : compilation;
  const diagnostics = [...configDiagnostics, ...(incrementalFile ? [
    ...program.getOptionsDiagnostics(), ...program.getSyntacticDiagnostics(), ...program.getGlobalDiagnostics(),
    ...compilation.getSemanticDiagnostics(),
    ...(compilerOptions.declaration ? program.getDeclarationDiagnostics() : []),
  ] : ts.getPreEmitDiagnostics(program))];
  if (incrementalFile) compilation.emit();
  return { status: diagnostics.length === 0 ? 0 : 1, program, diagnostics };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const sourceDependencies = process.argv[2] === "--source-dependencies";
    const args = process.argv.slice(sourceDependencies ? 3 : 2);
    assert.ok(JSON.stringify(args) === JSON.stringify(["--noEmit"]) ||
      JSON.stringify(args) === JSON.stringify(["--noEmit", "-p", buildFirstConfig]), "historical checker accepts only maintained source or build-first configurations");
    const root = fileURLToPath(new URL("../", import.meta.url));
    const config = args[2] ?? "tsconfig.json";
    const cacheVersion = createHash("sha256").update(ts.version).update(fs.readFileSync(fileURLToPath(import.meta.url))).update(config).update(JSON.stringify(sourceDependencies)).digest("hex");
    const result = checkHistoricalSources(root, { config, sourceDependencies, incrementalFile: join(root, "../../.turbo/types", `safe-bash-${cacheVersion}.tsbuildinfo`) });
    process.stdout.write(ts.formatDiagnostics(result.diagnostics, {
      getCanonicalFileName: path => path,
      getCurrentDirectory: () => root,
      getNewLine: () => ts.sys.newLine,
    }));
    process.stdout.write("historical models: six retired edges, one raw-memory edge, and selected authenticated historical facade and WebDAV type edges; compile-only, no runtime availability or original-evidence qualification\n");
    process.exitCode = result.status;
  } catch (error) {
    process.stderr.write(`historical source typecheck: ${error.message}\n`);
    process.exitCode = 2;
  }
}
