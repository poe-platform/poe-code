import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
assert.equal(process.argv.length, 4, "Usage: node scripts/heif/build.mjs /path/to/archives /path/to/emcc");
const archives = resolve(process.argv[2]), compiler = resolve(process.argv[3]);
const output = mkdtempSync(resolve(root, "../../out/heif-build-")), prefix = join(output, "prefix");
const upstream = resolve(dirname(compiler), ".."), config = join(output, "em-config");
mkdirSync(join(output, "tmp"));
writeFileSync(config, `LLVM_ROOT = ${JSON.stringify(join(upstream, "bin"))}\nBINARYEN_ROOT = ${JSON.stringify(upstream)}\nNODE_JS = ${JSON.stringify(process.execPath)}\n`);
const env = { ...process.env, EMCC_CORES: "2", EM_CONFIG: config, EM_CACHE: join(output, "cache"), TMPDIR: join(output, "tmp"), PKG_CONFIG_LIBDIR: join(prefix, "lib/pkgconfig") };
function run(command, args) {
  const result = spawnSync(command, args, { env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
assert.ok(run(compiler, ["--version"]).startsWith("emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 4.0.13"));
for (const [name, hash] of [
  ["libheif-1.23.7.tar.gz", "f7483e818503ea6224c8863e4a56ac02c7089021a98472c811c12aa19faf2475"],
  ["libde265-1.0.16.tar.gz", "b92beb6b53c346db9a8fae968d686ab706240099cdd5aff87777362d668b0de7"],
  ["kvazaar-96aa3ed05a9a86b422d307b8618c91d12919bc73.tar.gz", "b460062a061eed28b4c5919ceef58fed7a3f12c7c80cf336ea4d6e23e3ae22ef"],
  ["libaom-3.12.1.tar.gz", "9e9775180dec7dfd61a79e00bda3809d43891aee6b2e331ff7f26986207ea22e"]
]) {
  const archive = join(archives, name);
  assert.equal(createHash("sha256").update(readFileSync(archive)).digest("hex"), hash);
  run("tar", ["-xf", archive, "-C", output]);
}
run("patch", ["--batch", "--forward", "--directory", join(output, "libheif-1.23.7"), "-p1", "-i", join(root, "scripts/heif/c-api-only.patch")]);
run("patch", ["--batch", "--forward", "--directory", join(output, "libheif-1.23.7"), "-p1", "-i", join(root, "scripts/heif/kvazaar-chroma.patch")]);
for (const [name, flags] of [
  ["libde265-1.0.16", ["-DENABLE_SDL=OFF", "-DENABLE_DECODER=OFF", "-DENABLE_ENCODER=OFF"]],
  ["kvazaar-96aa3ed05a9a86b422d307b8618c91d12919bc73", ["-DBUILD_TESTS=OFF", "-DBUILD_KVAZAAR_BINARY=OFF", "-DKVZ_BIT_DEPTHS=8", "-DCMAKE_C_FLAGS=-DKVZ_NO_SIMD", "-DCMAKE_HAVE_LIBC_PTHREAD=1", "-DLINUX=ON"]],
  ["libaom-3.12.1", ["-DAOM_TARGET_CPU=generic", "-DENABLE_DOCS=OFF", "-DENABLE_EXAMPLES=OFF", "-DENABLE_TESTS=OFF", "-DENABLE_TOOLS=OFF", "-DCONFIG_MULTITHREAD=0", "-DCONFIG_RUNTIME_CPU_DETECT=0", "-DCONFIG_WEBM_IO=0"]],
  ["libheif-1.23.7", ["-DCMAKE_FIND_ROOT_PATH=" + prefix, "-DWITH_LIBDE265=ON", "-DWITH_KVAZAAR=ON", "-DWITH_AOM_DECODER=ON", "-DWITH_AOM_ENCODER=ON", "-DWITH_X265=OFF", "-DWITH_X264=OFF", "-DWITH_OpenH264_DECODER=OFF", "-DWITH_EXAMPLES=OFF", "-DWITH_GDK_PIXBUF=OFF", "-DWITH_LIBSHARPYUV=OFF", "-DENABLE_PLUGIN_LOADING=OFF", "-DENABLE_MULTITHREADING_SUPPORT=OFF", "-DENABLE_PARALLEL_TILE_DECODING=OFF", "-DENABLE_EXPERIMENTAL_MINI_FORMAT=ON", "-DBUILD_TESTING=OFF"]]
]) {
  const build = join(output, name + "-build");
  run("cmake", ["-S", join(output, name), "-B", build, "-DCMAKE_TOOLCHAIN_FILE=" + join(dirname(compiler), "cmake/Modules/Platform/Emscripten.cmake"), "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_INSTALL_PREFIX=" + prefix, "-DBUILD_SHARED_LIBS=OFF", ...flags]);
  run("cmake", ["--build", build, "-j", "4"]);
  run("cmake", ["--install", build]);
}
const artifact = join(output, "runtime.js");
const exports = ["malloc", "free", "codec_error", "codec_close", "codec_decode", "codec_depth", "codec_oriented", "codec_width", "codec_height", "codec_pixels", "codec_stride", "codec_create", "codec_profile", "codec_clli", "codec_cicp", "codec_encode", "codec_output", "codec_output_size"];
run(join(dirname(compiler), "em++"), ["-O2", "-std=c++20", "-I" + join(prefix, "include"), join(root, "scripts/heif/codec.cpp"),
  ...["libheif.a", "libde265.a", "libkvazaar.a", "libaom.a"].map(name => join(prefix, "lib", name)),
  "-sWASM=0", "-sWASM_ASYNC_COMPILATION=0", "-sMODULARIZE=1", "-sEXPORT_ES6=1", "-sENVIRONMENT=web", "-sFILESYSTEM=0", "-sDYNAMIC_EXECUTION=0",
  "-sALLOW_MEMORY_GROWTH=1", "-sINITIAL_MEMORY=4194304", "-sMAXIMUM_MEMORY=268435456", "-sSTACK_SIZE=1048576", "-sMALLOC=emmalloc", "-sABORTING_MALLOC=0",
  "-sEXPORTED_FUNCTIONS=" + JSON.stringify(exports.map(name => "_" + name)), '-sEXPORTED_RUNTIME_METHODS=["HEAPU8"]', "-o", artifact]);
const code = readFileSync(artifact, "utf8"), entry = parse(code, { ecmaVersion: "latest", sourceType: "module" }).body[0];
assert.equal(entry.type, "FunctionDeclaration");
assert.equal(entry.async, true);
function check(node) {
  if (node !== entry && ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) return;
  assert.notEqual(node.type, "AwaitExpression");
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) { for (const child of value) if (child?.type) check(child); }
    else if (value?.type) check(value);
  }
}
check(entry);
assert.equal(code.slice(entry.start, entry.start + 6), "async ");
const licenses = ["libheif-1.23.7/COPYING", "libde265-1.0.16/COPYING", "kvazaar-96aa3ed05a9a86b422d307b8618c91d12919bc73/LICENSE", "libaom-3.12.1/LICENSE", "libaom-3.12.1/PATENTS"].map(name => name + "\n\n" + readFileSync(join(output, name), "utf8")).join("\n\n") +
  "\n\n" + ["Emscripten", "musl", "compiler-rt"].map(name => readFileSync(join(root, "scripts/heif/LICENSE." + name), "utf8")).join("\n\n");
writeFileSync(join(root, "LICENSE.heif"), licenses);
writeFileSync(join(root, "src/codecs/heif-runtime/runtime.js"), "/* eslint-disable */\n/*! Generated libheif 1.23.7 / libde265 1.0.16 / Kvazaar 96aa3ed / AOM 3.12.1. See scripts/heif/build.mjs.\n" + licenses.replaceAll("*/", "* /") + "\n*/\n" + code.slice(0, entry.start) + code.slice(entry.start + 6));
console.log("Generated src/codecs/heif-runtime/runtime.js; build inputs retained at " + output);
