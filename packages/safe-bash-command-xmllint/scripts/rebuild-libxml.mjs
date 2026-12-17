import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, writeFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

assert.equal(process.argv.length, 4, "Usage: node scripts/rebuild-libxml.mjs /path/to/emcc /path/to/libxml2-2.13.8.tar.xz");
const root = fileURLToPath(new URL("../", import.meta.url));
const compiler = resolve(process.argv[2]), archive = resolve(process.argv[3]);
assert.ok(execFileSync(compiler, ["--version"], { encoding: "utf8" }).startsWith("emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 4.0.13"));
// https://download.gnome.org/sources/libxml2/2.13/libxml2-2.13.8.tar.xz
assert.equal(createHash("sha256").update(readFileSync(archive)).digest("hex"), "277294cb33119ab71b2bc81f2f445e9bc9435b893ad15bb2cd2b0e859a0ee84a");
const output = resolve(root, "../../out");
mkdirSync(output, { recursive: true });
const work = mkdtempSync(join(output, "xmllint-build-"));
try {
  execFileSync("tar", ["-xf", archive, "-C", work]);
  const cwd = join(work, "libxml2-2.13.8");
  const env = { ...process.env, CFLAGS: "-O2", TMPDIR: work };
  execFileSync(join(dirname(compiler), "emconfigure"), ["./configure", "--host=wasm32-unknown-emscripten", "--disable-shared", "--enable-static",
    "--without-python", "--without-http", "--without-ftp", "--without-zlib", "--without-lzma", "--without-iconv",
    "--without-threads", "--without-modules", "--without-readline"], { cwd, env, stdio: "inherit" });
  execFileSync(join(dirname(compiler), "emmake"), ["make", "-j4", "libxml2.la"], { cwd, env, stdio: "inherit" });
  const vendor = join(root, "vendor");
  mkdirSync(vendor, { recursive: true });
  execFileSync(compiler, ["-O2", "xmllint.c", ".libs/libxml2.a", "-Iinclude", "-I.",
    "-sENVIRONMENT=web", "-sMODULARIZE=1", "-sEXPORT_ES6=1", "-sIMPORTED_MEMORY=1",
    "-sALLOW_MEMORY_GROWTH=1", "-sINITIAL_MEMORY=16777216", "-sMAXIMUM_MEMORY=33554432", "-sSTACK_SIZE=1048576",
    "-sINVOKE_RUN=0", "-sEXIT_RUNTIME=0", "-sABORTING_MALLOC=0",
    '-sEXPORTED_FUNCTIONS=["_main","_malloc"]', '-sEXPORTED_RUNTIME_METHODS=["FS","HEAPU32","HEAPU8","stringToUTF8","lengthBytesUTF8"]',
    "-o", join(vendor, "libxml.mjs")], { cwd, env, stdio: "inherit" });
  const notices = [readFileSync(join(cwd, "Copyright"), "utf8")];
  for (const name of ["dict.c", "list.c"]) {
    const source = readFileSync(join(cwd, name), "utf8");
    notices.push(source.slice(0, source.indexOf("*/") + 2));
  }
  writeFileSync(join(vendor, "LICENSE.libxml2"), notices.join("\n\n") + "\n");
  copyFileSync(join(dirname(compiler), "LICENSE"), join(vendor, "LICENSE.emscripten"));
} finally { rmSync(work, { recursive: true, force: true }); }
