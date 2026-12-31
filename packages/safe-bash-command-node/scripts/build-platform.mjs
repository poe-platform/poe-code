import { build } from 'esbuild';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const directory = new URL('../dist/platform/', import.meta.url);
await mkdir(directory, { recursive: true });
const engine = JSON.parse(await readFile(new URL('./engine/sources.json', import.meta.url), 'utf8'));
for (const artifact of engine.artifacts) {
  const bytes = await readFile(new URL('../' + artifact.path, import.meta.url));
  assert.equal(bytes.length, artifact.bytes, `Engine artifact size changed: ${artifact.path}`);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256, `Engine artifact changed: ${artifact.path}`);
}
const wasm = await readFile(new URL('../engine/quickjs.wasm', import.meta.url));
await writeFile(new URL('node.wasm', directory), wasm);
await writeFile(new URL('engine.mjs', directory), await readFile(new URL('../engine/loader.mjs', import.meta.url)));
await writeFile(new URL('wasm.js', directory), `function decodeAsset(text) {
  if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
export default new WebAssembly.Module(decodeAsset(${JSON.stringify(wasm.toString('base64'))}));\n`);
await writeFile(new URL('wasm.workerd.js', directory), `export { default } from './node.wasm';\n`);
const result = await build({
  stdin: {
    contents: `require('core-js/actual/structured-clone'); require('core-js/actual/url'); require('core-js/actual/dom-exception'); require('core-js/actual/atob'); require('core-js/actual/btoa'); Object.assign(globalThis, require('web-streams-polyfill'));
      const { inspect, format, formatWithOptions } = require('node-inspect-extracted');
      Object.assign(require('util'), { inspect, format, formatWithOptions });
      const streamProcess = require('readable-stream/lib/internal/shims/process');
      streamProcess.nextTick = globalThis.process.nextTick;
      for (const name of ['stdout','stderr']) Object.defineProperty(streamProcess, name, {get: () => globalThis.process[name]});
      const stream = require('readable-stream/lib/stream');
      module.exports = { equalCryptoBytes: require('@noble/ciphers/utils.js').equalBytes, stream, 'stream/promises': stream.promises, 'stream/web': require('web-streams-polyfill'), events: require('events'), string_decoder: require('string_decoder') };`,
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
  },
  bundle: true, write: false, format: 'cjs', platform: 'browser', target: 'es2022',
  external: ['buffer', 'util'],
  plugins: [{
    name: 'events-listener-count',
    setup(build) {
      build.onLoad({ filter: /\/events\/events\.js$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8');
        const method = /function listenerCount\(type\) \{[\s\S]*?\n\}/;
        assert.match(source, method);
        // events 3.3.0 predates the optional callback filter. Patch its shared
        // implementation so streams and process use the same identity rules.
        return { contents: source.replace(method, body => body
          .replace('listenerCount(type)', 'listenerCount(type, listener)')
          .replace('return 1;', `return typeof listener !== 'function' || evlistener === listener || evlistener.listener === listener ? 1 : 0;`)
          .replace('return evlistener.length;', `if (typeof listener !== 'function') return evlistener.length;
      var count = 0;
      for (var i = 0; i < evlistener.length; i++) {
        if (evlistener[i] === listener || evlistener[i].listener === listener) count++;
      }
      return count;`)), loader: 'js' };
      });
    },
  }, {
    name: 'lazy-url-query',
    setup(build) {
      build.onLoad({ filter: /\/core-js\/modules\/web\.url\.constructor\.js$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8');
        const update = 'this.query = this.searchParams.serialize() || null;';
        const prototype = 'URLState.prototype = {';
        assert.equal(source.split(update).length, 2);
        assert.equal(source.split(prototype).length, 2);
        // Keep core-js parsing and live parameter entries. Only materialize the
        // query on a read; parser assignments replace any pending parameter edit.
        return { contents: source.replace(update, 'this.queryDirty = true;')
          .replace(prototype, prototype + `
  get query() {
    if (this.queryDirty) {
      this.queryValue = this.searchParams.serialize() || null;
      this.queryDirty = false;
    }
    return this.queryValue;
  },
  set query(value) {
    this.queryValue = value;
    this.queryDirty = false;
  },`), loader: 'js' };
      });
    },
  }, {
    name: 'util-format-buffer-compatibility',
    setup(build) {
      build.onLoad({ filter: /\/node-inspect-extracted\/dist\/inspect\.js$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8');
        // Node captures built-in names before Buffer is installed globally. The
        // extracted formatter sees our guest Buffer too; exclude it only from
        // hasBuiltInToString so %s decodes bytes without changing inspection.
        const builtInToString = '&&Je.has(n.value.name)';
        assert.equal(source.split(builtInToString).length, 2);
        return { contents: source.replace(builtInToString, '&&n.value.name!=="Buffer"' + builtInToString), loader: 'js' };
      });
    },
  }, {
    name: 'string-decoder-compatibility',
    setup(build) {
      build.onLoad({ filter: /\/string_decoder\/lib\/string_decoder\.js$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8');
        // Flush the actual pending UTF-8 bytes: invalid scalar prefixes can
        // require several replacements. Keep the existing buffering timing.
        const extraBytes = /function utf8CheckExtraBytes\(self, buf, p\) \{[\s\S]*?\n\}/;
        assert.match(source, extraBytes);
        const utf8 = source.replace(extraBytes, method => method.replaceAll(
          "return '\\ufffd';",
          "buf.copy(self.lastChar, p, 0, self.lastNeed);\n    return self.lastChar.toString('utf8', 0, p + self.lastNeed);",
        )).replace(
          "if (this.lastNeed) return r + '\\ufffd';",
          "if (this.lastNeed) return r + this.lastChar.toString('utf8', 0, this.lastTotal - this.lastNeed);",
        );
        // string_decoder 1.3.0 flushes pending bytes without consuming them.
        // Preserve its decoding paths, then reset each stateful end() method.
        const methods = /function (?:utf8|utf16|base64)End\(buf\) \{[\s\S]*?\n\}/g;
        assert.equal([...source.matchAll(methods)].length, 3);
        const reset = utf8.replace(methods, method => method
          .replace(/return r \+ ([^;]+);/g, 'r += $1;')
          .replace('  return r;', '  this.lastNeed = this.lastTotal = 0;\n  return r;'));
        // Decode the selected raw bytes, not typed-array numeric elements.
        const writes = /(?:StringDecoder\.prototype\.write = function |function simpleWrite)\(buf\) \{/g;
        assert.equal([...reset.matchAll(writes)].length, 2);
        const views = reset.replace(writes, method => method + `
  if (!Buffer.isBuffer(buf) && ArrayBuffer.isView(buf)) {
    buf = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  }`)
          // DataView has no length; let write() handle empty and nonempty views.
          .replaceAll('buf && buf.length ? this.write(buf)', 'buf ? this.write(buf)');
        // Share the existing three-byte buffering and use the guest Buffer codec.
        return { contents: views
          .replaceAll("case 'base64':", "case 'base64url': case 'base64':")
          .replaceAll(".toString('base64',", '.toString(this.encoding,'),
          loader: 'js',
        };
      });
    },
  }],
  minify: true, legalComments: 'external', metafile: true, outfile: 'platform.js',
});
await writeFile(new URL('index.js', directory), `export default ${JSON.stringify(result.outputFiles.find(file => file.path.endsWith('/platform.js')).text)};\n`);
const crypto = await build({
  stdin: {contents: `const crypto = require('crypto');
        const implementation = require('crypto-browserify');
        for (const [name,value] of Object.entries(implementation)) {
          if (!['createHash','createHmac','randomBytes','randomFill','randomFillSync','createSign','createVerify'].includes(name)) Object.defineProperty(crypto,name,{value,writable:true,configurable:true,enumerable:true});
        }
        const { scrypt } = require('@noble/hashes/scrypt.js');
        const bytes = value => typeof value === 'string' ? new TextEncoder().encode(value) : value;
        Object.defineProperty(crypto,'scryptSync',{value:(password,salt,length,options={}) => Buffer.from(scrypt(bytes(password),bytes(salt),{N:options.N ?? options.cost ?? 16384,r:options.r ?? options.blockSize ?? 8,p:options.p ?? options.parallelization ?? 1,dkLen:length,maxmem:options.maxmem ?? 32*1024*1024})),writable:true,configurable:true,enumerable:true});`,resolveDir:fileURLToPath(new URL('..',import.meta.url))},
  bundle:true,write:false,format:'cjs',platform:'browser',target:'es2022',minify:true,legalComments:'external',metafile:true,outfile:'crypto.js',
  external:['buffer','util','crypto','stream','assert'],
});
await writeFile(new URL('crypto.js',directory),`export default ${JSON.stringify(crypto.outputFiles.find(file=>file.path.endsWith('/crypto.js')).text)};\n`);
const codecs = await build({
  stdin: {contents: `export { Deflate, Inflate } from 'pako'; export { compress, decompress } from 'brotli';`,resolveDir:fileURLToPath(new URL('..',import.meta.url))},
  bundle:true,write:false,format:'esm',platform:'browser',target:'es2022',minify:true,legalComments:'external',metafile:true,outfile:'codecs.js',
});
await writeFile(new URL('codecs.js',directory),codecs.outputFiles.find(file=>file.path.endsWith('/codecs.js')).text);
const notices = [...result.outputFiles,...crypto.outputFiles,...codecs.outputFiles].filter(file => file.path.endsWith('.LEGAL.txt')).map(file => file.text);
for (const name of ['quickjs-ng', 'quickjs-emscripten', 'emscripten']) {
  notices.push(await readFile(new URL('../engine/LICENSE.' + name, import.meta.url), 'utf8'));
}
const roots = new Set();
for (const input of Object.keys({...result.metafile.inputs,...crypto.metafile.inputs,...codecs.metafile.inputs})) {
  const parts = input.split('/'), index = parts.lastIndexOf('node_modules');
  if (index >= 0) roots.add(resolve(...parts.slice(0, index + (parts[index + 1].startsWith('@') ? 3 : 2))));
}
for (const root of [...roots].sort()) {
  const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  for (const file of (await readdir(root)).sort()) {
    const name = file.toLowerCase();
    if (name.startsWith('license') || name.startsWith('copying') || name.startsWith('notice') || name.startsWith('copyright')) notices.push(`${manifest.name}@${manifest.version} — ${file}\n\n${await readFile(resolve(root, file), 'utf8')}`);
  }
}
await writeFile(new URL('LICENSES.txt', directory), notices.join('\n\n'));
