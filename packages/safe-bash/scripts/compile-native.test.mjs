import assert from "node:assert/strict";
import test from "node:test";
import { dirname, join, resolve } from "node:path";
import { createFsFromVolume, Volume } from "memfs";
import { compileNative } from "./compile-native.mjs";

for (const [options, code] of [
  [{ types: ["missing"] }, 2688],
  [{ lib: ["missing"], noLib: false }, 6046],
]) test(`native discovery errors survive the closed emit configuration (TS${code})`, () => {
  const files = new Map([["/fixture/src/index.ts", "export const answer = 42;"]]);
  const fileSystem = createFsFromVolume(Volume.fromJSON(Object.fromEntries(files)));
  const result = compileNative({
    root: "/fixture", configName: "tsconfig.build.json", fileSystem,
    configuration: {
      compilerOptions: { noLib: true, types: [], ...options },
      files: ["./src/index.ts"],
    },
    checkCancellation() {},
    host: {
      readFile: filename => files.get(filename),
      fileExists: filename => files.has(filename),
      directoryExists: filename => filename === "/fixture" || filename === "/fixture/src",
      getAccessibleEntries: () => ({ files: [], directories: [] }),
      realpath: filename => filename,
    },
    invoke() { assert.fail("invalid native discovery must stop before emit"); },
  });
  assert.equal(result.status, 1);
  assert.ok(result.diagnostics.includes(`TS${code}:`), result.diagnostics);
  assert.deepEqual(result.emitted, []);
  assert.equal(fileSystem.existsSync("/fixture/out"), false);
});

const root = "/fixture";
const configuration = {
  compilerOptions: { target: "es2023", module: "nodenext", noLib: true, types: [], rootDir: "./src", outDir: "./dist", declaration: true },
  files: ["./src/index.ts"],
};

for (const fails of [false, true]) test(`native emit uses admitted bytes and cleans its staging tree (failure: ${fails})`, () => {
  const outside = resolve("packages/safe-bash/src/index.ts");
  const source = `export { Shell } from ${JSON.stringify(outside)}; export const answer: number = 42;`;
  const files = new Map([[join(root, "package.json"), '{"type":"module"}'], [join(root, "src/index.ts"), source]]);
  const fileSystem = createFsFromVolume(Volume.fromJSON(Object.fromEntries(files)));
  let invocations = 0;
  const result = compileNative({
    root, configName: "tsconfig.build.json", configuration, fileSystem,
    checkCancellation() {},
    host: {
      readFile: filename => files.get(filename),
      fileExists: filename => files.has(filename) || filename === outside,
      directoryExists: filename => [...files.keys()].some(file => file.startsWith(filename + "/")),
      getAccessibleEntries: () => ({ files: [], directories: [] }),
      realpath: filename => filename,
    },
    invoke(command, args, options) {
      invocations++;
      assert.equal(command, process.execPath);
      assert.ok(args[0].endsWith("/bin/tsc"));
      const config = JSON.parse(fileSystem.readFileSync(args[2], "utf8"));
      assert.equal(config.compilerOptions.noResolve, true);
      assert.equal(config.compilerOptions.noLib, true);
      assert.equal(config.files.length, 1, "denied real source must not fall back to host filesystem");
      assert.equal(fileSystem.readFileSync(config.files[0], "utf8"), source);
      if (fails) return { status: 1, signal: null, stdout: "src/index.ts(1,1): error TS2322: deliberate error\n", stderr: "" };
      const output = join(options.cwd, "dist/index.js");
      fileSystem.mkdirSync(dirname(output), { recursive: true });
      fileSystem.writeFileSync(output, "export const answer = 42;\n");
      return { status: 0, signal: null, stdout: `TSFILE: ${output}\n`, stderr: "" };
    },
  });
  assert.equal(invocations, 1);
  assert.equal(result.status, fails ? 1 : 0);
  assert.deepEqual(result.sources, [{ filename: join(root, "src/index.ts"), text: source }]);
  assert.deepEqual(result.emitted, fails ? [] : [{ filename: join(root, "dist/index.js"), text: "export const answer = 42;\n" }]);
  assert.deepEqual(fileSystem.readdirSync(join(root, "out")), []);
});
