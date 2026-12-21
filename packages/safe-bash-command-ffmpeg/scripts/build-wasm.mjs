import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {resolveCargoTargetDirectory} from '../../mcp-protocol-rust/scripts/cargo-target.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const target = resolveCargoTargetDirectory(resolve(root, '../..'));
execFileSync('cargo', ['rustc', '--manifest-path', resolve(root, 'Cargo.toml'), '--locked', '--lib', '--crate-type', 'cdylib', '--features', 'wasm', '--release', '--target', 'wasm32-unknown-unknown', '--target-dir', target], {stdio: 'inherit'});
const wasm = await readFile(resolve(target, 'wasm32-unknown-unknown/release/safe_bash_command_ffmpeg.wasm'));
await mkdir(resolve(root, 'dist'), {recursive: true});
await writeFile(resolve(root, 'dist/morphology.wasm'), wasm);
await writeFile(resolve(root, 'dist/morphology-data.js'), `export const wasmBase64 = ${JSON.stringify(wasm.toString('base64'))};\n`);
await writeFile(resolve(root, 'dist/morphology-data.d.ts'), 'export declare const wasmBase64: string;\n');

const require = createRequire(import.meta.url);
const rubberband = await readFile(require.resolve('rubberband-wasm/dist/rubberband.wasm'));
await writeFile(resolve(root, 'dist/rubberband.wasm'), rubberband);
await writeFile(resolve(root, 'dist/rubberband-data.js'), `export const wasmBase64 = ${JSON.stringify(rubberband.toString('base64'))};\n`);
await writeFile(resolve(root, 'dist/rubberband-data.d.ts'), 'export declare const wasmBase64: string;\n');
await writeFile(resolve(root, 'dist/LICENSE.rubberband'), await readFile(require.resolve('rubberband-wasm/LICENSE')));
await writeFile(resolve(root, 'dist/NOTICE.rubberband'), 'Rubber Band Library 3.3.0, Copyright Particular Programs Ltd. GPL-2.0-or-later.\nWASM build and source: https://registry.npmjs.org/rubberband-wasm/-/rubberband-wasm-3.3.0.tgz\nLibrary source: https://breakfastquay.com/files/releases/rubberband-3.3.0.tar.bz2\n');
