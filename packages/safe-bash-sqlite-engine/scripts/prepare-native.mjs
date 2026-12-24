import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {build,version} from 'esbuild';
import {rewriteModuleSpecifiers} from '../../../scripts/module-specifiers.mjs';
import {reserveSqliteCallbackSlots,sqliteUnicodeCallback} from './native-assets.ts';
const [sourceArgument,outputArgument]=process.argv.slice(2);
if(!sourceArgument||!outputArgument||process.argv.length!==4)throw new Error('Usage: npm run prepare:native -- SOURCE_TREE OUTPUT_DIRECTORY');
const source=resolve(sourceArgument),output=resolve(outputArgument);
const manifest=JSON.parse(await readFile(new URL('../src/native/sources.json',import.meta.url),'utf8'));
if(version!==manifest.tools.esbuild)throw new Error('Pinned esbuild version differs');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const sources=new Map();
for(const [path,expected] of Object.entries(manifest.sources)){
 const bytes=await readFile(join(source,path));if(sha(bytes)!==expected)throw new Error('Pinned SQLite source differs: '+path);sources.set(path,bytes);
}
// Rebuild the pinned upstream async target with the command in sources.json.
// Check the native profile before writing any replacement assets.
const {default:initialize}=await import(pathToFileURL(join(source,'dist/wa-sqlite-async.mjs')).href);
const native=await WebAssembly.compile(sources.get('dist/wa-sqlite-async.wasm'));
const runtime=await initialize({instantiateWasm(imports,ready){
 const instance=new WebAssembly.Instance(native,imports);ready(instance,native);return instance.exports;
}});
if(runtime.cwrap('sqlite3_libversion','string',[])()!==manifest.sqlite)throw new Error('Pinned SQLite version differs');
for(const option of ['ENABLE_RTREE','ENABLE_MATH_FUNCTIONS']){
 if(!runtime.cwrap('sqlite3_compileoption_used','number',['string'])(option))throw new Error('SQLite build must enable SQLITE_'+option);
}
const bundle=await build({entryPoints:[join(source,'src/FacadeVFS.js')],bundle:true,write:false,minify:true,format:'esm',platform:'neutral',target:'es2022',metafile:true});
for(const input of Object.keys(bundle.metafile.inputs))if(!Object.keys(manifest.sources).some(path=>resolve(input)===join(source,path)))throw new Error('Unpinned SQLite source dependency: '+input);
const artifacts=new Map([
 ['native.mjs',Buffer.from(rewriteModuleSpecifiers('native.mjs',sources.get('dist/wa-sqlite-async.mjs').toString('utf8'),specifier=>specifier==='wa-sqlite-async.wasm'?'./native.wasm':specifier))],
 ['native.wasm',reserveSqliteCallbackSlots(sources.get('dist/wa-sqlite-async.wasm'),64)],
 ['callback.wasm',sqliteUnicodeCallback()],
 ['vfs.mjs',bundle.outputFiles[0].contents],
 ['LICENSE',sources.get('LICENSE')],
]);
const encoded=[artifacts.get('native.wasm'),artifacts.get('callback.wasm')].map(bytes=>JSON.stringify(Buffer.from(bytes).toString('base64')));
artifacts.set('node-assets.mjs',Buffer.from("import {Buffer} from 'node:buffer';\nexport const modules = await Promise.all(["+encoded.map(value=>"WebAssembly.compile(Buffer.from("+value+", 'base64'))").join(',')+"]);\n"));
await mkdir(output,{recursive:true});
for(const [name,bytes] of artifacts)await writeFile(join(output,name),bytes);
const report={...manifest,artifacts:Object.fromEntries([...artifacts].map(([name,bytes])=>[name,{bytes:bytes.length,sha256:sha(bytes)}]))};
await writeFile(join(output,'sources.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report.artifacts));
