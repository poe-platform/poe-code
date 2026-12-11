import {it, expect} from 'vitest';
import {build} from 'esbuild';
import {createContext, runInContext} from 'node:vm';
import {fileURLToPath} from 'node:url';
import {Miniflare} from 'miniflare';
import {workerdBundle} from './workerd-bundle.fixture.js';

it('preserves the FFmpeg loader choice through the command package', async () => {
  const options = {bundle: true, platform: "browser" as const, format: "esm" as const, write: false, metafile: true, external: ["#ffmpeg-morphology-wasm"]};
  const bundle = await build({...options, entryPoints: undefined, splitting: false, sourcemap: false,
    outdir: 'out/workerd-fixture', stdin: {resolveDir: process.cwd(),
      contents: 'export {morphologyPlane} from "./packages/safe-bash-command-ffmpeg/src/morphology.ts";'}});
  expect(Object.values(bundle.metafile!.outputs).flatMap(output => output.imports))
    .toEqual([{path: '#ffmpeg-morphology-wasm', kind: 'import-statement', external: true}]);
});

const source = `
import {createFfmpegCommand} from 'safe-bash-command-ffmpeg';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
export async function verify() {
  return await Promise.all([
    ['deflate','threshold0=23'], ['inflate','threshold0=23'], ['erosion','threshold0=23'], ['dilation','threshold0=23'],
    ['sobel','scale=0.25:delta=16'], ['prewitt','scale=0.25:delta=16'],
    ['roberts','scale=0.25:delta=16'], ['kirsch','scale=0.25:delta=16']
  ].map(async ([filter, options]) => {
    const output = [], errors = [];
    const result = await createFfmpegCommand().execute({
      args: ['-v', 'error', '-f', 'rawvideo', '-pixel_format', 'gray', '-video_size', '3x1',
        '-i', 'pipe:0', '-vf', filter + '=' + options, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'],
      cwd: '/', env: {}, signal: new AbortController().signal, fs: createMemoryFuseFileSystem(),
      stdin: (async function* () { yield Uint8Array.from([0,80,240]); })(),
      stdout: {async write(bytes) { output.push(...bytes); }},
      stderr: {async write(bytes) { errors.push(new TextDecoder().decode(bytes)); }}
    });
    if (result.exitCode) throw new Error(errors.join(''));
    return output;
  }));
}`;
const expected = [[0,80,217], [23,103,240], [0,57,217], [23,103,240],
  [16,255,176], [16,196,136], [44,44,72], [136,255,56]];

it('runs the shared FFmpeg filters in a browser realm without Node globals', async () => {
  const bundle = await build({stdin: {contents: source, resolveDir: fileURLToPath(new URL('../', import.meta.url))},
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'filters', logLevel: 'silent'});
  const realm = createContext({atob, TextEncoder, TextDecoder, AbortSignal, AbortController, setTimeout, clearTimeout, performance});
  runInContext(bundle.outputFiles[0]!.text, realm);
  const result = await runInContext('filters.verify()', realm);
  expect(JSON.parse(JSON.stringify(result))).toEqual(expected);
});

it('runs the shared FFmpeg filters with precompiled WASM in Workerd', async () => {
  const bundle = await build({stdin: {contents: source, resolveDir: fileURLToPath(new URL('../', import.meta.url))},
    bundle: true, write: false, platform: 'browser', conditions: ['workerd'], format: 'esm',
    loader: {'.wasm': 'copy'}, outdir: 'out/workerd-fixture', logLevel: 'silent'});
  expect(bundle.outputFiles.some(file => file.path.endsWith('.wasm'))).toBe(true);
  const runtime = new Miniflare({compatibilityDate: '2026-07-01', cf: false,
    ...workerdBundle(bundle, 'export default {async fetch() {return Response.json(await api.verify());}};')});
  try {
    const response = await runtime.dispatchFetch('https://verify/');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expected);
  } finally { await runtime.dispose(); }
});
