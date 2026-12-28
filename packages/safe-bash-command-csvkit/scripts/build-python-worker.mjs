import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {brotliCompressSync,constants} from 'node:zlib';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {unzipSync,zipSync} from 'fflate';
import {meterPythonWasm} from './meter-python.mjs';
import {compactBabelWheel} from './compact-babel.mjs';
import {stripWasmDebug} from '../../../scripts/strip-wasm-debug.mjs';
const require=createRequire(import.meta.url);
const root=new URL('../',import.meta.url);
const python=await readFile(require.resolve('@antonz/python-wasi/dist/python.wasm'));
const metered=meterPythonWasm(python);
const wasm=brotliCompressSync(stripWasmDebug(Buffer.from(metered.buffer,metered.byteOffset,metered.byteLength)),{params:{
 [constants.BROTLI_PARAM_QUALITY]:11,[constants.BROTLI_PARAM_LGWIN]:24
}}).toString('base64');
const files=new Set();
const wheels=[];
for(const entry of JSON.parse(await readFile(new URL('vendor/python/manifest.json',root),'utf8'))){
 const bytes=await readFile(new URL('vendor/python/'+entry.file,root));
 if(createHash('sha256').update(bytes).digest('hex')!==entry.sha256)throw new Error('Python wheel digest mismatch: '+entry.file);
 const members=unzipSync(entry.file.startsWith('babel-')?await compactBabelWheel(bytes,python):bytes);
 for(const path of Object.keys(members)){
  if(path.endsWith('/'))continue;
  if(path.split('/').some(part=>part==='..'||part===''))throw new Error('Invalid wheel member');
  if(files.has(path))throw new Error('Duplicate wheel member: '+path);
  files.add(path);
 }
 if(entry.file==='pytimeparse-1.1.8-py2.py3-none-any.whl'){
  const tests=['pytimeparse/tests/testtimeparse.py','pytimeparse/tests/__init__.py'];
  for(const path of tests)delete members[path];
  const record='pytimeparse-1.1.8.dist-info/RECORD';
  members[record]=Buffer.from(Buffer.from(members[record]).toString('utf8').split('\n')
   .filter(row=>!tests.some(path=>row.startsWith(path+','))).join('\n'));
 }
 // A solid stream shares repeated locale data across ZIP members.
 wheels.push(brotliCompressSync(zipSync(members,{level:0}),{params:{
  [constants.BROTLI_PARAM_QUALITY]:11,[constants.BROTLI_PARAM_LGWIN]:24
 }}).toString('base64'));
}
const result=await build({entryPoints:[new URL('src/python-wasi-worker.ts',root).pathname],bundle:true,platform:'neutral',format:'esm',target:'es2022',write:false,external:['node:worker_threads','node:zlib'],define:{PYTHON_WASM:JSON.stringify(wasm)}});
await mkdir(new URL('dist/',root),{recursive:true});
await writeFile(new URL('dist/python-worker-source.js',root),'export const source = '+JSON.stringify(result.outputFiles[0].text)+';\n');
await writeFile(new URL('dist/python-worker-source.d.ts',root),'export declare const source: string;\n');
await writeFile(new URL('dist/python-worker-wheels.js',root),'export const source = '+JSON.stringify('const PYTHON_WHEELS = '+JSON.stringify(wheels)+';\n')+';\n');
await writeFile(new URL('dist/python-worker-wheels.d.ts',root),'export declare const source: string;\n');
