import {execFileSync} from "node:child_process";
import {mkdir,readFile,writeFile,copyFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";

const root=fileURLToPath(new URL("..",import.meta.url));
const target=resolve(root,"../../out/vega-target");
execFileSync("cargo",["build","--manifest-path",resolve(root,"Cargo.toml"),"--locked","--offline","--release","--target","wasm32-unknown-unknown","--target-dir",target],{stdio:"inherit",env:{...process.env,RUSTFLAGS:[process.env.RUSTFLAGS,"-C link-arg=--max-memory=536870912"].filter(Boolean).join(" ")}});
const wasm=await readFile(resolve(target,"wasm32-unknown-unknown/release/vega_engine.wasm"));
await mkdir(resolve(root,"dist"),{recursive:true});
await writeFile(resolve(root,"dist/wasm.js"),`export const wasmBase64=${JSON.stringify(wasm.toString("base64"))};\n`);
await copyFile(resolve(root,"src/index.js"),resolve(root,"dist/index.js"));
await copyFile(resolve(root,"src/index.d.ts"),resolve(root,"dist/index.d.ts"));
