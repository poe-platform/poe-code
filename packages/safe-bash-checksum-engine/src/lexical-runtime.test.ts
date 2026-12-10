import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {build} from 'esbuild';

test('host checksums can initialize before a lexical guest WebAssembly adapter',async()=>{
  const bundled=await build({
    stdin:{contents:'import {sha256} from "./sha256.ts"; export const digest=sha256(new Uint8Array([42]));',resolveDir:fileURLToPath(new URL('.',import.meta.url))},
    bundle:true,write:false,platform:'node',format:'esm',inject:['guest-wasm'],
    alias:{'#checksum-wasm':fileURLToPath(new URL('./module.ts',import.meta.url))},
    plugins:[{name:'guest-wasm',setup(plugin){
      plugin.onResolve({filter:/^guest-wasm$/},()=>({path:'guest-wasm',namespace:'guest-wasm'}));
      plugin.onLoad({filter:/.*/,namespace:'guest-wasm'},()=>({contents:'export let WebAssembly;',loader:'js'}));
    }}],
  });
  const source=bundled.outputFiles[0]!.text+'\n//# sourceURL=checksum-lexical-test.mjs';
  const module=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
  assert.equal(Buffer.from(module.digest).toString('hex'),createHash('sha256').update(Uint8Array.of(42)).digest('hex'));
});
