import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
// Native fixture migrations preserve the historical evidence bytes below.
// Authenticate each current fixture before reversing only its filesystem wiring.
const nativeFixtureDigests = new Map([
  ["tests/commands/structured-stress/jq-42-independent-review/failure-boundaries.test.ts", "d69de56fe9068dec40ed2a625bb1733c8a7587b93112f6489cc141ee0055207a"],
  ["tests/commands/structured-stress/harness.ts", "5c4ae387b2c04deb772107490861ad87da9f02996e975948c1841690a4f437d8"],
  ["tests/commands/structured-stress/independent-increment/harness.ts", "ac0b84578aef1cc48cd2149b1e93ff5bdbfcff0af1dd1a1f6022742381e6481c"],
  ["tests/commands/structured-stress/join-safety.test.ts", "ab8c61cddb883ac3258640b390088d6e78a937134840fcc90b1a28e424b91fc8"],
  ["tests/commands/structured-stress/jq-42-independent-review/harness.ts", "6982f3ece9c7ae96cd0e63e7704e977f13d78541d8fa63a6b94a05763c7b888b"],
  ["tests/commands/structured-stress/jq-42-independent-review/legacy-proof.ts", "7cb519fcca94f648e6073b0dc2a2105739bd7e15f0d31864fa777c5951c329b6"],
  ["tests/commands/structured-stress/pipelines.test.ts", "65a22693a6f72075999b937a3c5ebe7be3960960bf6f96946f55afb1f0813e5b"],
  ["tests/commands/structured-stress/raw-input.test.ts", "55d8889092355311a5ba1ab18fc3c5c9b249823303d4196faaa6b5c7c0463401"],
  ["tests/commands/structured-stress/safety.test.ts", "5423041ffa5f116ee61bb2347a01d0cc89b1bed450d3f3ed54957d2b20e6e38e"],
  ["tests/commands/structured/helpers.ts", "91abf36c693bff0f9d04e182e85bfe93fbb23ef4f044d81320282b37de5705a1"],
]);
// The native core migration reconstructs the preceding fixture image before
// the existing historical seals are checked. No archived evidence is rewritten.
const nativeCoreMigrations = [
  {
    "path": "tests/commands/structured-stress/jq-42-independent-review/failure-boundaries.test.ts",
    "bytes": 2921,
    "sha256": "1f02250b6f22eb882a3bc17bf34ff2accb0a90211294303937c722d6b7ccbc09",
    "substitutions": [
      {
        "offset": 75,
        "before": "import { createStructuredCommands, FsError, MemoryFileSystem, type CommandContext } from \"../../../../src/index.js\";\n",
        "after": "import { createStructuredCommands, FsError, createMemoryFuseFileSystem, type CommandContext } from \"../../../../src/index.js\";\n"
      },
      {
        "offset": 525,
        "before": "  const result = await command.execute({ command: \"jq\", args: [\"-c\", \".\"], fs: new MemoryFileSystem().fuse!, cwd: \"/\", env: {}, stdin: (async function* () { yield Buffer.from(\"1\\n2\\n\"); })(), stdinIsDefault: false, stdout: stdout.sink, stderr: stderr.sink, signal: AbortSignal.timeout(1500), ...overrides });\n",
        "after": "  const result = await command.execute({ command: \"jq\", args: [\"-c\", \".\"], fs: createMemoryFuseFileSystem(), cwd: \"/\", env: {}, stdin: (async function* () { yield Buffer.from(\"1\\n2\\n\"); })(), stdinIsDefault: false, stdout: stdout.sink, stderr: stderr.sink, signal: AbortSignal.timeout(1500), ...overrides });\n"
      }
    ]
  },
  {
    "path": "tests/commands/structured-stress/harness.ts",
    "bytes": 2460,
    "sha256": "40211e0efd585dbbd5fa102aedf0b6801230b52f5a5bcc19ae274cd547190df7",
    "substitutions": [
      {
        "offset": 261,
        "before": "import { MemoryFileSystem } from \"../../../src/fs/memory/index.js\";\n",
        "after": "import { createMemoryFuseFileSystem } from \"../../../src/fs/memory/index.js\";\n"
      },
      {
        "offset": 1303,
        "before": "    fs: new MemoryFileSystem().fuse!, cwd: \"/\", env: {}, signal: AbortSignal.timeout(2000), ...overrides,\n",
        "after": "    fs: createMemoryFuseFileSystem(), cwd: \"/\", env: {}, signal: AbortSignal.timeout(2000), ...overrides,\n"
      }
    ]
  },
  {
    "path": "tests/commands/structured-stress/join-safety.test.ts",
    "bytes": 8352,
    "sha256": "f2395797018cac09c5514b55cf77d64bd2bf02b5f36d1ac7053dffe006e5073f",
    "substitutions": [
      {
        "offset": 0,
        "before": "",
        "after": "import { writeFuseFile } from \"@poe-code/safe-fs/runtime-core\";\n\n"
      },
      {
        "offset": 443,
        "before": "import { MemoryFileSystem } from \"../../../src/fs/memory/index.js\";\n",
        "after": "import { createMemoryFuseFileSystem } from \"../../../src/fs/memory/index.js\";\n"
      },
      {
        "offset": 7504,
        "before": "  const fs = new MemoryFileSystem();\n  await fs.writeFile(\"/jobs\", Buffer.from('{\"jobs\":[{\"name\":\"build\",\"ok\":true},{\"name\":\"test\",\"ok\":true},{\"name\":\"skip\",\"ok\":false}]}'));\n  const shell = new Shell({ fs: fs.fuse!, limits: { pipeHighWaterMark: 1 } }).use(standardCommands()).use(structuredCommands());\n",
        "after": "  const fs = createMemoryFuseFileSystem();\n  await writeFuseFile(fs, \"/jobs\", Buffer.from('{\"jobs\":[{\"name\":\"build\",\"ok\":true},{\"name\":\"test\",\"ok\":true},{\"name\":\"skip\",\"ok\":false}]}'));\n  const shell = new Shell({ fs: fs, limits: { pipeHighWaterMark: 1 } }).use(standardCommands()).use(structuredCommands());\n"
      }
    ]
  },
  {
    "path": "tests/commands/structured-stress/jq-42-independent-review/harness.ts",
    "bytes": 4485,
    "sha256": "b4ffedd3556438b2bf51c55434ac9163f294a4739f649c2983bb426b46f2ec27",
    "substitutions": [
      {
        "offset": 0,
        "before": "",
        "after": "import { writeFuseFile } from \"@poe-code/safe-fs/runtime-core\";\n"
      },
      {
        "offset": 1807,
        "before": "  const { createStructuredCommands, MemoryFileSystem, Shell, structuredCommands } = await import(\"../../../../src/index.js\");\n",
        "after": "  const { createStructuredCommands, createMemoryFuseFileSystem, Shell, structuredCommands } = await import(\"../../../../src/index.js\");\n"
      },
      {
        "offset": 1989,
        "before": "    const fs = new MemoryFileSystem();\n",
        "after": "    const fs = createMemoryFuseFileSystem();\n"
      },
      {
        "offset": 2146,
        "before": "      await fs.writeFile(`/${name}`, Buffer.from(hex, \"hex\"));\n",
        "after": "      await writeFuseFile(fs, `/${name}`, Buffer.from(hex, \"hex\"));\n"
      },
      {
        "offset": 2220,
        "before": "    return fs.fuse!;\n",
        "after": "    return fs;\n"
      }
    ]
  },
  {
    "path": "tests/commands/structured-stress/pipelines.test.ts",
    "bytes": 2535,
    "sha256": "5faddde4e1d72e721d989368137cdb71e867d452c484323ba1752ca28b610d90",
    "substitutions": [
      {
        "offset": 0,
        "before": "",
        "after": "import { mkdirFusePath, readFuseFile, writeFuseFile } from \"@poe-code/safe-fs/runtime-core\";\n\n"
      },
      {
        "offset": 316,
        "before": "import { MemoryFileSystem } from \"../../../src/fs/memory/index.js\";\n",
        "after": "import { createMemoryFuseFileSystem } from \"../../../src/fs/memory/index.js\";\n"
      },
      {
        "offset": 559,
        "before": "  const shell = new Shell({ fs: (new MemoryFileSystem()).fuse!, limits: { pipeHighWaterMark: 2 } }).use(standardCommands()).use(structuredCommands());\n",
        "after": "  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), limits: { pipeHighWaterMark: 2 } }).use(standardCommands()).use(structuredCommands());\n"
      },
      {
        "offset": 1320,
        "before": "  const fs = new MemoryFileSystem();\n  await fs.mkdir('/work');\n  await fs.writeFile('/work/filter.jq', Buffer.from('.jobs|map(select(.ok)|.name)'));\n  await fs.writeFile('/work/input.json', Buffer.from('{\"jobs\":[{\"name\":\"build\",\"ok\":true},{\"name\":\"deploy\",\"ok\":false}]}'));\n  const shell = new Shell({ fs: fs.fuse!, cwd: '/work' }).use(standardCommands()).use(structuredCommands());\n",
        "after": "  const fs = createMemoryFuseFileSystem();\n  await mkdirFusePath(fs, '/work');\n  await writeFuseFile(fs, '/work/filter.jq', Buffer.from('.jobs|map(select(.ok)|.name)'));\n  await writeFuseFile(fs, '/work/input.json', Buffer.from('{\"jobs\":[{\"name\":\"build\",\"ok\":true},{\"name\":\"deploy\",\"ok\":false}]}'));\n  const shell = new Shell({ fs: fs, cwd: '/work' }).use(standardCommands()).use(structuredCommands());\n"
      },
      {
        "offset": 1970,
        "before": "  assert.equal(Buffer.from(await fs.readFile('/work/selected.txt')).toString(), 'build\\n');\n",
        "after": "  assert.equal(Buffer.from(await readFuseFile(fs, '/work/selected.txt')).toString(), 'build\\n');\n"
      },
      {
        "offset": 2168,
        "before": "  const shell = new Shell({ fs: (new MemoryFileSystem()).fuse!, limits: { pipeHighWaterMark: 1 } }).use(standardCommands()).use(structuredCommands());\n",
        "after": "  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), limits: { pipeHighWaterMark: 1 } }).use(standardCommands()).use(structuredCommands());\n"
      }
    ]
  },
  {
    "path": "tests/commands/structured-stress/raw-input.test.ts",
    "bytes": 2470,
    "sha256": "e3c57b9e3ea64e320f579d4761d077d8ecb90cd9d6939af3335186838ad3f7f3",
    "substitutions": [
      {
        "offset": 0,
        "before": "",
        "after": "import { writeFuseFile } from \"@poe-code/safe-fs/runtime-core\";\n\n"
      },
      {
        "offset": 180,
        "before": "import { MemoryFileSystem } from \"../../../src/fs/memory/index.js\";\n",
        "after": "import { createMemoryFuseFileSystem } from \"../../../src/fs/memory/index.js\";\n"
      },
      {
        "offset": 1288,
        "before": "    const fs = new MemoryFileSystem();\n    for (const file of fixture.files ?? []) await fs.writeFile(`/${file.path}`, Buffer.from(file.inputHex, \"hex\"));\n",
        "after": "    const fs = createMemoryFuseFileSystem();\n    for (const file of fixture.files ?? []) await writeFuseFile(fs, `/${file.path}`, Buffer.from(file.inputHex, \"hex\"));\n"
      },
      {
        "offset": 1567,
        "before": "      const result = await executeWithBytes(fixture.argv, input, {}, { fs: fs.fuse! });\n",
        "after": "      const result = await executeWithBytes(fixture.argv, input, {}, { fs: fs });\n"
      },
      {
        "offset": 1861,
        "before": "    const result = await execute(fixture.argv, input, {}, { fs: fs.fuse! });\n",
        "after": "    const result = await execute(fixture.argv, input, {}, { fs: fs });\n"
      }
    ]
  },
  {
    "path": "tests/commands/structured-stress/safety.test.ts",
    "bytes": 11222,
    "sha256": "07559f7b7ebcadac8ce799db34fb2492f8f8a4ba91b51565a0c54b1a7dd6f2e5",
    "substitutions": [
      {
        "offset": 0,
        "before": "",
        "after": "import { readFuseFile, writeFuseFile } from \"@poe-code/safe-fs/runtime-core\";\n\n"
      },
      {
        "offset": 311,
        "before": "import { MemoryFileSystem } from \"../../../src/fs/memory/index.js\";\n",
        "after": "import { createMemoryFuseFileSystem } from \"../../../src/fs/memory/index.js\";\n"
      },
      {
        "offset": 3567,
        "before": "  const fs = new Proxy(new MemoryFileSystem().fuse!, { get(target, property) {\n",
        "after": "  const fs = new Proxy(createMemoryFuseFileSystem(), { get(target, property) {\n"
      },
      {
        "offset": 4452,
        "before": "  const backing = new MemoryFileSystem();\n  await backing.writeFile('/input', Buffer.from(input));\n",
        "after": "  const backing = createMemoryFuseFileSystem();\n  await writeFuseFile(backing, '/input', Buffer.from(input));\n"
      },
      {
        "offset": 4697,
        "before": "  const fs = new Proxy(backing.fuse!, { get(target, property) {\n    if (property === 'open') return (...args: Parameters<NonNullable<MemoryFileSystem['fuse']>['open']>) => {\n",
        "after": "  const fs = new Proxy(backing, { get(target, property) {\n    if (property === 'open') return (...args: Parameters<NonNullable<ReturnType<typeof createMemoryFuseFileSystem>>['open']>) => {\n"
      },
      {
        "offset": 5440,
        "before": "  assert.equal(Buffer.from(await backing.readFile('/input')).toString(), input);\n",
        "after": "  assert.equal(Buffer.from(await readFuseFile(backing, '/input')).toString(), input);\n"
      }
    ]
  },
  {
    "path": "tests/commands/structured/helpers.ts",
    "bytes": 2069,
    "sha256": "172cbc8d4074f7e3ab3ce194a7ceac68d8f16027a7dad4433dde82d14b169204",
    "substitutions": [
      {
        "offset": 220,
        "before": "import { MemoryFileSystem } from \"../../../src/fs/memory/index.js\";\n",
        "after": "import { createMemoryFuseFileSystem } from \"../../../src/fs/memory/index.js\";\n"
      },
      {
        "offset": 865,
        "before": "    cwd: \"/\", env: {}, fs: new MemoryFileSystem().fuse!, signal: new AbortController().signal, ...overrides,\n",
        "after": "    cwd: \"/\", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal, ...overrides,\n"
      }
    ]
  }
];
function historicalFixture(path: string): Buffer {
  let bytes = readFileSync(new URL(`../../../../${path}`, import.meta.url));
  if (path === "tests/commands/structured-stress/split-increment/interop.test.ts") {
    // 8f1fa2929d moved the two reads to the native filesystem API.
    assert.equal(digest(bytes), "066ced2c440e636801f8491eedc00bd448f6a858809cfe7771d41005e516a7c4");
    bytes = Buffer.from(bytes.toString("utf8")
      .replace('import { readFuseFile } from "@poe-code/safe-fs/runtime-core";\n', "")
      .replaceAll('readFuseFile(fs, ', 'fs.readFile('));
  }
  if (path === "tests/commands/structured-stress/final-increment/fresh-interop.test.ts") {
    // f39d7a0ee9 migrated these three filesystem calls without updating this seal.
    assert.equal(digest(bytes), "4130a9e5640fe64692eb035ed77d8c6920b39b647582879d2d9f2bbc26885281");
    bytes = Buffer.from(bytes.toString("utf8")
      .replace('import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";\n', "")
      .replace('writeFuseFile(fs, "/work/final-input.txt",', 'fs.writeFile("/work/final-input.txt",')
      .replace('readFuseFile(fs, "/work/final-output.json")', 'fs.readFile("/work/final-output.json")'));
  }
  if (path === "tests/commands/structured-stress/independent-increment/harness.ts") {
    // Authenticate and reverse the remaining f39d7a0ee9 native fixture migration.
    assert.equal(digest(bytes), "2116633fcba0fa13a91ac8afd10149d4e1db79b724392f0c1c308040c8d2889f");
    bytes = Buffer.from(bytes.toString("utf8")
      .replace('import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";\n', "")
      .replace('import { createMemoryFuseFileSystem }', 'import { MemoryFileSystem }')
      .replace('fs: createMemoryFuseFileSystem(),', 'fs: new MemoryFileSystem().fuse!,')
      .replace('const fs = createMemoryFuseFileSystem();', 'const fs = new MemoryFileSystem();')
      .replace('writeFuseFile(fs, `/${name}`,', 'fs.writeFile(`/${name}`,')
      .replace('{ fs: fs });', '{ fs: fs.fuse! });')
      .replace('new Shell({ fs, limits:', 'new Shell({ fs: fs.fuse!, limits:'));
  }
  if (path === "tests/commands/structured-stress/safety.test.ts") {
    // Snapshot-open instrumentation preserves the preceding fixture and every
    // historical seal once these exact three reviewed substitutions are undone.
    assert.equal(digest(bytes), "dfc1cea8ae8c9168a827af9d125d9fd7e734e1b17fb45122e75e861053f01cdb");
    bytes = Buffer.from(bytes.toString("utf8")
      .replace("property === 'lookup' || property === 'open' || property === 'openSnapshot'", "property === 'lookup' || property === 'open'")
      .replace("property === 'openSnapshot') return (...args: Parameters<NonNullable<typeof target.openSnapshot>>)", "property === 'open') return (...args: Parameters<NonNullable<ReturnType<typeof createMemoryFuseFileSystem>>['open']>)")
      .replace("return target.openSnapshot!(...args);", "return target.open(...args);"));
  }
  const migration = nativeCoreMigrations.find(entry => entry.path === path);
  if (migration) {
    assert.equal(bytes.length, migration.bytes, `native core fixture size: ${path}`);
    assert.equal(digest(bytes), migration.sha256, `native core fixture digest: ${path}`);
    const chunks: Buffer[] = [];
    let previous = 0;
    for (const substitution of migration.substitutions) {
      const after = Buffer.from(substitution.after);
      const end = substitution.offset + after.length;
      assert.ok(substitution.offset >= previous && end <= bytes.length, "bounded native core substitution");
      assert.deepEqual(bytes.subarray(substitution.offset, end), after, "exact native core substitution");
      chunks.push(bytes.subarray(previous, substitution.offset), Buffer.from(substitution.before));
      previous = end;
    }
    chunks.push(bytes.subarray(previous));
    bytes = Buffer.concat(chunks);
  }
  const expected = nativeFixtureDigests.get(path);
  if (!expected) return bytes;
  assert.equal(digest(bytes), expected, `reviewed native fixture: ${path}`);
  let source = bytes.toString("utf8")
    .replaceAll("(new MemoryFileSystem()).fuse!", "new MemoryFileSystem()")
    .replaceAll("new MemoryFileSystem().fuse!", "new MemoryFileSystem()")
    .replaceAll("fs: fs.fuse!", "fs")
    .replaceAll("return fs.fuse!;", "return fs;")
    .replaceAll("backing.fuse!", "backing");
  if (path === "tests/commands/structured-stress/safety.test.ts") {
    source = source.replace("property === 'lookup' || property === 'open'", "property === 'readFile' || property === 'readStream'")
      .replace("property === 'open'", "property === 'readStream'")
      .replace("Parameters<NonNullable<MemoryFileSystem['fuse']>['open']>", "Parameters<MemoryFileSystem['readStream']>")
      .replace("return target.open(...args);", "assert.equal(args[0], '/input');\n      return target.readStream(...args);");
  }
  return Buffer.from(source);
}

type SpellingMigration = { path: string; receipt: "test" | "helper"; index: number; deletions: readonly number[] };
const spellingMigrations: readonly SpellingMigration[] = [
  { path: "tests/commands/structured/cli.test.ts", receipt: "test", index: 4, deletions: [2622, 2678] },
  { path: "tests/commands/structured-stress/split-increment/command.test.ts", receipt: "test", index: 3, deletions: [1745, 1750, 2112, 2117] },
  { path: "tests/commands/structured-stress/cases.ts", receipt: "test", index: 10, deletions: [2223] },
  { path: "tests/commands/structured-stress/jq-42-independent-review/legacy-proof.ts", receipt: "helper", index: 2, deletions: [4199, 4209] },
];
const repairReceipts = {
  test: { filename: "lint-repair-receipt-20260830.json", bytes: 33365, sha256: "64a2ec2546adf12115a718e2d9156fea80fc261126a5c29605ac08257af0d20f" },
  helper: { filename: "helper-spelling-receipt-20260830.json", bytes: 10533, sha256: "4ce64460b4a4d1707de38931124b2da85bc4f37f0a799e0181f1366a6589731c" },
};
const unusedBindingMigration = {
  path: "tests/commands/structured/helpers.ts",
  before: { bytes: 2041, sha256: "58f64bcaaedc766a7b13a77195a93dd0886770ea20f6b9c57fbe032d642950b2" },
  after: { bytes: 2053, sha256: "867a73c52c69532d424141133b2d4201293f43deae19df7303b7be98e9871536" },
  substitutions: [
    { offset: 1350, before: "_stdoutBytes", after: "ignoredStdoutBytes" },
    { offset: 1383, before: "_stderrBytes", after: "ignoredStderrBytes" },
  ],
};
const numericAsyncMigration = {
  path: "tests/commands/structured-stress/independent-increment/numeric-safety.test.ts",
  before: { bytes: 6788, sha256: "5ad8d138f3733aa57f2c3a3147d20cb72affc6323111852cf646069da335e363" },
  after: { bytes: 6800, sha256: "0c77ece2993547da2bc7aee9192c728e2ab199bb6ccd0e87f4ea0b23ba2c04eb" },
  insertions: [{ offset: 2020, text: "async " }, { offset: 2212, text: "await " }],
};
type NumericAsyncInput = { path: string; expected: string; current: Buffer; snapshot?: Buffer };

function assertNumericAsyncMigration(input: NumericAsyncInput) {
  assert.equal(input.path, numericAsyncMigration.path, "exact numeric async migration path");
  assert.equal(input.expected, numericAsyncMigration.before.sha256, "original numeric async sealed digest");
  assert.equal(input.current.length, numericAsyncMigration.after.bytes, "reviewed numeric async source size");
  assert.equal(digest(input.current), numericAsyncMigration.after.sha256, "reviewed numeric async source digest");
  const chunks: Buffer[] = [];
  let previous = 0;
  for (const insertion of numericAsyncMigration.insertions) {
    const bytes = Buffer.from(insertion.text);
    const end = insertion.offset + bytes.length;
    assert.ok(insertion.offset >= previous && end <= input.current.length, "ordered exact numeric async offsets");
    assert.deepEqual(input.current.subarray(insertion.offset, end), bytes, "exact reviewed async insertion");
    chunks.push(input.current.subarray(previous, insertion.offset));
    previous = end;
  }
  chunks.push(input.current.subarray(previous));
  const original = Buffer.concat(chunks);
  assert.equal(original.length, numericAsyncMigration.before.bytes, "original numeric async source size");
  assert.equal(digest(original), input.expected, "only the two exact reviewed async insertions");
  if (input.snapshot) assert.deepEqual(original, input.snapshot, "unchanged historical numeric snapshot");
  return original;
}
const resourceDepthMigration = {
  path: "tests/commands/structured/resources.test.ts",
  owner: "tests/commands/structured-stress/jq-42-review-fixes/evidence.test.ts",
  snapshot: "tests/commands/structured-stress/jq-grammar-canonical-plan/after-native/tests/commands/structured/resources.test.ts.txt",
  receipt: {
    path: "tests/commands/structured-stress/jq-42-review-fixes/resource-depth-receipt-644.json",
    bytes: 1735,
    sha256: "42afb49e94f3528829d9a26cf2aaf9d3d14eba4ad556ec1e27fbf0d1dbf6625c",
  },
  before: { bytes: 6029, sha256: "c61d9f482fc8c76a432d962a134c7834e4fb381a9a501e94b92dc27f79012061" },
  after: { bytes: 6495, sha256: "55e0aecebc8c3e2deb3b78d90fcb612a54103866b7d8b2488900b2dcf1ba4a91" },
};
// Reverse the startup repair before checking the sealed resource-depth repair.
const hazardStartupMigration = {
  "path": "tests/commands/structured/resources.test.ts",
  "before": {
    "bytes": 6495,
    "sha256": "55e0aecebc8c3e2deb3b78d90fcb612a54103866b7d8b2488900b2dcf1ba4a91"
  },
  "after": {
    "bytes": 6792,
    "sha256": "83540fe2efa5431ac7daf79fd93e8376667b4db830972f7956ebc952f377af77"
  },
  "substitutions": [
    {
      "offset": 123,
      "before": "",
      "after": "import { fileURLToPath } from \"node:url\";\nimport { build } from \"esbuild\";\n"
    },
    {
      "offset": 6063,
      "before": "test(\"hazardous expansion cases have a one-second killable outer deadline\", () => {\n  for (const scenario of [\"source\", \"json\", \"expansion\", \"allocation\", \"cancel\"]) {\n    const result = spawnSync(process.execPath, [\"--import\", \"tsx\", new URL(\"./hazard-worker.ts\", import.meta.url).pathname, scenario], { encoding: \"utf8\", timeout: 1000, maxBuffer: 4096 });\n    assert.ifError(result.error); assert.equal(result.status, 0, `${scenario}: ${result.stderr}`); assert.equal(result.stdout.trim(), \"ok\");\n  }\n});\n",
      "after": "test(\"hazardous expansion cases have a one-second killable outer deadline\", async () => {\n  const prepared = await build({\n    entryPoints: [fileURLToPath(new URL(\"./hazard-worker.ts\", import.meta.url))],\n    bundle: true, packages: \"external\", platform: \"node\", format: \"esm\", target: \"es2022\", write: false,\n  });\n  for (const scenario of [\"source\", \"json\", \"expansion\", \"allocation\", \"cancel\"]) {\n    const result = spawnSync(process.execPath, [\"--input-type=module\", \"-\", scenario], { input: prepared.outputFiles[0]!.text, encoding: \"utf8\", timeout: 1000, maxBuffer: 4096 });\n    assert.ifError(result.error); assert.equal(result.status, 0, `${scenario}: ${result.stderr}`); assert.equal(result.stdout.trim(), \"ok\");\n  }\n});\n"
    }
  ]
};
type HazardStartupInput = { path: string; expected: string; current: Buffer };

function archivedHazardStartupSource(): Buffer {
  const bytes = readFileSync(new URL("./hazard-startup-before-diagnostics.ts.txt", import.meta.url));
  assert.equal(bytes.length, hazardStartupMigration.after.bytes, "immutable pre-diagnostic resource image size");
  assert.equal(digest(bytes), hazardStartupMigration.after.sha256, "immutable pre-diagnostic resource image digest");
  return bytes;
}

function assertHazardStartupMigration(input: HazardStartupInput) {
  assert.equal(input.path, hazardStartupMigration.path, "exact hazard-startup migration path");
  assert.equal(input.expected, hazardStartupMigration.before.sha256, "sealed pre-startup source digest");
  assert.deepEqual(hazardStartupMigration.before, resourceDepthMigration.after, "hazard repair follows the authenticated depth repair");
  assert.equal(input.current.length, hazardStartupMigration.after.bytes, "reviewed hazard-startup source size");
  assert.equal(digest(input.current), hazardStartupMigration.after.sha256, "reviewed hazard-startup source digest");
  assert.equal(hazardStartupMigration.substitutions.length, 2, "only imports and the exact hazard launch block change");
  const chunks: Buffer[] = [];
  let previous = 0;
  for (const substitution of hazardStartupMigration.substitutions) {
    const replacement = Buffer.from(substitution.after);
    const end = substitution.offset + replacement.length;
    assert.ok(Number.isSafeInteger(substitution.offset) && substitution.offset >= previous && end <= input.current.length, "ordered bounded hazard-startup replacement");
    assert.deepEqual(input.current.subarray(substitution.offset, end), replacement, "exact reviewed hazard-startup replacement");
    chunks.push(input.current.subarray(previous, substitution.offset), Buffer.from(substitution.before));
    previous = end;
  }
  chunks.push(input.current.subarray(previous));
  const original = Buffer.concat(chunks);
  assert.equal(original.length, hazardStartupMigration.before.bytes, "reconstructed pre-startup source size");
  assert.equal(digest(original), input.expected, "only the two exact hazard-startup substitutions");
  return original;
}

type ResourceDepthInput = {
  path: string;
  expected: string;
  current: Buffer;
  snapshot: Buffer;
  index: number;
  receipt: { owner: string; path: string; bytes: Buffer };
};
type ResourceDepthReceipt = {
  version: number;
  owner: string;
  members: Array<{
    path: string;
    before: { bytes: number; sha256: string };
    after: { bytes: number; sha256: string };
    substitutions: Array<{ offset: number; before: string; after: string }>;
  }>;
};

function assertResourceDepthMigration(input: ResourceDepthInput) {
  assert.equal(input.path, resourceDepthMigration.path, "exact resource-depth migration path");
  assert.equal(input.expected, resourceDepthMigration.before.sha256, "original resource-depth sealed digest");
  assert.equal(input.index, 0, "exact resource-depth receipt member");
  assert.equal(input.receipt.owner, resourceDepthMigration.owner, "exact resource-depth receipt owner");
  assert.equal(input.receipt.path, resourceDepthMigration.receipt.path, "exact resource-depth receipt path");
  assert.equal(input.receipt.bytes.length, resourceDepthMigration.receipt.bytes, "reviewed resource-depth receipt size");
  assert.equal(digest(input.receipt.bytes), resourceDepthMigration.receipt.sha256, "reviewed resource-depth receipt digest");
  const receipt = JSON.parse(input.receipt.bytes.toString("utf8")) as ResourceDepthReceipt;
  assert.equal(receipt.version, 1, "resource-depth receipt version");
  assert.equal(receipt.owner, resourceDepthMigration.owner, "authenticated resource-depth receipt owner");
  assert.equal(receipt.members.length, 1, "one approved resource-depth member");
  const member = receipt.members[input.index]!;
  assert.equal(member.path, input.path, "authenticated resource-depth member path");
  assert.deepEqual(member.before, resourceDepthMigration.before, "authenticated resource-depth before binding");
  assert.deepEqual(member.after, resourceDepthMigration.after, "authenticated resource-depth after binding");
  assert.equal(input.current.length, member.after.bytes, "reviewed resource-depth source size");
  assert.equal(digest(input.current), member.after.sha256, "reviewed resource-depth source digest");
  assert.equal(input.snapshot.length, member.before.bytes, "original resource-depth snapshot size");
  assert.equal(digest(input.snapshot), input.expected, "original resource-depth snapshot digest");
  assert.equal(member.substitutions.length, 1, "one exact resource-depth block replacement");
  const substitution = member.substitutions[0]!;
  const replacement = Buffer.from(substitution.after);
  const end = substitution.offset + replacement.length;
  assert.ok(Number.isSafeInteger(substitution.offset) && substitution.offset >= 0 && end <= input.current.length, "bounded resource-depth replacement");
  assert.deepEqual(input.current.subarray(substitution.offset, end), replacement, "exact approved depth assertions and malformed control");
  const original = Buffer.concat([input.current.subarray(0, substitution.offset), Buffer.from(substitution.before), input.current.subarray(end)]);
  assert.equal(original.length, member.before.bytes, "reconstructed resource-depth source size");
  assert.equal(digest(original), input.expected, "only the exact approved resource-depth transformation");
  assert.deepEqual(original, input.snapshot, "unchanged historical resource-depth snapshot");
  return original;
}

function assertUnusedBindingMigration(path: string, expected: string, current: Buffer) {
  assert.equal(path, unusedBindingMigration.path, "exact unused-binding migration path");
  assert.equal(expected, unusedBindingMigration.before.sha256, "original unused-binding sealed digest");
  assert.equal(current.length, unusedBindingMigration.after.bytes, "reviewed unused-binding source size");
  assert.equal(digest(current), unusedBindingMigration.after.sha256, "reviewed unused-binding source digest");
  const chunks: Buffer[] = [];
  let previous = 0;
  for (const substitution of unusedBindingMigration.substitutions) {
    const after = Buffer.from(substitution.after);
    const end = substitution.offset + after.length;
    assert.ok(substitution.offset >= previous && end <= current.length, "ordered exact binding offsets");
    assert.deepEqual(current.subarray(substitution.offset, end), after, "exact reviewed binding spelling");
    chunks.push(current.subarray(previous, substitution.offset), Buffer.from(substitution.before));
    previous = end;
  }
  chunks.push(current.subarray(previous));
  const original = Buffer.concat(chunks);
  assert.equal(original.length, unusedBindingMigration.before.bytes, "original unused-binding source size");
  assert.equal(digest(original), expected, "only the two exact reviewed binding substitutions");
  return original;
}

function archivedCliSpellingSource(): Buffer {
  const bytes = readFileSync(new URL("./cli-before-input-modes.ts.txt", import.meta.url));
  assert.equal(bytes.length, 8581, "immutable pre-input-modes CLI image size");
  assert.equal(digest(bytes), "e347ee94fb27a848d1a3a6b2b4ef495a52d6cd345d7ff1590c31f998b4d5bcb5", "immutable pre-input-modes CLI image digest");
  return bytes;
}

function archivedSplitSpellingSource(): Buffer {
  // 408f126bbd corrected the live split arity cases. Keep the original spelling
  // migration authenticated independently of those current regressions.
  const bytes = readFileSync(new URL("./split-before-arity-correction.ts.txt", import.meta.url));
  assert.equal(bytes.length, 5456, "immutable pre-arity split image size");
  assert.equal(digest(bytes), "5e2a483d525454288b5737f8e70377b143de5a47c185423ff3982ad0383e2e9d", "immutable pre-arity split image digest");
  return bytes;
}

function archivedStreamingSource(): Buffer {
  const bytes = readFileSync(new URL("./streaming-before-input-modes.ts.txt", import.meta.url));
  assert.equal(bytes.length, 9023, "immutable pre-input-modes streaming image size");
  assert.equal(digest(bytes), "e33c599f03bfbd4fd5293013d145b85a321bfa65921059bc272cd86a7b7bf3b1", "immutable pre-input-modes streaming image digest");
  return bytes;
}

function archivedRawInputSource(): Buffer {
  // 2589b62280 added current decoder regressions; the historical limit migration
  // still authenticates its original input without freezing the live test file.
  const bytes = readFileSync(new URL("./raw-input-before-decoder-checkpoints.ts.txt", import.meta.url));
  assert.equal(bytes.length, 10479, "immutable pre-checkpoint raw-input image size");
  assert.equal(digest(bytes), "c8b0dd37664f94082a8c1c1ffef658bac86f118ba991276ebb627f1a5f984134", "immutable pre-checkpoint raw-input image digest");
  return bytes;
}

function assertSpellingMigration(migration: SpellingMigration, expected: string, current: Buffer, receiptBytes: Buffer) {
  const approved = spellingMigrations.find(entry => entry.path === migration.path);
  assert.ok(approved, "unapproved spelling migration path");
  assert.deepEqual(migration, approved, "exact spelling migration selector and deletions");
  const binding = repairReceipts[migration.receipt];
  assert.equal(receiptBytes.length, binding.bytes, "original repair receipt size");
  assert.equal(digest(receiptBytes), binding.sha256, "original repair receipt digest");
  const receipt = JSON.parse(receiptBytes.toString("utf8")) as {
    changed: Array<{ path: string; before: { bytes: number; sha256: string }; after: { bytes: number; sha256: string } }>;
    files: Array<{ path: string; predecessorBytes: number; predecessorSha256: string; bytes: number; sha256: string }>;
  };
  const helper = migration.receipt === "helper" ? receipt.files[migration.index] : undefined;
  const selected = helper ? {
    path: helper.path,
    before: { bytes: helper.predecessorBytes, sha256: helper.predecessorSha256 },
    after: { bytes: helper.bytes, sha256: helper.sha256 },
  } : receipt.changed[migration.index];
  assert.ok(selected, "repair receipt member exists");
  assert.equal(selected.path, migration.path, "repair receipt path association");
  assert.equal(selected.before.sha256, expected, "original sealed expected digest");
  assert.equal(current.length, selected.after.bytes, "reviewed current source size");
  assert.equal(digest(current), selected.after.sha256, "reviewed current source digest");
  const chunks: Buffer[] = [];
  let previous = 0;
  for (const [index, offset] of migration.deletions.entries()) {
    const position = offset - index;
    assert.ok(position >= previous && position <= current.length, "ordered exact deletion offset");
    chunks.push(current.subarray(previous, position), Buffer.from([92]));
    previous = position;
  }
  chunks.push(current.subarray(previous));
  const original = Buffer.concat(chunks);
  assert.equal(original.length, selected.before.bytes, "original source size");
  assert.equal(digest(original), expected, "only the exact reviewed backslash deletions");
  return original;
}

test("nearby native bytes remain frozen before the source fix", () => {
  const bytes = readFileSync(new URL("./native-frozen.json", import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "dd7a8d16d32ed2083e2fef49de2f9b59471aeb6b0ebe6959b38e3a42d7b35743");
});

test("frozen historical evidence and retained non-native canonical seals remain intact", context => {
  const evidenceBytes = readFileSync(new URL("./immutable-before.json", import.meta.url));
  assert.equal(digest(evidenceBytes), "3766803b4bd8cc39f014e13de881cda034515b1094436530cdfa6505750ce9e3", "original immutable manifest");
  const evidence = JSON.parse(evidenceBytes.toString("utf8")) as { files: Record<string, string> };
  const migrationBytes = readFileSync(new URL("../jq-grammar-canonical-plan/patch-manifest-v3.json", import.meta.url));
  assert.equal(digest(migrationBytes), "aae89dfeefab84c50ef91a84c1c1608d659c0037ac96eb93c5f828ab32c938ce", "eab1d48a90456c1c2cdeb9289b32f1ed62429137 manifest approved by 95966ca2006bfa9bb35353cbac0a14038089c4ba");
  const migration = JSON.parse(migrationBytes.toString("utf8")) as { files: Array<{
    path: string;
    beforeSha256: string | null;
    afterSha256: string;
    beforeSnapshot: string | null;
    afterSnapshot: string;
  }> };
  assert.equal(digest(readFileSync(new URL("../jq-grammar-seal-proposal/before-2026-08-27/evidence.test.ts.txt", import.meta.url))), "bc2b19133b926eccf2519885bb5ca7a16f9ce09e1fb1a9cda78b6c365a7710f8", "dated original seal test");
  const snapshots = new Map<string, Buffer>();
  for (const approved of migration.files) {
    if (approved.beforeSnapshot !== null) {
      const before = readFileSync(approved.beforeSnapshot);
      assert.equal(digest(before), approved.beforeSha256, approved.beforeSnapshot);
      snapshots.set(approved.beforeSnapshot, before);
    }
    const after = readFileSync(approved.afterSnapshot);
    assert.equal(digest(after), approved.afterSha256, approved.afterSnapshot);
    snapshots.set(approved.afterSnapshot, after);
  }
  const receipts = {
    test: readFileSync(new URL("./lint-repair-receipt-20260830.json", import.meta.url)),
    helper: readFileSync(new URL("./helper-spelling-receipt-20260830.json", import.meta.url)),
  };
  const depthReceipt = readFileSync(new URL("./resource-depth-receipt-644.json", import.meta.url));
  const compared = new Set<string>(), migrated = new Set<string>();
  const bindingMigrated = new Set<string>();
  const depthMigrated = new Set<string>();
  const hazardStartupMigrated = new Set<string>();
  const optionalHazardLimitsMigrated = new Set<string>();
  const optionalRawInputLimitMigrated = new Set<string>();
  const numericAsyncMigrated = new Set<string>();
  const evidenceLoaderMigrated = new Set<string>();
  function assertCurrent(path: string, expected: string, snapshot?: Buffer) {
    assert.ok(!compared.has(path), "duplicate current comparison");
    let current = path === resourceDepthMigration.path ? archivedHazardStartupSource()
      : path === "tests/commands/structured/cli.test.ts" ? archivedCliSpellingSource()
      : path === "tests/commands/structured-stress/split-increment/command.test.ts" ? archivedSplitSpellingSource()
      : path === "tests/commands/structured/streaming.test.ts" ? archivedStreamingSource()
      : path === "tests/commands/structured-stress/raw-input-safety.test.ts" ? archivedRawInputSource() : historicalFixture(path);
    if (path === "tests/commands/structured-stress/jq-42-independent-review/evidence.mjs") {
      // Authenticate the current manifest-based loader, then reconstruct its
      // original Git-based source for the unchanged historical seal.
      assert.equal(digest(current), "f14b9b50c5b7c52c8a91a0d59dbb09da86c7ecdf3c3add03ccfa67dddecbb995");
      current = Buffer.from(current.toString("utf8")
        .replace("bytesResult, digest, directory, root", "bytesResult, digest, directory, frozenFile")
        .replace("  // The sealed manifest authenticates the imported fixtures without requiring\n  // the original standalone repository's Git objects in release checkouts.\n", "")
        .replace("digest(readFileSync(join(root, item.path))), item.sha256, item.path", "digest(frozenFile(item.path)), item.sha256")
        .replace("readFileSync(join(root, cohort.path))", "frozenFile(cohort.path)"));
      assert.equal(digest(current), expected, "unchanged original evidence loader seal");
      evidenceLoaderMigrated.add(path);
    }
    if (path === "tests/commands/structured-stress/join-safety.test.ts") {
      // 408f126bbd corrected split arity; reconstruct the unchanged historical seal.
      assert.equal(digest(current), "60658b8a6ce5c2f8d45e56e0d05b3f4e3c4dab586111ec5585f0e520da63bdbb");
      current = Buffer.from(current.toString("utf8").replace('split(",";"g";0)', 'split(",";"g")'));
      assert.equal(digest(current), expected, "unchanged original join-safety seal");
    }
    if (path === "tests/commands/structured-stress/safety.test.ts") {
      // 66fbeb9c304 corrected assignment preflight cases and added named-input
      // coverage. Authenticate that exact update and reconstruct the old seal.
      assert.equal(digest(current), "3234ceaa951b928d373e7420ef538cefd74420143f601e79def05680482e0e45");
      let original = current.toString("utf8");
      original = original.replace("[['-c', '.[0:1]='], 3]", "[['-c', '.[0:1]=0'], 3]")
        .replace("[['-c', '.[]? |='], 3]", "[['-c', '.[]? |= 0'], 3]");
      const start = original.indexOf("for (const [source, input, status, stdout] of [");
      const end = original.indexOf("test('null input ignores invalid stdin", start);
      assert.ok(start >= 0 && end > start, "exact named-input coverage block");
      current = Buffer.from(original.slice(0, start) + original.slice(end));
      assert.equal(digest(current), expected, "unchanged original assignment preflight seal");
    }
    if (path === "tests/commands/structured/hazard-worker.ts") {
      // fe7a41a945 made these four former default limits explicit. Reconstruct
      // and authenticate the sealed source without altering historical evidence.
      assert.equal(digest(current), "3d85a35e79c0dbac8e6bcc8156dfdd95a5757938acacb981d4b8804e91a65fb7");
      let original = current.toString("utf8");
      for (const [addition, count] of [
        [', "", { limits: { maxAstDepth: 64 } }', 2],
        [', { limits: { maxDepth: 128 } }', 1],
        [', "", { limits: { maxValueBytes: 8 * 1024 * 1024, maxCollectionSize: 100000 } }', 1],
      ] as const) {
        assert.equal(original.split(addition).length - 1, count);
        original = original.split(addition).join("");
      }
      current = Buffer.from(original);
      assert.equal(digest(current), expected);
      optionalHazardLimitsMigrated.add(path);
    }
    if (path === "tests/commands/structured-stress/raw-input-safety.test.ts") {
      assert.equal(digest(current), "c8b0dd37664f94082a8c1c1ffef658bac86f118ba991276ebb627f1a5f984134");
      const source = current.toString("utf8"), updated = "assert.equal(options?.maxBytes, undefined)";
      assert.equal(source.split(updated).length, 2);
      current = Buffer.from(source.replace(updated, "assert.equal(options?.maxBytes, 64 * 1024 * 1024)"));
      assert.equal(digest(current), expected);
      optionalRawInputLimitMigrated.add(path);
    }
    if (path === numericAsyncMigration.path) {
      current = assertNumericAsyncMigration({ path, expected, current, ...(snapshot ? { snapshot } : {}) });
      numericAsyncMigrated.add(path);
    }
    if (path === resourceDepthMigration.path) {
      current = assertHazardStartupMigration({ path, expected: resourceDepthMigration.after.sha256, current });
      hazardStartupMigrated.add(path);
      assert.ok(snapshot, "resource-depth member retains its authenticated historical snapshot");
      current = assertResourceDepthMigration({
        path, expected, current, snapshot, index: 0,
        receipt: { owner: resourceDepthMigration.owner, path: resourceDepthMigration.receipt.path, bytes: depthReceipt },
      });
      depthMigrated.add(path);
    }
    if (path === unusedBindingMigration.path) {
      current = assertUnusedBindingMigration(path, expected, current);
      if (snapshot) assert.deepEqual(current, snapshot, "unchanged historical helper snapshot");
      bindingMigrated.add(path);
    }
    const repair = spellingMigrations.find(entry => entry.path === path);
    if (repair) {
      const original = assertSpellingMigration(repair, expected, current, receipts[repair.receipt]);
      if (snapshot) assert.deepEqual(original, snapshot, "unchanged historical snapshot");
      migrated.add(path);
    } else {
      assert.equal(digest(current), expected, path);
    }
    compared.add(path);
  }
  for (const approved of migration.files) assertCurrent(approved.path, approved.afterSha256, snapshots.get(approved.afterSnapshot));
  for (const [path, hash] of Object.entries(evidence.files)) {
    const approved = migration.files.find(file => file.path === path);
    if (approved) {
      assert.equal(approved.beforeSha256, hash, path);
      assert.notEqual(approved.beforeSnapshot, null, path);
      assert.equal(digest(readFileSync(approved.beforeSnapshot!)), hash, path);
    } else if (path !== "tests/commands/structured/oracle.test.ts" && path !== "tests/commands/structured/semantics.test.ts") {
      assertCurrent(path, hash);
    }
  }
  assert.equal(compared.size, 140, "135 current comparisons and five immutable test images");
  assert.deepEqual([...migrated].sort(), spellingMigrations.map(entry => entry.path).sort(), "only the four approved migrations");
  assert.equal(compared.size - migrated.size, 136, "retained comparisons outside spelling migrations, including archived resource and streaming images");
  assert.equal(snapshots.size, 23, "all original historical snapshots");
  assert.deepEqual([...bindingMigrated], [unusedBindingMigration.path], "only the reviewed unused-binding helper migration");
  assert.deepEqual([...depthMigrated], [resourceDepthMigration.path], "only the reviewed resource-depth fixture migration");
  assert.deepEqual([...hazardStartupMigrated], [hazardStartupMigration.path], "only the reviewed hazard-startup migration");
  assert.deepEqual([...optionalHazardLimitsMigrated], ["tests/commands/structured/hazard-worker.ts"], "only the explicit hazard-limit migration");
  assert.deepEqual([...optionalRawInputLimitMigrated], ["tests/commands/structured-stress/raw-input-safety.test.ts"], "only the omitted raw-input limit migration");
  assert.deepEqual([...numericAsyncMigrated], [numericAsyncMigration.path], "only the reviewed numeric async migration");
  assert.deepEqual([...evidenceLoaderMigrated], ["tests/commands/structured-stress/jq-42-independent-review/evidence.mjs"], "only the manifest-based evidence loader migration");
  const unchangedComparisons = compared.size - migrated.size - bindingMigrated.size - depthMigrated.size - numericAsyncMigrated.size - optionalHazardLimitsMigrated.size - optionalRawInputLimitMigrated.size - evidenceLoaderMigrated.size;
  assert.equal(unchangedComparisons, 130, "129 byte-unchanged current comparisons and one archived streaming image");
  context.diagnostic(JSON.stringify({ liveComparisons: compared.size - 5, archivedSplitImages: 1, archivedCliImages: 1, archivedResourceImages: 1, archivedStreamingImages: 1, archivedRawInputImages: 1, unchangedLiveComparisons: unchangedComparisons - 1, unchangedComparisons, spellingMigrations: migrated.size, historicalSnapshots: snapshots.size, unusedBindingMigrations: bindingMigrated.size, resourceDepthMigrations: depthMigrated.size, hazardStartupMigrations: hazardStartupMigrated.size, numericAsyncMigrations: numericAsyncMigrated.size, optionalHazardLimitsMigrations: optionalHazardLimitsMigrated.size, optionalRawInputLimitMigrations: optionalRawInputLimitMigrated.size, byteUnchangedComparisons: unchangedComparisons }));
});

type MigrationControl = { migration: SpellingMigration; expected: string; current: Buffer; receipt: Buffer };
const spellingControls: Array<[string, ((input: MigrationControl) => void) | null]> = [
  ["accepts the exact reviewed image", null],
  ["rejects a different receipt-member path", input => { input.migration.path = "tests/commands/tree/backends.test.ts"; }],
  ["rejects a wrong selector", input => { input.migration.index += 1; }],
  ["rejects altered deletion offsets", input => { input.migration.deletions = input.migration.deletions.map(offset => offset + 1); }],
  ["rejects receipt mutation", input => {
    input.receipt = Buffer.from(input.receipt);
    const firstByte = input.receipt[0];
    assert.ok(firstByte !== undefined, "receipt mutation requires a byte");
    input.receipt[0] = firstByte ^ 1;
  }],
  ["rejects additional same-size source edits", input => {
    input.current = Buffer.from(input.current);
    const firstByte = input.current[0];
    assert.ok(firstByte !== undefined, "source mutation requires a byte");
    input.current[0] = firstByte ^ 1;
  }],
  ["rejects extra source bytes", input => { input.current = Buffer.concat([input.current, Buffer.from("\n")]); }],
  ["rejects a changed historical expected digest", input => { input.expected = "0".repeat(64); }],
];

for (const migration of spellingMigrations) for (const [name, mutate] of spellingControls) test("reviewed spelling migration " + migration.path + " " + name, () => {
  const evidence = JSON.parse(readFileSync(new URL("./immutable-before.json", import.meta.url), "utf8")) as { files: Record<string, string> };
  const predecessor = JSON.parse(readFileSync(new URL("../jq-grammar-canonical-plan/patch-manifest-v3.json", import.meta.url), "utf8")) as { files: Array<{ path: string; afterSha256: string }> };
  const expected = predecessor.files.find(entry => entry.path === migration.path)?.afterSha256 ?? evidence.files[migration.path];
  assert.ok(typeof expected === "string", "historical expected digest exists");
  const input: MigrationControl = {
    migration: { ...migration, deletions: [...migration.deletions] },
    expected,
    current: migration.path === "tests/commands/structured/cli.test.ts" ? archivedCliSpellingSource()
      : migration.path === "tests/commands/structured-stress/split-increment/command.test.ts" ? archivedSplitSpellingSource() : historicalFixture(migration.path),
    receipt: readFileSync(new URL("./" + repairReceipts[migration.receipt].filename, import.meta.url)),
  };
  if (mutate) {
    mutate(input);
    assert.throws(() => assertSpellingMigration(input.migration, input.expected, input.current, input.receipt), { code: "ERR_ASSERTION" });
  } else {
    assert.doesNotThrow(() => assertSpellingMigration(input.migration, input.expected, input.current, input.receipt));
  }
});

for (const migration of spellingMigrations.slice(0, 2)) test("reviewed spelling migration " + migration.path + " rejects historical snapshot mutation", () => {
  const predecessor = JSON.parse(readFileSync(new URL("../jq-grammar-canonical-plan/patch-manifest-v3.json", import.meta.url), "utf8")) as { files: Array<{ path: string; afterSha256: string; afterSnapshot: string }> };
  const original = predecessor.files.find(entry => entry.path === migration.path)!;
  const snapshot = readFileSync(original.afterSnapshot);
  const firstByte = snapshot[0];
  assert.ok(firstByte !== undefined, "historical snapshot mutation requires a byte");
  snapshot[0] = firstByte ^ 1;
  const current = migration.path === "tests/commands/structured/cli.test.ts" ? archivedCliSpellingSource()
      : migration.path === "tests/commands/structured-stress/split-increment/command.test.ts" ? archivedSplitSpellingSource() : historicalFixture(migration.path);
  const restored = assertSpellingMigration(migration, original.afterSha256, current, readFileSync(new URL("./" + repairReceipts[migration.receipt].filename, import.meta.url)));
  assert.throws(() => assert.deepEqual(restored, snapshot), { code: "ERR_ASSERTION" });
});

type UnusedBindingControl = { path: string; expected: string; current: Buffer };
const unusedBindingControls: Array<[string, ((input: UnusedBindingControl) => void) | null]> = [
  ["reconstructs the unchanged sealed snapshot", null],
  ["rejects renaming only stdout", input => { input.current = Buffer.from(input.current.toString("utf8").replace("ignoredStderrBytes", "_stderrBytes")); }],
  ["rejects renaming only stderr", input => { input.current = Buffer.from(input.current.toString("utf8").replace("ignoredStdoutBytes", "_stdoutBytes")); }],
  ["rejects changed destructuring property names", input => { input.current = Buffer.from(input.current.toString("utf8").replace("stdoutBytes: ignoredStdoutBytes", "stderrBytes: ignoredStdoutBytes")); }],
  ["rejects use of the ignored binding", input => { input.current = Buffer.from(input.current.toString("utf8").replace("return result;", "return ignoredStdoutBytes;")); }],
  ["rejects a different source path", input => { input.path = "tests/commands/structured/cli.test.ts"; }],
  ["rejects same-size body drift", input => {
    input.current = Buffer.from(input.current.toString("utf8").replace("return result;", "return source;"));
    assert.equal(input.current.length, unusedBindingMigration.after.bytes);
  }],
  ["rejects incorrect same-size binding substitution", input => {
    input.current = Buffer.from(input.current.toString("utf8").replace("ignoredStdoutBytes", "ignoredStderrBytes"));
    assert.equal(input.current.length, unusedBindingMigration.after.bytes);
  }],
  ["rejects extra source bytes", input => { input.current = Buffer.concat([input.current, Buffer.from("\n")]); }],
  ["rejects a wrong original digest", input => { input.expected = "0".repeat(64); }],
  ["rejects the unreviewed original spelling", input => {
    input.current = Buffer.from(input.current.toString("utf8").replace("ignoredStdoutBytes", "_stdoutBytes").replace("ignoredStderrBytes", "_stderrBytes"));
  }],
];

for (const [name, mutate] of unusedBindingControls) test("reviewed unused-binding migration " + name, () => {
  const predecessor = JSON.parse(readFileSync(new URL("../jq-grammar-canonical-plan/patch-manifest-v3.json", import.meta.url), "utf8")) as {
    files: Array<{ path: string; afterSha256: string; afterSnapshot: string }>;
  };
  const original = predecessor.files.find(entry => entry.path === unusedBindingMigration.path)!;
  const input: UnusedBindingControl = {
    path: unusedBindingMigration.path,
    expected: original.afterSha256,
    current: historicalFixture(unusedBindingMigration.path),
  };
  if (mutate) {
    mutate(input);
    assert.throws(() => assertUnusedBindingMigration(input.path, input.expected, input.current), { code: "ERR_ASSERTION" });
  } else {
    const restored = assertUnusedBindingMigration(input.path, input.expected, input.current);
    const snapshot = readFileSync(original.afterSnapshot);
    assert.equal(digest(snapshot), unusedBindingMigration.before.sha256);
    assert.deepEqual(restored, snapshot, "unchanged historical helper snapshot");
    const firstByte = snapshot[0];
    assert.ok(firstByte !== undefined, "historical helper snapshot mutation requires a byte");
    snapshot[0] = firstByte ^ 1;
    assert.throws(() => assert.deepEqual(restored, snapshot), { code: "ERR_ASSERTION" });
  }
});

const numericAsyncControls: Array<[string, ((input: NumericAsyncInput) => void) | null]> = [
  ["reconstructs the original sealed bytes", null],
  ["rejects a different path", input => { input.path = unusedBindingMigration.path; }],
  ["rejects an aliased path", input => { input.path = "./" + input.path; }],
  ["rejects a changed old digest", input => { input.expected = "0".repeat(64); }],
  ["rejects same-size current byte mutation", input => { input.current[0] = input.current[0]! ^ 1; }],
  ["rejects changed operands", input => { input.current = Buffer.from(input.current.toString("utf8").replace('parseJson("[12.3400]", budget)', 'parseJson("[12.3401]", budget)')); }],
  ["rejects changed depth limits", input => { input.current = Buffer.from(input.current.toString("utf8").replace("maxDepth: 1", "maxDepth: 2")); }],
  ["rejects changed collection limits", input => { input.current = Buffer.from(input.current.toString("utf8").replace("maxCollectionSize: 1", "maxCollectionSize: 2")); }],
  ["rejects changed assertions", input => { input.current = Buffer.from(input.current.toString("utf8").replace("assert.equal(budget.value(value), 9)", "assert.equal(budget.value(value), 8)")); }],
  ["rejects extra edits", input => { input.current = Buffer.concat([input.current, Buffer.from("\n")]); }],
  ["rejects missing await", input => { input.current = Buffer.from(input.current.toString("utf8").replace("await stringify(value, budget)", "stringify(value, budget)")); }],
  ["rejects missing async", input => { input.current = Buffer.concat([input.current.subarray(0, 2020), input.current.subarray(2026)]); }],
  ["rejects changed snapshot bytes", input => { input.snapshot![0] = input.snapshot![0]! ^ 1; }],
];

for (const [name, mutate] of numericAsyncControls) test("reviewed numeric async migration " + name, () => {
  const evidence = JSON.parse(readFileSync(new URL("./immutable-before.json", import.meta.url), "utf8")) as { files: Record<string, string> };
  const expected = evidence.files[numericAsyncMigration.path];
  assert.equal(expected, numericAsyncMigration.before.sha256, "retained numeric source seal");
  const current = readFileSync(numericAsyncMigration.path);
  const snapshot = Buffer.from(current.toString("utf8")
    .replace('test("decimal metadata is scalar for depth and collection quotas", async () => {', 'test("decimal metadata is scalar for depth and collection quotas", () => {')
    .replace("assert.equal(await stringify(value, budget)", "assert.equal(stringify(value, budget)"));
  assert.equal(digest(snapshot), expected, "independently reconstructed control bytes match the retained seal");
  const input: NumericAsyncInput = { path: numericAsyncMigration.path, expected: expected!, current, snapshot };
  if (mutate) {
    mutate(input);
    assert.throws(() => assertNumericAsyncMigration(input), { code: "ERR_ASSERTION" });
  } else {
    assert.deepEqual(assertNumericAsyncMigration(input), snapshot);
    assert.deepEqual(assertNumericAsyncMigration({ path: input.path, expected: input.expected, current }), snapshot);
  }
});

const resourceDepthControls: Array<[string, ((input: ResourceDepthInput) => void) | null]> = [
  ["reconstructs the exact authenticated historical snapshot", null],
  ["rejects a different member", input => { input.index = 1; }],
  ["rejects a different source path", input => { input.path = "tests/commands/structured/cli.test.ts"; }],
  ["rejects an aliased source path", input => { input.path = "./" + input.path; }],
  ["rejects a changed old digest", input => { input.expected = "0".repeat(64); }],
  ["rejects a different receipt owner", input => { input.receipt.owner = "tests/commands/structured/cli.test.ts"; }],
  ["rejects a different receipt path", input => { input.receipt.path = "tests/commands/structured-stress/jq-42-review-fixes/lint-repair-receipt-20260830.json"; }],
  ["rejects an aliased receipt path", input => { input.receipt.path = "./" + input.receipt.path; }],
  ["rejects receipt mutation before parsing", input => { input.receipt.bytes[0] = 0; }],
  ["rejects extra receipt bytes", input => { input.receipt.bytes = Buffer.concat([input.receipt.bytes, Buffer.from("\n")]); }],
  ["rejects truncated receipt bytes", input => { input.receipt.bytes = input.receipt.bytes.subarray(1); }],
  ["rejects a rewritten receipt member path", input => {
    const receipt = JSON.parse(input.receipt.bytes.toString("utf8")) as ResourceDepthReceipt;
    receipt.members[0]!.path = "tests/commands/structured/cli.test.ts";
    input.receipt.bytes = Buffer.from(JSON.stringify(receipt, null, 2) + "\n");
  }],
  ["rejects a rewritten receipt selector offset", input => {
    const receipt = JSON.parse(input.receipt.bytes.toString("utf8")) as ResourceDepthReceipt;
    receipt.members[0]!.substitutions[0]!.offset++;
    input.receipt.bytes = Buffer.from(JSON.stringify(receipt, null, 2) + "\n");
  }],
  ["rejects a receipt with extra approved members", input => {
    const receipt = JSON.parse(input.receipt.bytes.toString("utf8")) as ResourceDepthReceipt;
    receipt.members.push(receipt.members[0]!);
    input.receipt.bytes = Buffer.from(JSON.stringify(receipt, null, 2) + "\n");
  }],
  ["rejects same-size source mutation", input => { input.current[0] = input.current[0]! ^ 1; }],
  ["rejects extra source edits", input => { input.current = Buffer.concat([input.current, Buffer.from("\n")]); }],
  ["rejects weakening the new status assertion", input => {
    input.current = Buffer.from(input.current.toString("utf8").replace("    assert.equal(result.exitCode, 5);", "    assert.equal(result.exitCode, 0);"));
    assert.equal(input.current.length, resourceDepthMigration.after.bytes);
  }],
  ["rejects restoring the malformed deep source", input => {
    input.current = Buffer.from(input.current.toString("utf8").replace('".a".repeat(1000)', '"." + ".a".repeat(1000)'));
    assert.notEqual(input.current.length, resourceDepthMigration.after.bytes);
  }],
  ["rejects altered malformed-control diagnostics", input => {
    input.current = Buffer.from(input.current.toString("utf8").replace("unexpected IDENT", "unexpected OTHER"));
    assert.equal(input.current.length, resourceDepthMigration.after.bytes);
  }],
  ["rejects original snapshot mutation", input => { input.snapshot[0] = input.snapshot[0]! ^ 1; }],
  ["rejects extra original snapshot bytes", input => { input.snapshot = Buffer.concat([input.snapshot, Buffer.from("\n")]); }],
  ["rejects the unreviewed original source image", input => { input.current = Buffer.from(input.snapshot); }],
];

for (const [name, mutate] of resourceDepthControls) test("reviewed resource-depth migration " + name, context => {
  const input: ResourceDepthInput = {
    path: resourceDepthMigration.path,
    expected: resourceDepthMigration.before.sha256,
    current: assertHazardStartupMigration({ path: resourceDepthMigration.path, expected: resourceDepthMigration.after.sha256, current: archivedHazardStartupSource() }),
    snapshot: readFileSync(resourceDepthMigration.snapshot),
    index: 0,
    receipt: {
      owner: resourceDepthMigration.owner,
      path: resourceDepthMigration.receipt.path,
      bytes: readFileSync(new URL("./resource-depth-receipt-644.json", import.meta.url)),
    },
  };
  if (mutate) {
    mutate(input);
    const parse = context.mock.method(JSON, "parse");
    assert.throws(() => assertResourceDepthMigration(input), { code: "ERR_ASSERTION" });
    if (input.path !== resourceDepthMigration.path || input.expected !== resourceDepthMigration.before.sha256 || input.index !== 0
      || input.receipt.owner !== resourceDepthMigration.owner || input.receipt.path !== resourceDepthMigration.receipt.path
      || input.receipt.bytes.length !== resourceDepthMigration.receipt.bytes || digest(input.receipt.bytes) !== resourceDepthMigration.receipt.sha256) {
      assert.equal(parse.mock.callCount(), 0, "reject unauthenticated receipt or selector before JSON parsing");
    }
  } else {
    assert.deepEqual(assertResourceDepthMigration(input), input.snapshot);
  }
});

const hazardStartupControls: Array<[string, ((input: HazardStartupInput) => void) | null]> = [
  ["reconstructs the exact prior depth repair", null],
  ["rejects a different source path", input => { input.path = "tests/commands/structured/cli.test.ts"; }],
  ["rejects an aliased source path", input => { input.path = "./" + input.path; }],
  ["rejects a changed prior digest", input => { input.expected = "0".repeat(64); }],
  ["rejects a changed child deadline", input => { input.current = Buffer.from(input.current.toString().replace("timeout: 1000", "timeout: 2000")); }],
  ["rejects a changed output cap", input => { input.current = Buffer.from(input.current.toString().replace("maxBuffer: 4096", "maxBuffer: 8192")); }],
  ["rejects changed scenario membership", input => { input.current = Buffer.from(input.current.toString().replace('"allocation", "cancel"', '"allocation", "source"')); }],
  ["rejects altered assertions", input => { input.current = Buffer.from(input.current.toString().replace("assert.equal(result.status, 0", "assert.equal(result.status, 1")); }],
  ["rejects altered worker source", input => { input.current = Buffer.from(input.current.toString().replace("./hazard-worker.ts", "./hazard-failed.ts")); }],
  ["rejects extra edits", input => { input.current = Buffer.concat([input.current, Buffer.from("\n")]); }],
];

for (const [name, mutate] of hazardStartupControls) test("reviewed hazard-startup migration " + name, () => {
  const input: HazardStartupInput = {
    path: hazardStartupMigration.path, expected: hazardStartupMigration.before.sha256,
    current: archivedHazardStartupSource(),
  };
  if (mutate) {
    const before = Buffer.from(input.current);
    mutate(input);
    assert.ok(input.path !== hazardStartupMigration.path || input.expected !== hazardStartupMigration.before.sha256 || !input.current.equals(before), "negative control must change its input");
    assert.throws(() => assertHazardStartupMigration(input), { code: "ERR_ASSERTION" });
  } else {
    const prior = assertHazardStartupMigration(input);
    assert.deepEqual(assertResourceDepthMigration({
      path: input.path, expected: resourceDepthMigration.before.sha256, current: prior,
      snapshot: readFileSync(resourceDepthMigration.snapshot), index: 0,
      receipt: { owner: resourceDepthMigration.owner, path: resourceDepthMigration.receipt.path, bytes: readFileSync(resourceDepthMigration.receipt.path) },
    }), readFileSync(resourceDepthMigration.snapshot));
  }
});
