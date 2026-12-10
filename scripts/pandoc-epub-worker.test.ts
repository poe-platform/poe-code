import { workerdBundle } from "./workerd-bundle.fixture.js";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {expect, it} from "vitest";

it.each(["sync", "async"].flatMap(kind => [false, true].map(cleanupFails => ({kind, cleanupFails}))))
("retires an EPUB $kind source cancelled by its factory in workerd, cleanupFails=$cleanupFails", async ({kind, cleanupFails}) => {
  const bundle = await build({stdin: {resolveDir: fileURLToPath(new URL("../", import.meta.url)), contents: `
    export {convertToOutput} from "./packages/safe-bash-command-pandoc/dist/index.js";
    export {createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory} from "./packages/safe-fs/src/core.ts";
    export {createR2PagedFixture} from "./scripts/pandoc-r2-storage.fixture.mjs";
  `}, bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", loader: { ".wasm": "copy" }, outdir: "out/workerd-fixture", write: false, logLevel: "silent"});
  const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false, r2Buckets: ["PAGES"], ...workerdBundle(bundle, `
    export default {async fetch(request, env) {
      const namespace = api.createMemoryFuseFileSystem(); await api.mkdirFusePath(namespace,'/spill');
      const {fs, events} = api.createR2PagedFixture(namespace, env.PAGES);
      fs.readFile = async () => {throw new Error('Whole file forbidden');};
      const controller = new AbortController();
      let pulls = 0, returns = 0, writes = 0, closes = 0, aborts = 0, code;
      const next = () => {pulls++; return {done: false, value: new Uint8Array(32768)};};
      const close = () => {returns++; if (${cleanupFails}) throw new Error('Cleanup failed'); return {done: true};};
      const chunks = ${JSON.stringify(kind)} === 'async'
        ? {[Symbol.asyncIterator]() {controller.abort(); return {next: async () => next(), return: async () => close()};}}
        : {[Symbol.iterator]() {controller.abort(); return {next, return: close};}};
      try {
        await api.convertToOutput([{chunks}], {from: 'epub', to: 'plain'}, {
          signal: controller.signal, workingFiles: {fs, directory: '/spill', cacheBytes: 16384},
          output: {async write() {writes++;}, async close() {closes++;}, async abort() {aborts++;}}
        });
      } catch (error) {code = error.code;}
      return Response.json({code, pulls, returns, writes, closes, aborts, events,
        remaining: (await env.PAGES.list({limit: 1})).objects.length, namespace: await api.readFuseDirectory(namespace,'/spill')});
    }};
  `) });
  try {
    const response = await runtime.dispatchFetch("https://epub.test/");
    expect(response.status, response.status === 200 ? undefined : await response.text()).toBe(200);
    const result = await response.json() as {events: {opened: number; closed: number}};
    expect(result).toMatchObject({code: "E_CANCELLED", pulls: 0, returns: 1, writes: 0, closes: 0, aborts: 0, remaining: 0, namespace: []});
    expect(result.events.closed).toBe(result.events.opened);
  } finally {await runtime.dispose();}
}, 60000);

it.each([16385, 262145])("rejects a %i-byte EPUB mimetype without a whole-member decode in workerd", async size => {
  const bundle = await build({stdin: {resolveDir: fileURLToPath(new URL("../", import.meta.url)), contents: `
    export {convertToOutput} from "./packages/safe-bash-command-pandoc/dist/index.js";
    export {createZipCodec} from "@poe-code/office-package/zip";
    export {createCompressionCodec} from "@poe-code/compression";
    export {createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory} from "./packages/safe-fs/src/core.ts";
    export {createR2PagedFixture} from "./scripts/pandoc-r2-storage.fixture.mjs";
  `}, bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", loader: { ".wasm": "copy" }, outdir: "out/workerd-fixture", write: false, logLevel: "silent"});
  const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false, r2Buckets: ["PAGES"], ...workerdBundle(bundle, `
    export default {async fetch(request, env) {
      const signal = new AbortController().signal;
      const limits = {maxArchiveBytes: Infinity, maxEntryBytes: Infinity, maxTotalBytes: Infinity, maxMembers: Infinity, maxPathBytes: Infinity, maxDepth: Infinity, maxPaxBytes: Infinity, maxTextBytes: Infinity, chunkSize: 4096};
      const zip = api.createZipCodec({compression: api.createCompressionCodec(), yieldTurn: async () => {}, fail(message) {throw new Error(message);}});
      const entry = await zip.makeZipEntry('mimetype', new Uint8Array(${size}).fill(65), {modified: new Date('1980-01-01T00:00:00Z'), mode: 0o100644, directory: false, symlink: false, compression: 'store'}, limits, signal);
      const archive = await zip.writeZipArchive({entries: [entry], comment: new Uint8Array()}, limits, signal);
      await env.PAGES.put('/input', archive);
      const namespace = api.createMemoryFuseFileSystem(); await api.mkdirFusePath(namespace,'/spill');
      const {fs, events} = api.createR2PagedFixture(namespace, env.PAGES);
      fs.readFile = async () => {throw new Error('Whole file forbidden');};
      const originalDecode = TextDecoder.prototype.decode;
      let largestDecode = 0, writes = 0, closes = 0, code, message;
      TextDecoder.prototype.decode = function(input, options) {
        largestDecode = Math.max(largestDecode, input?.byteLength ?? 0);
        if (largestDecode > 4096) throw new Error('Whole member decode forbidden');
        return originalDecode.call(this, input, options);
      };
      const object = await env.PAGES.get('/input');
      try {
        await api.convertToOutput([{chunks: object.body}], {from: 'epub', to: 'plain'}, {
          workingFiles: {fs, directory: '/spill', cacheBytes: 16384},
          output: {async write() {writes++;}, async close() {closes++;}, async abort() {}}
        });
      } catch (error) {code = error.code; message = error.message;}
      finally {TextDecoder.prototype.decode = originalDecode;}
      await env.PAGES.delete('/input');
      return Response.json({code, message, largestDecode, writes, closes, events,
        remaining: (await env.PAGES.list({limit: 1})).objects.length, namespace: await api.readFuseDirectory(namespace,'/spill')});
    }};
  `) });
  try {
    const response = await runtime.dispatchFetch("https://epub.test/");
    expect(response.status, response.status === 200 ? undefined : await response.text()).toBe(200);
    const result = await response.json() as {largestDecode: number; events: {opened: number; closed: number; largestTransfer: number}};
    expect(result).toMatchObject({code: "E_PARSE", message: "Invalid or missing EPUB mimetype", writes: 0, closes: 0, remaining: 0, namespace: []});
    expect(result.largestDecode).toBeLessThanOrEqual(4096);
    expect(result.events.opened).toBeGreaterThan(0); expect(result.events.closed).toBe(result.events.opened);
    expect(result.events.largestTransfer).toBeLessThanOrEqual(16384);
  } finally {await runtime.dispose();}
}, 60000);

it.each(["sdk", "command"].flatMap(mode => ["plain", "html5"].map(to => ({mode, to}))))("retains EPUB XML, chapter/note ASTs, manifest records and fallback membership and resolves long chapter URIs through the public $mode ($to) in workerd", async ({mode, to}) => {
  const bundle = await build({stdin: {resolveDir: fileURLToPath(new URL("../", import.meta.url)), contents: `
    export {convertToOutput} from "./packages/safe-bash-command-pandoc/dist/index.js";
    export {createPandocCommand} from "./packages/safe-bash-command-pandoc/dist/command.js";
    export {createZipCodec} from "@poe-code/office-package/zip";
    export {createCompressionCodec} from "@poe-code/compression";
    export {createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory} from "./packages/safe-fs/src/core.ts";
    export {createR2PagedFixture} from "./scripts/pandoc-r2-storage.fixture.mjs";
  `}, bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", loader: { ".wasm": "copy" }, outdir: "out/workerd-fixture", write: false, logLevel: "silent"});
  const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false, r2Buckets: ["PAGES"], ...workerdBundle(bundle, `
    export default {async fetch(request, env) {
      const signal = new AbortController().signal;
      const limits = {maxArchiveBytes: Infinity, maxEntryBytes: Infinity, maxTotalBytes: Infinity, maxMembers: Infinity, maxPathBytes: Infinity, maxDepth: Infinity, maxPaxBytes: Infinity, maxTextBytes: Infinity, chunkSize: 4096};
      const zip = api.createZipCodec({compression: api.createCompressionCodec(), yieldTurn: async () => {}, fail(message) {throw new Error(message);}});
      const files = {
        mimetype: 'application/epub+zip',
        'META-INF/container.xml': '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        'package.opf': '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Book</dc:title><dc:language>fr</dc:language></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine page-progression-direction="rtl"><itemref idref="chapter"/></spine></package>',
        'chapter.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Book</title></head><body><p id="book"><a href="' + 'unused/../'.repeat(2048) + 'chapter.xhtml#book">Book.</a></p></body></html>',
        'unused.bin': 'x'.repeat(32768)
      };
      files['chapter.xhtml'] = files['chapter.xhtml'].replace('</body>', Array.from({length: 96}, (_, i) => '<span id="anchor-' + i + '"></span>').join('') + '</body>');
      const fallbacks = Array.from({length: 96}, (_, index) => '<item id="fallback-id-' + index + '" href="unused-' + index + '.bin" media-type="application/octet-stream" fallback="' + (index < 95 ? 'fallback-id-' + (index + 1) : 'chapter') + '"/>').join('');
      files['package.opf'] = files['package.opf'].replace('<manifest>', '<manifest>' + fallbacks);
      files['chapter.xhtml'] = files['chapter.xhtml'].replace('<html ', '<html xmlns:epub="http://www.idpf.org/2007/ops" ').replace('</body>', '<p><a epub:type="noteref" href="notes.xhtml#note">1</a></p></body>');
      files['notes.xhtml'] = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><aside id="note" epub:type="footnote"><p>External note.</p></aside></body></html>';
      files['package.opf'] = files['package.opf'].replace('</manifest>', '<item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/></manifest>');
      const controlPadding = 'ignored-epub-control '.repeat(64);
      files['package.opf'] = files['package.opf'].replace('id="chapter"', 'id="chapter" properties="' + controlPadding + '"');
      files['chapter.xhtml'] = files['chapter.xhtml'].replace('epub:type="noteref"', 'epub:type="' + controlPadding + 'noteref"');
      files['notes.xhtml'] = files['notes.xhtml'].replace('epub:type="footnote"', 'epub:type="' + controlPadding + 'footnote"');
      const entries = [];
      for (const [name, value] of Object.entries(files)) entries.push(await zip.makeZipEntry(name, new TextEncoder().encode(value), {modified: new Date('1980-01-01T00:00:00Z'), mode: 0o100644, directory: false, symlink: false, compression: 'store'}, limits, signal));
      await env.PAGES.put('/input.epub', await zip.writeZipArchive({entries, comment: new Uint8Array()}, limits, signal));
      const namespace = api.createMemoryFuseFileSystem(); await api.mkdirFusePath(namespace,'/spill'); await api.writeFuseFile(namespace,'/input.epub', new Uint8Array());
      const {fs: backing, events} = api.createR2PagedFixture(namespace, env.PAGES);
      const inputs=new Map(),handles=new Map();
      for(const path of ['/input.epub']){const entry=await backing.lookup(backing.root,new TextEncoder().encode(path.slice(1)));inputs.set(entry.ino,{path,entry});}
      const readStream=async function*(path){const object=await env.PAGES.get(path);if(!object)throw new Error('Missing input');yield* object.body;};
      const fs=new Proxy(backing,{get(target,key){
        if(key==='open')return async(ino,options)=>{const fh=await target.open(ino,options),input=inputs.get(ino);if(input){const path=input.path;handles.set(fh,{...input,meta:await env.PAGES.head(path)});}return fh;};
        if(key==='fileInfo')return (ino,fh,options)=>inputs.has(ino)?Promise.resolve({seekable:false}):target.fileInfo(ino,fh,options);
        if(key==='read')return async(ino,fh,position,length,options)=>{
          const input=handles.get(fh);if(!input)return target.read(ino,fh,position,length,options);
          await target.getattr(ino,fh,options);const count=Math.min(length,16384,Math.max(0,input.meta.size-Number(position)));if(!count)return new Uint8Array();
          const object=await env.PAGES.get(input.path,{range:{offset:Number(position),length:count},onlyIf:{etagMatches:input.meta.etag}});
          if(!object?.body)throw new Error('Source identity changed');return new Uint8Array(await object.arrayBuffer());
        };
        if(key==='release')return async(ino,fh)=>{try{await target.release(ino,fh);}finally{handles.delete(fh);}};
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      const originalPush = Array.prototype.push;
      Array.prototype.push = function(...values) {if (values.some(value => value && typeof value === 'object' && typeof value.name === 'string' && typeof value.uri === 'string' && Array.isArray(value.children))) throw new Error('Resident EPUB XML forbidden'); return originalPush.apply(this, values);};
      const originalMapSet = Map.prototype.set;
      Map.prototype.set = function(key, value) {if (value && typeof value === 'object' && typeof value.id === 'string' && value.id.startsWith('fallback-id-')) throw new Error('Resident manifest record forbidden'); return originalMapSet.call(this, key, value);};
      const originalAdd = Set.prototype.add;
      Set.prototype.add = function(value) {if (typeof value === 'string' && (value.startsWith('fallback-id-') || value.startsWith('chapter.xhtml#'))) throw new Error('Resident fallback membership forbidden'); return originalAdd.call(this, value);};
      const originalSplit = String.prototype.split;
      String.prototype.split = function(...args) {if (String(this).includes('ignored-epub-control')) throw new Error('Resident control tokens forbidden'); if (String(this).includes('unused/../')) throw new Error('Whole URI component array forbidden'); return originalSplit.apply(this, args);};
      let output = '', errors = '', result;
      const stdout = {async write(bytes) {await Promise.resolve(); output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}};
      try {
        if (${JSON.stringify(mode)} === 'sdk') await api.convertToOutput([{chunks: readStream('/input.epub')}], {from: 'epub', to: ${JSON.stringify(to)}, ...${JSON.stringify(to === "html5" ? {standalone: true} : {})}}, {workingFiles: {fs, directory: '/spill', cacheBytes: 16384}, output: stdout});
        else {
          result = await api.createPandocCommand().execute({command: 'pandoc', args: ['-f', 'epub', '-t', ${JSON.stringify(to)}, ...${JSON.stringify(to === 'html5' ? ['--standalone'] : [])}, '/input.epub'], cwd: '/', env: {TMPDIR: '/spill'}, fs, signal, stdin: (async function* () {})(), stdout, stderr: {async write(bytes) {errors += new TextDecoder().decode(bytes);}}});
        }
      } finally {String.prototype.split = originalSplit; Set.prototype.add = originalAdd; Map.prototype.set = originalMapSet; Array.prototype.push = originalPush;}
      for(const ino of inputs.keys())await backing.forget(ino,1);
      await env.PAGES.delete('/input.epub');
      return Response.json({output, errors, exitCode: result?.exitCode ?? 0, events,
        remaining: (await env.PAGES.list({limit: 1})).objects.length, namespace: await api.readFuseDirectory(namespace,'/spill')});
    }};
  `) });
  try {
    const response = await runtime.dispatchFetch("https://epub.test/");
    expect(response.status, response.status === 200 ? undefined : await response.text()).toBe(200);
    const result = await response.json() as {output: string; events: {opened: number; closed: number; reads: number; writes: number; largestTransfer: number}};
    expect(result).toMatchObject({errors: "", exitCode: 0, remaining: 0, namespace: []});
    expect(result.output).toContain("Book."); expect(result.output).toContain("External note.");
    if (to === "html5") expect(result.output).toContain('<html lang="fr" dir="rtl">');
    if (mode === "sdk") {
      expect(result.events.opened).toBeGreaterThan(0);
      // Bound backing work as well as time: faster hosts must still catch page thrashing.
      expect(result.events.reads).toBeLessThanOrEqual(19500);
      expect(result.events.writes).toBeLessThanOrEqual(7300);
    }
    expect(result.events.closed).toBe(result.events.opened); expect(result.events.largestTransfer).toBeLessThanOrEqual(16384);
  } finally {await runtime.dispose();}
}, 60000);
