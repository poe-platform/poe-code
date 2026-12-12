import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { API } from "@typescript/native/unstable/sync";
import assert from "node:assert/strict";

const directory = join(dirname(fileURLToPath(import.meta.url)), "../src/modules");
const filename = join(directory, "fs.ts");
const source = ts.createSourceFile(
  filename,
  readFileSync(filename, "utf8"),
  ts.ScriptTarget.Latest
);
const names = new Set(["FsModuleOptions"]);
const declarations = source.statements
  .filter((statement) => ts.isTypeAliasDeclaration(statement) && names.has(statement.name.text))
  .map((statement) => statement.getText(source));
const contract = [
  'import * as nodeFsPromises from "node:fs/promises";',
  'import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";',
  ...declarations
].join("\n");
const cases = [
  ["empty", "{}", false],
  ["legacy root", '{ root: "/host" }', false],
  ["legacy implementation", "{ fs: nodeFsPromises }", false],
  ["legacy rooted implementation", '{ fs: nodeFsPromises, root: "/host" }', false],
  ["adapter", "{ adapter }", true],
  ["rooted adapter", '{ adapter, root: "/virtual" }', true],
  ["adapter cwd", '{ adapter, cwd: "/work" }', true],
  ["adapter signal", "{ adapter, signal }", true],
  ["all adapter options", '{ adapter, root: "/virtual", cwd: "/work", signal }', true],
  ["stored legacy options", "legacy", false],
  ["stored adapter options", "adapted", true],
  ["conflicting implementations", "{ adapter, fs: nodeFsPromises }", false],
  ["stored conflicting implementations", "conflicting", false],
  ["spread conflicting implementations", "{ ...legacy, adapter }", false],
  ["cwd without adapter", '{ cwd: "/work" }', false],
  ["signal without adapter", "{ signal }", false],
  ["legacy cwd", '{ fs: nodeFsPromises, cwd: "/work" }', false],
  ["legacy signal", "{ fs: nodeFsPromises, signal }", false],
  ["stored cwd without adapter", "cwdOnly", false],
  ["stored signal without adapter", "signalOnly", false],
  ["optional adapter with cwd", '{ adapter: optionalAdapter, cwd: "/work" }', false],
  ["undefined adapter with signal", "{ adapter: undefined, signal }", false],
  ["null adapter", "{ adapter: null }", false],
  ["invalid cwd type", "{ adapter, cwd: 1 }", false],
  ["invalid signal type", "{ adapter, signal: {} }", false]
];

for (const resolution of ["NodeNext", "Bundler"]) {
  for (const dom of [false, true]) {
    console.log(`Checking ${resolution} ${dom ? "DOM" : "Node-only"}: ${cases.length} cases`);
    const started = performance.now();
    assert.equal(declarations.length, names.size);
    const virtualContract = join(directory, "fs.virtual-contract.ts");
    const virtualConsumer = join(directory, "fs.virtual-consumer.ts");
    const preamble = [
      'import type { FsModuleOptions } from "./fs.virtual-contract.js";',
      'import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";',
      'import * as nodeFsPromises from "node:fs/promises";',
      "declare const adapter: FuseFileSystem;",
      "declare const optionalAdapter: FuseFileSystem | undefined;",
      "declare const signal: AbortSignal;",
      'const legacy = { root: "/host", fs: nodeFsPromises };',
      'const adapted = { adapter, root: "/virtual", cwd: "/work", signal };',
      "const conflicting = { adapter, fs: nodeFsPromises };",
      'const cwdOnly = { cwd: "/work" };',
      "const signalOnly = { signal };"
    ];
    const files = new Map([
      [virtualContract, contract],
      [
        virtualConsumer,
        [
          ...preamble,
          ...cases.map(
            ([, expression], index) => `const option${index}: FsModuleOptions = ${expression};`
          )
        ].join("\n")
      ]
    ]);
    const configPath = join(directory, "tsconfig.contract.virtual.json");
    files.set(configPath, JSON.stringify({
      compilerOptions: {
        strict: true, skipLibCheck: false, noEmit: true,
        target: "es2022", module: resolution === "NodeNext" ? "nodenext" : "esnext",
        moduleResolution: resolution.toLowerCase(),
        lib: dom ? ["es2022", "dom"] : ["es2022"], types: ["node"],
      },
      files: [virtualConsumer],
    }));
    const api = new API({ fs: {
      readFile: filename => files.get(filename),
      fileExists: filename => files.has(filename) ? true : undefined,
    } });
    let diagnostics;
    try {
      const snapshot = api.updateSnapshot({ openProjects: [configPath] });
      const program = snapshot.getProject(configPath).program;
      diagnostics = [
        ...program.getConfigFileParsingDiagnostics(), ...program.getProgramDiagnostics(),
        ...program.getSyntacticDiagnostics(), ...program.getGlobalDiagnostics(),
        ...program.getSemanticDiagnostics(),
      ];
      snapshot.dispose();
    } finally { api.close(); }
    const unexpected = diagnostics.filter(
      (diagnostic) =>
        diagnostic.fileName !== virtualConsumer ||
        diagnostic.pos < 0 ||
        files.get(virtualConsumer).slice(0, diagnostic.pos).split("\n").length - 1 < preamble.length
    );
    assert.deepEqual(
      unexpected.map((diagnostic) => diagnostic.text),
      []
    );
    for (const [index, [name, , valid]] of cases.entries()) {
      const errors = diagnostics.filter(
        (diagnostic) =>
          diagnostic.fileName === virtualConsumer &&
          diagnostic.pos >= 0 &&
          files.get(virtualConsumer).slice(0, diagnostic.pos).split("\n").length - 1 ===
            preamble.length + index
      );
      assert.equal(errors.length === 0, valid, name);
    }
    console.log(
      `${resolution} ${dom ? "DOM" : "Node-only"}: ${cases.length} cases passed in ${(performance.now() - started).toFixed(1)}ms`
    );
  }
}
