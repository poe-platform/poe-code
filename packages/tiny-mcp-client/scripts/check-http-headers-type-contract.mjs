import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { API } from "@typescript/native/unstable/sync";
import assert from "node:assert/strict";
const directory = join(dirname(fileURLToPath(import.meta.url)), "../src");
const filename = join(directory, "internal.ts");
const source = ts.createSourceFile(
  filename,
  readFileSync(filename, "utf8"),
  ts.ScriptTarget.Latest
);
const optionsDeclaration = source.statements.find(
  (statement) =>
    ts.isInterfaceDeclaration(statement) && statement.name.text === "HttpTransportOptions"
);
const headers = optionsDeclaration?.members.find(
  (member) => ts.isPropertySignature(member) && member.name.getText(source) === "headers"
);
const cases = [
  ["record", '{ Authorization: "Bearer token" }', true],
  ["pairs", '[["Accept", "application/json"]]', true],
  ["Headers instance", "new Headers()", true],
  ["empty record", "{}", true],
  ["fetch headers", "init.headers", true],
  ["number", "123", false],
  ["numeric header value", "{ Authorization: 123 }", false],
  ["numeric pair value", '[["Accept", 123]]', false],
  ["null", "null", false]
];
for (const resolution of ["NodeNext", "Bundler"]) {
  for (const dom of [false, true]) {
    console.log(`Checking ${resolution} ${dom ? "DOM" : "Node-only"}: ${cases.length} cases`);
    const started = performance.now();
    assert.notEqual(headers?.type, undefined);
    assert.notEqual(headers?.questionToken, undefined);
    const virtualConsumer = join(directory, "http-headers.virtual-consumer.ts");
    const preamble = [
      `type PublicHeaders = ${headers.type.getText(source)} | undefined;`,
      "declare const init: RequestInit;"
    ];
    const text = [
      ...preamble,
      ...cases.map(
        ([, expression], index) => `const headers${index}: PublicHeaders = ${expression};`
      )
    ].join("\n");
    const configPath = join(directory, "tsconfig.headers.virtual.json");
    const files = new Map([
      [virtualConsumer, text],
      [
        configPath,
        JSON.stringify({
          compilerOptions: {
            strict: true,
            skipLibCheck: false,
            exactOptionalPropertyTypes: true,
            noEmit: true,
            target: "es2022",
            module: resolution === "NodeNext" ? "nodenext" : "esnext",
            moduleResolution: resolution.toLowerCase(),
            lib: dom ? ["es2022", "dom"] : ["es2022"],
            types: ["node"]
          },
          files: [virtualConsumer]
        })
      ]
    ]);
    const api = new API({
      fs: {
        readFile: (filename) => files.get(filename),
        fileExists: (filename) => (files.has(filename) ? true : undefined)
      }
    });
    let diagnostics;
    try {
      const snapshot = api.updateSnapshot({ openProjects: [configPath] });
      const program = snapshot.getProject(configPath).program;
      diagnostics = [
        ...program.getConfigFileParsingDiagnostics(),
        ...program.getProgramDiagnostics(),
        ...program.getSyntacticDiagnostics(),
        ...program.getGlobalDiagnostics(),
        ...program.getSemanticDiagnostics()
      ];
      snapshot.dispose();
    } finally {
      api.close();
    }
    const unexpected = diagnostics.filter(
      (diagnostic) =>
        diagnostic.fileName !== virtualConsumer ||
        diagnostic.pos < 0 ||
        text.slice(0, diagnostic.pos).split("\n").length - 1 < preamble.length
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
          text.slice(0, diagnostic.pos).split("\n").length - 1 === preamble.length + index
      );
      assert.equal(errors.length === 0, valid, name);
    }
    console.log(
      `${resolution} ${dom ? "DOM" : "Node-only"}: ${cases.length} cases passed in ${(performance.now() - started).toFixed(1)}ms`
    );
  }
}
