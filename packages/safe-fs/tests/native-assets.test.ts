import { describe, expect, it, vi } from "vitest";
import { Volume, createFsFromVolume } from "memfs";
import { createHash } from "node:crypto";
import { buildNativeAssets, copyNativeAssets, readBuiltNativeAssets, readNativeRegistry, parseNativeAssetArguments, mergeNativeAssets } from "../scripts/native-assets.mjs";

const registry = {
  version: 1, specifier: "#safe-fs-native-seek", directory: "native/fs-seek",
  source: "native/seek.c", loader: "native/loader.mjs", declaration: "src/native/loader.d.ts",
  napi: 6, maxBinaryBytes: 1048576,
  targets: [{ platform: "linux", arch: "x64", libc: "glibc", minimumLibc: "2.31" }],
};
const host = { platform: "linux", arch: "x64", libc: "glibc", libcVersion: "2.31" };
const headerNames = ["node_api.h", "node_api_types.h", "js_native_api.h", "js_native_api_types.h"];

function elf(required: string[], arch = 62) {
  const strings = Buffer.from("\0libc.so.6\0" + required.map(name => name + "\0").join(""));
  const versions = Math.ceil((256 + strings.length) / 8) * 8;
  const bytes = Buffer.alloc(versions + 16 + required.length * 16);
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  bytes.writeUInt16LE(3, 16); bytes.writeUInt16LE(arch, 18); bytes.writeUInt32LE(1, 20);
  bytes.writeBigUInt64LE(64n, 40); bytes.writeUInt16LE(64, 52);
  bytes.writeUInt16LE(64, 58); bytes.writeUInt16LE(3, 60);
  bytes.writeUInt32LE(3, 128 + 4);
  bytes.writeBigUInt64LE(256n, 128 + 24); bytes.writeBigUInt64LE(BigInt(strings.length), 128 + 32);
  bytes.set(strings, 256);
  if (required.length) {
    bytes.writeUInt32LE(0x6ffffffe, 192 + 4);
    bytes.writeBigUInt64LE(BigInt(versions), 192 + 24);
    bytes.writeBigUInt64LE(BigInt(16 + required.length * 16), 192 + 32);
    bytes.writeUInt32LE(1, 192 + 40);
    bytes.writeUInt16LE(1, versions); bytes.writeUInt16LE(required.length, versions + 2);
    bytes.writeUInt32LE(1, versions + 4); bytes.writeUInt32LE(16, versions + 8);
    let name = 11;
    required.forEach((value, index) => {
      const offset = versions + 16 + index * 16;
      bytes.writeUInt32LE(name, offset + 8);
      bytes.writeUInt32LE(index + 1 === required.length ? 0 : 16, offset + 12);
      name += value.length + 1;
    });
  }
  return bytes;
}

function fixture() {
  const volume = Volume.fromJSON({
    "/repo/packages/safe-fs/native/assets.json": JSON.stringify(registry),
    ...Object.fromEntries(["fuse_lowlevel.h", "fuse_common.h", "fuse_opt.h", "fuse_log.h", "libfuse_config.h"].map(name => ["/usr/include/fuse3/" + name, "fuse header " + name])),
    "/repo/packages/safe-fs/native/seek.c": "original native source",
    "/repo/packages/safe-fs/native/loader.mjs": "export const loadBinding = async () => ({});",
    "/repo/packages/safe-fs/src/native/loader.d.ts": "export declare function loadBinding(): Promise<unknown>;",
    "/repo/packages/safe-fs/dist/package.json": JSON.stringify({ type: "module", imports: { "#safe-fs-platform": { default: "./platform/node.js" } } }),
    "/usr/bin/cc": "compiler fixture",
    ...Object.fromEntries(headerNames.map(name => [`/headers/${name}`, `header ${name}`])),
  });
  const filesystem = createFsFromVolume(volume);
  const files = filesystem.promises as unknown as typeof import("node:fs/promises");
  const binary = elf(["GLIBC_2.4"]);
  const compile = vi.fn(async (_command: string, args: string[]) => {
    if (args.includes("--version")) return { stdout: "fixture compiler 1.0\n", stderr: "" };
    const output = args[args.indexOf("-o") + 1]!;
    const contents = elf(output.includes("-musl") ? [] : ["GLIBC_2.4"], output.includes("-arm64") ? 183 : 62);
    await files.writeFile(output, contents);
    return { stdout: "", stderr: "" };
  });
  const options = { rootDir: "/repo", files, host, fuseHeaders: "/usr/include/fuse3", headers: { directory: "/headers", version: "1.9.0" }, compile };
  return { volume, files, binary, compile, options };
}

describe("native build assets", () => {
  it.each([false, null, 0, "", undefined])("preserves falsey read failures over cleanup failures: %s", async reason => {
    const setup = fixture();
    const close = vi.fn().mockRejectedValue(new Error("cleanup"));
    vi.spyOn(setup.files, "open").mockResolvedValue({ stat: vi.fn().mockRejectedValue(reason), close } as never);
    await expect(readNativeRegistry({ rootDir: "/repo", files: setup.files })).rejects.toBe(reason);
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([false, null, 0, "", undefined])("preserves falsey compiler failures over staging cleanup failures: %s", async reason => {
    const setup = fixture();
    setup.compile.mockRejectedValueOnce(reason);
    const cleanup = vi.spyOn(setup.files, "rm").mockRejectedValue(new Error("cleanup"));
    await expect(buildNativeAssets(setup.options)).rejects.toBe(reason);
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("emits a bounded opaque binary and derived private mapping without replacing other imports", async () => {
    const setup = fixture();
    const result = await buildNativeAssets(setup.options);
    const output = "/repo/packages/safe-fs/dist/native/fs-seek";
    expect(await setup.files.readFile(`${output}/linux-x64-glibc.node`)).toEqual(Buffer.from(setup.binary));
    expect(result.manifest.targets).toMatchObject([{ ...registry.targets[0], size: setup.binary.length,
      sha256: createHash("sha256").update(setup.binary).digest("hex"), build: {headers: {version: "1.9.0"}, compiler: {path: "/usr/bin/cc"}} }]);
    const manifest = JSON.parse(await setup.files.readFile("/repo/packages/safe-fs/dist/package.json", "utf8"));
    expect(manifest.imports["#safe-fs-platform"]).toEqual({ default: "./platform/node.js" });
    expect(manifest.imports[registry.specifier]).toEqual({ types: "./native/fs-seek/loader.d.ts", workerd: "./node/native-seek-unavailable.js",
      browser: null, default: "./native/fs-seek/loader.mjs" });
    const invocation = setup.compile.mock.calls.find(([, args]) => args.includes("-o"))!;
    expect(invocation[0]).toBe("/usr/bin/cc");
    expect(invocation[1]).toContain("-DNAPI_VERSION=6");
    expect(invocation[1]).toContain("-D_FILE_OFFSET_BITS=64");
    expect((await setup.files.readdir("/repo/packages/safe-fs/dist")).filter(name => name.startsWith(".native-build-"))).toEqual([]);
  });

  it("copies exactly the source-consistent workspace closure and preserves nontext bytes", async () => {
    const setup = fixture();
    await buildNativeAssets(setup.options);
    await copyNativeAssets({ rootDir: "/repo", outDir: "/consumer/dist/safe-fs", files: setup.files });
    const directory = "/consumer/dist/safe-fs/native/fs-seek";
    expect((await setup.files.readdir(directory)).sort()).toEqual(["linux-x64-glibc.node", "loader.d.ts", "loader.mjs", "manifest.json"]);
    expect(await setup.files.readFile(`${directory}/linux-x64-glibc.node`)).toEqual(Buffer.from(setup.binary));
  });

  it.each(["../outside", "/outside", "native/../../outside", "native\\outside"])("rejects escaping registry directory %s before compilation", async directory => {
    const setup = fixture();
    await setup.files.writeFile("/repo/packages/safe-fs/native/assets.json", JSON.stringify({ ...registry, directory }));
    await expect(buildNativeAssets(setup.options)).rejects.toThrow();
    expect(setup.compile).not.toHaveBeenCalled();
  });

  it("rejects missing headers before compiler dispatch", async () => {
    const setup = fixture();
    await setup.files.unlink("/headers/node_api.h");
    await expect(buildNativeAssets(setup.options)).rejects.toThrow();
    expect(setup.compile).not.toHaveBeenCalled();
  });

  it("rejects symlinked source inputs", async () => {
    const setup = fixture();
    await setup.files.rename("/repo/packages/safe-fs/native/seek.c", "/outside.c");
    await setup.files.symlink("/outside.c", "/repo/packages/safe-fs/native/seek.c");
    await expect(buildNativeAssets(setup.options)).rejects.toThrow();
    expect(setup.compile).not.toHaveBeenCalled();
  });

  it.each(["binary", "loader", "source"])("rejects stale %s before copying", async kind => {
    const setup = fixture();
    await buildNativeAssets(setup.options);
    const filename = kind === "source" ? "/repo/packages/safe-fs/native/seek.c"
      : `/repo/packages/safe-fs/dist/native/fs-seek/${kind === "binary" ? "linux-x64-glibc.node" : "loader.mjs"}`;
    await setup.files.writeFile(filename, "changed");
    await expect(readBuiltNativeAssets({ rootDir: "/repo", files: setup.files })).rejects.toThrow();
  });

  it("keeps unsupported hosts portable without invoking a compiler", async () => {
    const setup = fixture();
    const result = await buildNativeAssets({ ...setup.options, host: { platform: "darwin", arch: "arm64" } });
    expect(result.manifest.targets).toEqual([]);
    expect(result.manifest.build).not.toHaveProperty("compiler");
    expect(setup.compile).not.toHaveBeenCalled();
  });

  it("preserves source-consistent foreign binaries when rebuilding and copying an unsupported target", async () => {
    const setup = fixture();
    await buildNativeAssets(setup.options);
    await copyNativeAssets({ rootDir: "/repo", outDir: "/consumer", files: setup.files });
    setup.compile.mockClear();
    await buildNativeAssets({ ...setup.options, host: { platform: "darwin", arch: "arm64" } });
    await copyNativeAssets({ rootDir: "/repo", outDir: "/consumer", files: setup.files });
    for (const directory of ["/repo/packages/safe-fs/dist/native/fs-seek", "/consumer/native/fs-seek"]) {
      expect((await setup.files.readdir(directory)).sort()).toEqual(["linux-x64-glibc.node", "loader.d.ts", "loader.mjs", "manifest.json"]);
    }
    expect(setup.compile).not.toHaveBeenCalled();
  });

  it("preserves unexpected files and registered binaries when publication admission fails", async () => {
    const setup = fixture();
    await buildNativeAssets(setup.options);
    const directory = "/repo/packages/safe-fs/dist/native/fs-seek";
    await setup.files.writeFile(`${directory}/unowned.node`, "preserve");
    await expect(buildNativeAssets({ ...setup.options, host: { platform: "darwin", arch: "arm64" } })).rejects.toThrow("unexpected native asset");
    expect(await setup.files.readFile(`${directory}/unowned.node`, "utf8")).toBe("preserve");
    expect(await setup.files.readFile(`${directory}/linux-x64-glibc.node`)).toEqual(Buffer.from(setup.binary));
  });

  it("does not publish an oversized compiler result", async () => {
    const setup = fixture();
    setup.compile.mockImplementation(async (_command, args) => {
      if (args.includes("-o")) await setup.files.writeFile(args[args.indexOf("-o") + 1]!, new Uint8Array(1048577));
      return { stdout: "compiler", stderr: "" };
    });
    await expect(buildNativeAssets(setup.options)).rejects.toThrow();
    await expect(setup.files.stat("/repo/packages/safe-fs/dist/native/fs-seek/manifest.json")).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("explicit portable asset build", () => {
  it("emits source-consistent portable assets on a supported host without compiler or headers", async () => {
    const setup = fixture(); await setup.files.unlink("/usr/bin/cc"); for (const name of headerNames) await setup.files.unlink("/headers/" + name);
    const result = await buildNativeAssets({ ...setup.options, portable: true });
    expect(result.manifest.targets).toEqual([]); expect(result.manifest.build).not.toHaveProperty("compiler"); expect(result.manifest.build).not.toHaveProperty("headers"); expect(setup.compile).not.toHaveBeenCalled();
    const built = await readBuiltNativeAssets({ rootDir: "/repo", files: setup.files }); expect(built.entries.map(entry => entry.name).sort()).toEqual(["loader.d.ts", "loader.mjs", "manifest.json"]);
  });
  it("never inspects host attributes in explicit portable mode", async () => {
    const setup = fixture(), inspect = vi.fn(() => { throw new Error("Unexpected host inspection"); });
    const result = await buildNativeAssets({ ...setup.options, portable: true, host: { get platform() { return inspect(); }, get arch() { return inspect(); }, get libc() { return inspect(); }, get libcVersion() { return inspect(); } } });
    expect(result.manifest.targets).toEqual([]); expect(inspect).not.toHaveBeenCalled(); expect(setup.compile).not.toHaveBeenCalled();
  });
  it("retires registered native binaries when explicitly rebuilding portable assets", async () => {
    const setup = fixture(); await buildNativeAssets(setup.options); setup.compile.mockClear();
    await buildNativeAssets({ ...setup.options, portable: true }); expect(setup.compile).not.toHaveBeenCalled();
    expect((await setup.files.readdir("/repo/packages/safe-fs/dist/native/fs-seek")).sort()).toEqual(["loader.d.ts", "loader.mjs", "manifest.json"]);
  });
  it("parses only the explicit portable switch and preserves native defaults", () => {
    expect(parseNativeAssetArguments([])).toEqual({ portable: false }); expect(parseNativeAssetArguments(["--portable"])).toEqual({ portable: true });
    for (const args of [["--unknown"], ["--portable", "--portable"], ["--portable=yes"]]) expect(() => parseNativeAssetArguments(args)).toThrow();
  });
});


describe("native platform build and foreign assets", () => {
  const mac = {platform: "darwin", arch: "arm64", minimumOS: "13.0"};
  const expanded = {...registry, targets: [...registry.targets, mac]};
  const macHost = {platform: "darwin", arch: "arm64", kernelRelease: "22.0.0"};
  const output = "/repo/packages/safe-fs/dist/native/fs-seek";

  it.each(["arm64", "x64"])("uses Darwin deployment and architecture flags for %s", async arch => {
    const setup = fixture();
    await setup.files.writeFile("/repo/packages/safe-fs/native/assets.json", JSON.stringify({...expanded, targets: [{...mac, arch}]}));
    const result = await buildNativeAssets({...setup.options, host: {...macHost, arch}});
    expect(result.manifest.targets).toMatchObject([{...mac, arch}]);
    const args = setup.compile.mock.calls.find(([,args]) => args.includes("-o"))![1];
    expect(args).toEqual(expect.arrayContaining(["-bundle", "-undefined", "dynamic_lookup", "-mmacosx-version-min=13.0", "-arch", arch === "x64" ? "x86_64" : "arm64"]));
    expect(args).not.toContain("-shared");
    expect(args).not.toContain("-B/usr/bin/");
  });

  it.each(["x64", "arm64"])("builds an explicitly identified musl %s host", async arch => {
    const setup = fixture();
    const target = {platform: "linux", arch, libc: "musl"};
    await setup.files.writeFile("/repo/packages/safe-fs/native/assets.json", JSON.stringify({...registry, targets: [target]}));
    const result = await buildNativeAssets({...setup.options, host: target});
    expect(result.manifest.targets).toMatchObject([target]);
  });

  it("retains source-consistent foreign assets across repeated host rebuilds", async () => {
    const setup = fixture();
    await setup.files.writeFile("/repo/packages/safe-fs/native/assets.json", JSON.stringify(expanded));
    await buildNativeAssets(setup.options);
    await buildNativeAssets({...setup.options, host: macHost});
    const foreign = await setup.files.readFile(`${output}/darwin-arm64.node`);
    await buildNativeAssets(setup.options);
    const result = await readBuiltNativeAssets({rootDir: "/repo", files: setup.files});
    expect(result.manifest.targets.map((target: {platform: string}) => target.platform).sort()).toEqual(["darwin", "linux"]);
    expect(await setup.files.readFile(`${output}/darwin-arm64.node`)).toEqual(foreign);
  });

  it("merges source-bound foreign targets and keeps them through a host rebuild", async () => {
    const setup = fixture();
    await setup.files.writeFile("/repo/packages/safe-fs/native/assets.json", JSON.stringify(expanded));
    await buildNativeAssets({...setup.options, host: macHost});
    await copyNativeAssets({rootDir: "/repo", outDir: "/foreign", files: setup.files});
    await buildNativeAssets({...setup.options, portable: true});
    await buildNativeAssets(setup.options);
    const merged = await mergeNativeAssets({rootDir: "/repo", fromDir: "/foreign/native/fs-seek", files: setup.files});
    expect(merged.manifest.targets).toHaveLength(2);
    await buildNativeAssets(setup.options);
    expect((await readBuiltNativeAssets({rootDir: "/repo", files: setup.files})).manifest.targets).toHaveLength(2);
  });

  it.each(["binary", "source", "loader", "declaration", "symlink"])("rejects foreign %s tampering without changing destination", async fault => {
    const setup = fixture();
    await setup.files.writeFile("/repo/packages/safe-fs/native/assets.json", JSON.stringify(expanded));
    await buildNativeAssets({...setup.options, host: macHost});
    await copyNativeAssets({rootDir: "/repo", outDir: "/foreign", files: setup.files});
    await buildNativeAssets({...setup.options, portable: true});
    await buildNativeAssets(setup.options);
    const before = await setup.files.readFile(`${output}/manifest.json`);
    const foreign = "/foreign/native/fs-seek";
    if (fault === "binary") await setup.files.writeFile(`${foreign}/darwin-arm64.node`, "tampered");
    else if (fault === "symlink") {
      await setup.files.rename(`${foreign}/darwin-arm64.node`, "/untrusted.node");
      await setup.files.symlink("/untrusted.node", `${foreign}/darwin-arm64.node`);
    } else {
      const manifest = JSON.parse(await setup.files.readFile(`${foreign}/manifest.json`, "utf8"));
      manifest.build[`${fault}Sha256`] = "0".repeat(64);
      await setup.files.writeFile(`${foreign}/manifest.json`, JSON.stringify(manifest));
    }
    await expect(mergeNativeAssets({rootDir: "/repo", fromDir: foreign, files: setup.files})).rejects.toThrow();
    expect(await setup.files.readFile(`${output}/manifest.json`)).toEqual(before);
  });

  it("rejects stale or corrupt retained foreign assets instead of deleting them", async () => {
    const setup = fixture();
    await setup.files.writeFile("/repo/packages/safe-fs/native/assets.json", JSON.stringify(expanded));
    await buildNativeAssets({...setup.options, host: macHost});
    const before = await setup.files.readFile(`${output}/darwin-arm64.node`);
    await setup.files.writeFile("/repo/packages/safe-fs/native/seek.c", "new source");
    await expect(buildNativeAssets(setup.options)).rejects.toThrow("foreign native assets must be rebuilt");
    expect(await setup.files.readFile(`${output}/darwin-arm64.node`)).toEqual(before);
  });

  it("accepts one explicit merge directory and rejects malformed merge arguments", () => {
    expect(parseNativeAssetArguments(["--merge", "/foreign"])).toEqual({fromDir: "/foreign"});
    for (const args of [["--merge"], ["--merge", ""], ["--merge", "/foreign", "--portable"]]) expect(() => parseNativeAssetArguments(args)).toThrow();
  });

  it("rejects conflicting source-consistent bytes for an existing target", async () => {
    const setup = fixture();
    await buildNativeAssets(setup.options);
    await copyNativeAssets({rootDir: "/repo", outDir: "/foreign", files: setup.files});
    const foreign = "/foreign/native/fs-seek";
    const before = await setup.files.readFile(`${output}/manifest.json`);
    const replacement = elf(["GLIBC_2.2.5"]);
    const manifest = JSON.parse(await setup.files.readFile(`${foreign}/manifest.json`, "utf8"));
    manifest.targets[0].size = replacement.length;
    manifest.targets[0].sha256 = createHash("sha256").update(replacement).digest("hex");
    await setup.files.writeFile(`${foreign}/linux-x64-glibc.node`, replacement);
    await setup.files.writeFile(`${foreign}/manifest.json`, JSON.stringify(manifest));
    await expect(mergeNativeAssets({rootDir: "/repo", fromDir: foreign, files: setup.files})).rejects.toThrow("conflicting native target assets");
    expect(await setup.files.readFile(`${output}/manifest.json`)).toEqual(before);
  });

  it("rejects source replacement during a foreign merge before publishing", async () => {
    const setup = fixture();
    await buildNativeAssets(setup.options);
    await copyNativeAssets({rootDir: "/repo", outDir: "/foreign", files: setup.files});
    const before = await setup.files.readFile(`${output}/manifest.json`);
    const open = setup.files.open.bind(setup.files);
    vi.spyOn(setup.files, "open").mockImplementation(async (...args) => {
      if (args[0] === "/foreign/native/fs-seek/linux-x64-glibc.node")
        await setup.files.writeFile("/repo/packages/safe-fs/native/seek.c", "source changed during merge");
      return open(...args);
    });
    await expect(mergeNativeAssets({rootDir: "/repo", fromDir: "/foreign/native/fs-seek", files: setup.files})).rejects.toThrow("native source changed during merge");
    expect(await setup.files.readFile(`${output}/manifest.json`)).toEqual(before);
  });

});


describe("ELF runtime version requirements", () => {
  it.each(["GLIBC_2.32", "GLIBC_2.34", "GLIBC_PRIVATE", "GLIBC_ABI_DT_RELR"])("rejects %s despite a declared glibc 2.31 floor", async version => {
    const setup = fixture();
    setup.compile.mockImplementation(async (_command, args) => {
      if (args.includes("-o")) await setup.files.writeFile(args[args.indexOf("-o") + 1]!, elf(["GLIBC_2.4", version]));
      return {stdout: "compiler", stderr: ""};
    });
    await expect(buildNativeAssets(setup.options)).rejects.toThrow("GLIBC");
    await expect(setup.files.stat("/repo/packages/safe-fs/dist/native/fs-seek/manifest.json")).rejects.toMatchObject({code: "ENOENT"});
  });

  it("accepts an exact GLIBC 2.31 requirement with older three-part versions", async () => {
    const setup = fixture();
    setup.compile.mockImplementation(async (_command, args) => {
      if (args.includes("-o")) await setup.files.writeFile(args[args.indexOf("-o") + 1]!, elf(["GLIBC_2.2.5", "GLIBC_2.31"]));
      return {stdout: "compiler", stderr: ""};
    });
    expect((await buildNativeAssets(setup.options)).manifest.targets).toHaveLength(1);
  });

  it("rejects a digest-consistent foreign binary requiring a newer GLIBC", async () => {
    const setup = fixture();
    await buildNativeAssets(setup.options);
    await copyNativeAssets({rootDir: "/repo", outDir: "/foreign", files: setup.files});
    const directory = "/foreign/native/fs-seek";
    const bytes = elf(["GLIBC_2.34"]);
    const manifest = JSON.parse(await setup.files.readFile(`${directory}/manifest.json`, "utf8"));
    manifest.targets[0].size = bytes.length;
    manifest.targets[0].sha256 = createHash("sha256").update(bytes).digest("hex");
    await setup.files.writeFile(`${directory}/linux-x64-glibc.node`, bytes);
    await setup.files.writeFile(`${directory}/manifest.json`, JSON.stringify(manifest));
    await expect(mergeNativeAssets({rootDir: "/repo", fromDir: directory, files: setup.files})).rejects.toThrow("GLIBC");
  });

  it("rejects GLIBC requirements on a claimed musl asset", async () => {
    const setup = fixture();
    const target = {platform: "linux", arch: "x64", libc: "musl"};
    await setup.files.writeFile("/repo/packages/safe-fs/native/assets.json", JSON.stringify({...registry, targets: [target]}));
    setup.compile.mockImplementation(async (_command, args) => {
      if (args.includes("-o")) await setup.files.writeFile(args[args.indexOf("-o") + 1]!, elf(["GLIBC_2.4"]));
      return {stdout: "compiler", stderr: ""};
    });
    await expect(buildNativeAssets({...setup.options, host: target})).rejects.toThrow("GLIBC");
  });

  it.each(["class", "arch", "offset", "cycle"])("rejects malformed ELF %s before publication", async fault => {
    const setup = fixture();
    const bytes = elf(["GLIBC_2.4"]);
    if (fault === "class") bytes[4] = 1;
    else if (fault === "arch") bytes.writeUInt16LE(183, 18);
    else if (fault === "offset") bytes.writeBigUInt64LE(0xffffffffffffffffn, 40);
    else bytes.writeUInt32LE(16, bytes.length - 4);
    setup.compile.mockImplementation(async (_command, args) => {
      if (args.includes("-o")) await setup.files.writeFile(args[args.indexOf("-o") + 1]!, bytes);
      return {stdout: "compiler", stderr: ""};
    });
    await expect(buildNativeAssets(setup.options)).rejects.toThrow("ELF");
  });
});

it("records libfuse build headers and links the dynamic optional kernel host", async () => {
  const setup = fixture();
  await buildNativeAssets(setup.options);
  const manifest = JSON.parse(await setup.files.readFile("/repo/packages/safe-fs/dist/native/fs-seek/manifest.json", "utf8"));
  expect(Object.keys(manifest.targets[0].build.headers.files)).toContain("fuse_lowlevel.h");
  const arguments_ = setup.compile.mock.calls.find(([, args]) => args.includes("-o"))![1];
  expect(arguments_).toEqual(expect.arrayContaining(["-pthread", "-ldl", "-I/usr/include/fuse3"]));
});

it("builds with libfuse 3 headers that predate libfuse_config.h", async () => {
  const setup = fixture();
  await setup.files.unlink("/usr/include/fuse3/libfuse_config.h");
  await buildNativeAssets(setup.options);
  const manifest = JSON.parse(await setup.files.readFile("/repo/packages/safe-fs/dist/native/fs-seek/manifest.json", "utf8"));
  expect(manifest.targets).toHaveLength(1);
  expect(manifest.targets[0].build.headers.files).not.toHaveProperty("libfuse_config.h");
});
it("rejects libfuse headers changed while compiling", async () => {
  const setup = fixture();
  const original = setup.options.compile;
  await expect(buildNativeAssets({ ...setup.options, compile: async (...args: Parameters<typeof original>) => {
    const result = await original(...args);
    if (args[1].includes("-o")) await setup.files.writeFile("/usr/include/fuse3/fuse_lowlevel.h", "changed");
    return result;
  } })).rejects.toThrow("native header changed during compilation");
});

it("uses the build-only header override while retaining header content authentication", async () => {
  const setup = fixture();
  const previous = process.env.SAFE_FS_FUSE_HEADERS;
  try {
    process.env.SAFE_FS_FUSE_HEADERS = "/pinned-fuse";
    await setup.files.mkdir("/pinned-fuse", { recursive: true });
    for (const name of ["fuse_lowlevel.h", "fuse_common.h", "fuse_opt.h", "fuse_log.h", "libfuse_config.h"])
      await setup.files.writeFile("/pinned-fuse/" + name, await setup.files.readFile("/usr/include/fuse3/" + name));
    const { fuseHeaders: ignoredFixtureHeaders, ...options } = setup.options;
    await buildNativeAssets(options);
    const arguments_ = setup.compile.mock.calls.find(([, args]) => args.includes("-o"))![1];
    expect(arguments_).toContain("-I/pinned-fuse");
    const manifest = JSON.parse(await setup.files.readFile("/repo/packages/safe-fs/dist/native/fs-seek/manifest.json", "utf8"));
    expect(Object.keys(manifest.targets[0].build.headers.files)).toContain("fuse_lowlevel.h");
  } finally {
    if (previous === undefined) delete process.env.SAFE_FS_FUSE_HEADERS;
    else process.env.SAFE_FS_FUSE_HEADERS = previous;
  }
});
