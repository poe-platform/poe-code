import { beforeAll, expect, it, onTestFinished } from "vitest";
import { readFileSync } from "node:fs";
import { build as bundle } from "esbuild";
import { runInNewContext } from "node:vm";
import path from "node:path";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { wasmVmFixture } from "./wasm-vm.fixture.js";

it("owns both yq profiles and optional YAML peer without a Safe Bash return edge", () => {
  const command = JSON.parse(readFileSync(new URL("../packages/safe-bash-command-yq/package.json", import.meta.url), "utf8"));
  expect(command.name).toBe("safe-bash-command-yq");
  expect(command.private).toBe(true);
  expect(command.exports["./mike"]).toEqual({ types: "./dist/mike.d.ts", import: "./dist/mike.js" });
  expect(command.peerDependencies).toEqual({ yaml: "2.9.0" });
  expect(command.peerDependenciesMeta.yaml.optional).toBe(true);
  expect(command.dependencies).toEqual({});
  expect(command.devDependencies).not.toHaveProperty("@poe-platform/safe-bash");
});

let realm: { module: { exports: { createYqCommand: () => { execute(context: unknown): Promise<{ exitCode: number }> } } } } & Record<string, unknown>;
beforeAll(async () => {
  const { wasmModules, plugin } = wasmVmFixture();
  const result = await bundle({
    stdin: { contents: 'export { createYqCommand } from "safe-bash-command-yq";', resolveDir: path.dirname(process.env.npm_package_json!) },
    tsconfigRaw: {}, bundle: true, platform: "browser", conditions: ["browser"], format: "cjs",
    sourcemap: false, write: false, metafile: true, plugins: [plugin]
  });
  const inputs = Object.keys(result.metafile!.inputs);
  expect(inputs).toContain("packages/safe-bash-command-yq/dist/index.js");
  expect(inputs.filter(input => input.includes("/src/") || input.startsWith("packages/") && !input.includes("/node_modules/") && !input.startsWith("packages/safe-bash-command-yq/dist/"))).toEqual([]);
  expect(inputs.some(input => input.includes("node_modules/safe-bash-query-engine/"))).toBe(true);
  realm = { module: { exports: {} as { createYqCommand: () => { execute(context: unknown): Promise<{ exitCode: number }> } } }, Uint8Array, TextEncoder, TextDecoder, atob, btoa, AbortController, AbortSignal, DOMException, setTimeout, clearTimeout, performance, WebAssembly, wasmModules };
  runInNewContext(result.outputFiles[0]!.text, realm);
  expect(runInNewContext("typeof Buffer", realm)).toBe("undefined");
}, 30_000);

it("executes the built package with published dependencies without a host Buffer global", async () => {
  const chunks: Uint8Array[] = [];
  const errors: Uint8Array[] = [];
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const outcome = await realm.module.exports.createYqCommand().execute({
    command: "yq", ...createCommandArguments(["-o", "json", "-c", ".value + 0.1", "-"]), cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode("value: 2\n"); } },
    stdout: { async write(chunk: Uint8Array) { chunks.push(new Uint8Array(chunk)); } },
    stderr: { async write(chunk: Uint8Array) { errors.push(new Uint8Array(chunk)); } },
  });
  expect(outcome.exitCode).toBe(0);
  expect(chunks.map(chunk => new TextDecoder().decode(chunk)).join("")).toBe("2.1\n");
  expect(errors).toEqual([]);
});

it("keeps synchronous YAML/TOML implementation in the private command workspace", () => {
  const facade = readFileSync(new URL("../packages/safe-bash/src/commands/yq/index.ts", import.meta.url), "utf8");
  expect(facade).not.toContain("function parseSimpleYamlScalar");
  expect(facade).not.toContain("function parseSimpleYamlOrToml");
  expect(facade).not.toContain("function formatYamlNodeLinesSync");
  const implementation = readFileSync(new URL("../packages/safe-bash-command-yq/src/sync.ts", import.meta.url), "utf8");
  expect(implementation).toContain("export function evalSyncYqPrep");
  expect(implementation).toContain("export function formatSyncYqYamlLines");
  expect(implementation).not.toContain("syncCommandEvaluators");
});

it("decodes HCL, KYAML, and literal Lua in the built browser package", async () => {
  for (const [format, input] of [
    ["hcl", "value = 7"], ["kyaml", "{value: 7,}"], ["lua", "return {value = 7}"],
  ]) {
    let stdout = "", stderr = "";
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const result = await realm.module.exports.createYqCommand().execute({
      command: "yq", ...createCommandArguments(["-p", format!, "-ojson", "-I0", "."]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode(input); } },
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: '{"value":7}\n', stderr: "" });
  }
});

it("executes composition operators in the built browser package", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  let stdout = "", stderr = "";
  const outcome = await realm.module.exports.createYqCommand().execute({
    command: "yq", ...createCommandArguments(["-o=json", "-I=0", 'with(.a; . |= envsubst) | [.a, (.b | flatten(1)), (.c | @base64d), (.d | to_unix)]']),
    cwd: "/", env: { pet: "cat" }, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode('a: "$pet"\nb: [1,[2,[3]]]\nc: aGVsbG8=\nd: 2023-02-02T01:38:49Z\n'); } },
    stdout: { async write(chunk: Uint8Array) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk: Uint8Array) { stderr += new TextDecoder().decode(chunk); } },
  });
  expect({ exitCode: outcome.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: '["cat",[1,2,[3]],"hello",1675301929]\n', stderr: "" });
});

it("qualifies the built package's runtime dependencies for publication", async () => {
  const { readdirSync } = await import("node:fs");
  const { rewriteModuleSpecifiers } = await import("./module-specifiers.mjs");
  const { publicationManifest } = await import("./isolated-package.mjs");
  const directory = path.resolve("packages/safe-bash-command-yq");
  const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
  const imports: string[] = [];
  for (const entry of readdirSync(path.join(directory, "dist"), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
    const filename = path.join(entry.parentPath, entry.name);
    rewriteModuleSpecifiers(filename, readFileSync(filename, "utf8"), (specifier, kind) => {
      if (kind === "module") imports.push(specifier);
      return specifier;
    });
  }
  const published = publicationManifest({ directory: "safe-bash-command-yq", manifest }, new Map(), imports);
  expect(Object.keys(published.dependencies).sort()).toEqual(["@poe-code/safe-fs", "safe-bash-contracts", "safe-bash-query-engine", "safe-bash-regex-engine"]);
});
