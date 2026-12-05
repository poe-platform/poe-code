import {execFileSync} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {resolveCargoTargetDirectory} from '../../mcp-protocol-rust/scripts/cargo-target.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const target = resolveCargoTargetDirectory(resolve(root, '../..'));
execFileSync('cargo', ['rustc', '--manifest-path', resolve(root, 'Cargo.toml'), '--locked', '--offline', '--lib', '--crate-type', 'cdylib', '--features', 'wasm', '--release', '--target', 'wasm32-unknown-unknown', '--target-dir', target], {stdio: 'inherit'});
const wasm = await readFile(resolve(target, 'wasm32-unknown-unknown/release/safe_bash_command_ffmpeg.wasm'));
await mkdir(resolve(root, 'dist'), {recursive: true});
await writeFile(resolve(root, 'dist/morphology.wasm'), wasm);
await writeFile(resolve(root, 'dist/morphology-data.js'), `export const wasmBase64 = ${JSON.stringify(wasm.toString('base64'))};\n`);
await writeFile(resolve(root, 'dist/morphology-data.d.ts'), 'export declare const wasmBase64: string;\n');
