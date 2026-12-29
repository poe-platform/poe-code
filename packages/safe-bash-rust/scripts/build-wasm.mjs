import { build } from "esbuild";
import { adapterBytes } from "../src/stream-adapter.js";
import { resolveCargoTargetDirectory } from "../../mcp-protocol-rust/scripts/cargo-target.mjs";
import { spawnSync } from "node:child_process";
import { cpSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.resolve(pkgDir, "../..");
const targetDir = resolveCargoTargetDirectory(repoRoot);
const manifest = path.join(pkgDir, "Cargo.toml");

const res = spawnSync(
  "cargo",
  [
    "rustc",
    "--lib",
    "--crate-type",
    "cdylib",
    "--target",
    "wasm32-unknown-unknown",
    "--release",
    "--locked",
    "--manifest-path",
    manifest,
  ],
  {
    cwd: pkgDir,
    env: { ...process.env, CARGO_TARGET_DIR: targetDir },
    stdio: "inherit",
  },
);

if (res.status !== 0) {
  process.exit(res.status ?? 1);
}

const distDir = path.join(pkgDir, "dist");
mkdirSync(distDir, { recursive: true });
const wasmSrc = path.join(
  targetDir,
  "wasm32-unknown-unknown",
  "release",
  "safe_bash_rust.wasm",
);
copyFileSync(wasmSrc, path.join(distDir, "safe_bash_rust.wasm"));
for (const file of ["index.js", "node-platform.js", "stream-adapter.js", "fuse-bridge.js", "fuse-driver.js", "fuse-host.js", "zip-descriptor.js", "fuse-refs.js", "fuse-sources.js", "fuse-wire.js"]) {
  copyFileSync(path.join(pkgDir, "src", file), path.join(distDir, file));
}
writeFileSync(path.join(distDir, "stream-adapter.wasm"), adapterBytes);
await build({
  entryPoints: [path.join(pkgDir, "src/index.js")], outfile: path.join(distDir, "workerd.js"),
  bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", target: "es2022",
  external: ["*.wasm", "@poe-code/safe-fs/*"],
});
await build({
  entryPoints: [path.join(pkgDir, "src/browser.js")], outfile: path.join(distDir, "browser.js"),
  bundle: true, platform: "browser", format: "esm", target: "es2022",
  external: ["@poe-code/safe-fs/*"],
});
for (const file of ["index.d.ts", "browser.d.ts"]) {
  copyFileSync(path.join(pkgDir, "src", file), path.join(distDir, file));
}
copyFileSync(path.join(pkgDir, "../pdf-ast-rust/LICENSE.SHAPING"), path.join(distDir, "LICENSE.SHAPING"));
copyFileSync(path.join(pkgDir, "LICENSE.UNICODE"), path.join(distDir, "LICENSE.UNICODE"));
copyFileSync(path.join(pkgDir, "../lua-rust/LICENSE.LUA"), path.join(distDir, "LICENSE.LUA"));
copyFileSync(path.join(pkgDir, "../lua-rust/LICENSE.SPRINTF"), path.join(distDir, "LICENSE.SPRINTF"));
copyFileSync(path.join(pkgDir, "LICENSE.BZIP2"), path.join(distDir, "LICENSE.BZIP2"));
copyFileSync(path.join(pkgDir, "LICENSE.PDFJS"), path.join(distDir, "LICENSE.PDFJS"));
copyFileSync(path.join(pkgDir, "LICENSE.JPEG2000"), path.join(distDir, "LICENSE.JPEG2000"));
copyFileSync(path.join(pkgDir, "src/commands/pdf_cmaps/LICENSE"), path.join(distDir, "LICENSE.ADOBE"));
for (const license of ["LICENSE.Liberation", "LICENSE.DejaVu", "LICENSE.NotoSansSC"]) {
  copyFileSync(path.join(pkgDir, "../pdf-ast-rust/src/fonts", license), path.join(distDir, license));
}
copyFileSync(path.join(pkgDir, "../terminal-png-rust/LICENSE.FONT"), path.join(distDir, "LICENSE.JetBrainsMono"));
copyFileSync(path.join(pkgDir, "LICENSE.WAVPACK"), path.join(distDir, "LICENSE.WAVPACK"));
copyFileSync(path.join(pkgDir, "LICENSE.EXR"), path.join(distDir, "LICENSE.EXR"));
copyFileSync(path.join(pkgDir, "LICENSE.AAC"), path.join(distDir, "LICENSE.AAC"));
copyFileSync(path.join(pkgDir, "LICENSE.H264"), path.join(distDir, "LICENSE.H264"));
copyFileSync(path.join(pkgDir, "LICENSE.AUDIO-CODECS"), path.join(distDir, "LICENSE.AUDIO-CODECS"));
copyFileSync(path.join(pkgDir, "LICENSE.AMR"), path.join(distDir, "LICENSE.AMR"));
copyFileSync(path.join(pkgDir, "LICENSE.GNUMERIC"), path.join(distDir, "LICENSE.GNUMERIC"));
copyFileSync(path.join(pkgDir, "LICENSE.GLIB"), path.join(distDir, "LICENSE.GLIB"));
copyFileSync(path.join(pkgDir, "LICENSE.POPPLER"), path.join(distDir, "LICENSE.POPPLER"));
for (const license of ["LICENSE.IronCalc", "LICENSE.Univer", "LICENSE.XlsxWriter", "LICENSE.OpenOffice", "NOTICE.OpenOffice", "LICENSE.Boost", "LICENSE.Sun", "LICENSE.LibreOffice", "LICENSE.ClosedXML", "LICENSE.PhpSpreadsheet"]) {
  copyFileSync(path.join(pkgDir, "src/commands/spreadsheet", license), path.join(distDir, license));
}
for (const notice of ["LICENSE.ApachePOI", "NOTICE.ApachePOI"]) {
  copyFileSync(path.join(pkgDir, "../office-package-rust", notice), path.join(distDir, notice));
}
// LGPL recipients can rebuild and replace the linked Rust library, including
// its path and registry dependencies, without access to this checkout.
const metadata = spawnSync("cargo", ["metadata", "--format-version", "1", "--locked", "--manifest-path", manifest], {cwd: pkgDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024});
if (metadata.status !== 0) throw new Error(metadata.stderr || "Cargo source metadata failed");
const sourceDir = path.join(distDir, "rust-source");
rmSync(sourceDir, {recursive: true, force: true});
for (const pkg of JSON.parse(metadata.stdout).packages) {
  if (pkg.source !== null) continue;
  const from = path.dirname(pkg.manifest_path);
  const to = path.join(sourceDir, path.relative(repoRoot, from));
  mkdirSync(to, {recursive: true});
  for (const file of ["Cargo.toml", "Cargo.lock", "build.rs", "src", "assets", ...readdirSync(from).filter(name => name === "LICENSE" || name.startsWith("LICENSE.") || name === "NOTICE" || name.startsWith("NOTICE."))]) {
    if (existsSync(path.join(from, file))) cpSync(path.join(from, file), path.join(to, file), {recursive: true});
  }
}
const nodeDirectory = path.join(repoRoot, "packages/safe-bash-command-node");
const nodeSource = path.join(sourceDir, "packages/safe-bash-command-node");
cpSync(path.join(nodeDirectory, "engine"), path.join(nodeSource, "engine"), {recursive: true});
mkdirSync(path.join(nodeSource, "native"), {recursive: true});
const nodeAssets = existsSync(path.join(nodeDirectory, "dist/native/snapshot.bin")) && existsSync(path.join(nodeDirectory, "dist/platform/node.wasm"))
  ? path.join(nodeDirectory, "dist/native")
  : path.join(repoRoot, "node_modules/safe-bash-command-node/dist/native");
cpSync(nodeAssets, path.join(nodeSource, "native"), {recursive: true});
// The saved heap contains engine-specific pointers; keep its engine alongside it.
copyFileSync(path.join(nodeAssets, "../platform/node.wasm"), path.join(nodeSource, "engine/quickjs.wasm"));
copyFileSync(path.join(nodeAssets, "../platform/engine.mjs"), path.join(nodeSource, "engine/loader.mjs"));
copyFileSync(path.join(nodeSource, "native/LICENSES.txt"), path.join(distDir, "LICENSE.NODE"));
copyFileSync(path.join(nodeSource, "native/LICENSES.txt"), path.join(nodeSource, "LICENSE.NODE"));
for (const file of [
  "packages/safe-bash-command-gh/src/config-defaults.json",
  "packages/safe-bash-command-ruby/src/threads.rb",
  "packages/safe-bash-command-libvips-wasm/src/native.rs",
]) {
  mkdirSync(path.dirname(path.join(sourceDir, file)), {recursive: true});
  copyFileSync(path.join(repoRoot, file), path.join(sourceDir, file));
}
const vendor = spawnSync("cargo", ["vendor", "--locked", "--versioned-dirs", "--manifest-path", manifest, "vendor"], {cwd: sourceDir, encoding: "utf8"});
if (vendor.status !== 0) throw new Error(vendor.stderr || "Cargo source vendoring failed");
mkdirSync(path.join(sourceDir, ".cargo"), {recursive: true});
writeFileSync(path.join(sourceDir, ".cargo/config.toml"), vendor.stdout);
