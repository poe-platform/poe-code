import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import vm from 'node:vm';
import { Volume } from 'memfs';
import { parse as parseToml } from 'smol-toml';

const source = (readFileSync(new URL('../../../scripts/cargo-inputs.mjs', import.meta.url), 'utf8').replace('export function', 'function') + '\n' + readFileSync(new URL('./cargo-target.mjs', import.meta.url), 'utf8').replace('export function', 'function') + '\n' + readFileSync(new URL('./cargo.mjs', import.meta.url), 'utf8'))
  .split('\n').filter(line => !line.startsWith('import ')).join('\n')
  .replaceAll('import.meta.url', JSON.stringify('file:///repo/packages/demo-rust/scripts/cargo.mjs'));
function run(volume, operation, calls, env = {}, cacheWritable = true) {
  const fs = Object.fromEntries(['accessSync','copyFileSync','existsSync','mkdirSync','readdirSync','readFileSync','realpathSync','statSync','writeFileSync'].map(name=>[name,volume[name].bind(volume)]));
  const context = { ...fs, fs, parseToml, accessSync: (...args) => { if (!cacheWritable) throw new Error("read-only cache"); return fs.accessSync(...args); }, constants: { W_OK: 2 }, createHash, path,
    os: { homedir:()=>'/home',tmpdir:()=>'/tmp' }, fileURLToPath: value => new URL(value).pathname,
    process: { argv:['node','cargo.mjs',operation],env:{npm_package_json:'/repo/packages/demo-rust/package.json', ...env},platform:'darwin',arch:'arm64',versions:{modules:'127'},execPath:'/node',exit:code=>{throw new Error(`exit ${code}`);} },
    createRequire:()=>({resolve:()=>'/napi/package.json'}),
    copyNativeBinding:(from,to)=>volume.copyFileSync(from,to),runNativeTests:()=>{},
    spawnSync:(command,args,options)=>{calls.push([command,args,options]);if(command==='/node'){
      const out=args[args.indexOf('--output-dir')+1];volume.mkdirSync(out,{recursive:true});
      volume.writeFileSync(path.join(out,'demo.node'),'compiled:'+volume.readFileSync('/repo/packages/demo-rust/src/lib.rs','utf8'));
      volume.writeFileSync(path.join(out,'native.d.ts'),'declarations');
    }return {status:0};}
  };
  vm.runInNewContext(source,context);
}
test('test/build never promote an unverified existing addon into a new source cache entry',()=>{
  const volume=Volume.fromJSON({
    '/repo/packages/demo-rust/package.json':'{}','/repo/packages/demo-rust/Cargo.toml':'[package]\nname = "demo"',
    '/repo/packages/demo-rust/bindings/Cargo.toml':'[package]\nname = "demo-node"','/repo/packages/demo-rust/src/lib.rs':'new source',
    '/repo/packages/demo-rust/src/presets.xml':'<presets/>','/repo/packages/demo-rust/src/index.d.ts':'types','/repo/packages/demo-rust/tests/check.rs':'test one',
    '/repo/packages/demo-rust/dist/demo.node':'old binary','/repo/packages/demo-rust/dist/native.d.ts':'old types'
  });
  const calls=[];
  run(volume,'test',calls);
  assert.equal(calls.filter(([command])=>command==='/node').length,1);
  assert.equal(volume.readFileSync('/repo/packages/demo-rust/dist/demo.node','utf8'),'compiled:new source');
  calls.length=0;run(volume,'test',calls);assert.equal(calls.length,0,'unchanged verified inputs reuse the cache');
  volume.writeFileSync('/repo/packages/demo-rust/src/presets.xml','<presets><ellipse/></presets>');
  calls.length=0;run(volume,'build',calls);
  assert.equal(calls.filter(([command])=>command==='/node').length,1,'changed embedded XML rebuilds the addon');
  volume.writeFileSync('/repo/packages/demo-rust/tests/check.rs','test two');
  calls.length=0;run(volume,'test',calls);assert.ok(calls.some(([command])=>command==='cargo'),'changed Rust tests run again');
  volume.writeFileSync('/repo/packages/demo-rust/src/lib.rs','newer source');
  calls.length=0;run(volume,'build',calls);
  assert.equal(calls.filter(([command])=>command==='/node').length,1);
  assert.equal(volume.readFileSync('/repo/packages/demo-rust/dist/demo.node','utf8'),'compiled:newer source');
});

test('Cargo targets isolate checkouts while preserving warm reuse and caller overrides', () => {
  const volume = Volume.fromJSON({});
  const target = (env = {}) => {
    const calls = [];
    run(volume, 'lint', calls, env);
    return calls[0][2].env.CARGO_TARGET_DIR;
  };
  assert.notEqual(target(), target({ npm_package_json: '/other/packages/demo-rust/package.json' }));
  assert.equal(target(), target());
  assert.equal(target(), target({ npm_package_json: '/repo/packages/another-rust/package.json' }));
  assert.equal(target({ CARGO_TARGET_DIR: '/explicit' }), '/explicit');
  assert.equal(target({ CI: 'true', CARGO_TARGET_DIR: '/explicit' }), '/explicit');
  assert.equal(target({ CI: 'true' }), '/repo/out/rust-mcp-target');
});

for (const operation of ['build', 'test']) test(`uncached ${operation} bypasses warm artifacts and test markers`, context => {
  const root = '/repo/packages/demo-rust';
  const volume = Volume.fromJSON({
    [`${root}/package.json`]: '{}', [`${root}/Cargo.toml`]: '[package]\nname = "demo"',
    [`${root}/bindings/Cargo.toml`]: '[package]\nname = "demo-node"', [`${root}/src/lib.rs`]: 'source',
    [`${root}/src/index.d.ts`]: 'types',
    '/repo/packages/unrelated-rust/src/lib.rs': 'unrelated source'
  });
  const calls = [];
  run(volume, 'test', calls);
  calls.length = 0;
  const reads = context.mock.method(volume, 'readFileSync');
  const writes = context.mock.method(volume, 'writeFileSync');
  const copies = context.mock.method(volume, 'copyFileSync');
  for (let attempt = 0; attempt < 2; attempt++) run(volume, operation, calls, { POE_CHECK_CACHE: '0' });
  assert.equal(calls.filter(([command]) => command === '/node').length, 2, 'native builds execute despite cached artifacts');
  assert.equal(calls.filter(([command, args]) => command === 'cargo' && args[0] === 'test').length, operation === 'test' ? 2 : 0);
  assert.ok(reads.mock.calls.every(call => call.arguments[0] !== '/repo/packages/unrelated-rust/src/lib.rs'), 'cache bypass does not hash unrelated Rust inputs');
  assert.ok(writes.mock.calls.every(call => !call.arguments[0].includes('napi-artifacts-v2')), 'cache bypass does not publish test markers');
  assert.ok(copies.mock.calls.every(call => !call.arguments[0].includes('napi-artifacts-v2') && !call.arguments[1].includes('napi-artifacts-v2')), 'cache bypass does not restore or publish native artifacts');
});

for (const operation of ['build', 'test']) test(`shared Rust engines invalidate the native ${operation} cache`, () => {
  const volume = Volume.fromJSON({
    '/repo/packages/demo-rust/package.json': '{}',
    '/repo/packages/demo-rust/Cargo.toml': '[dependencies]\nshared-codec = { path = "../shared-codec" }',
    '/repo/packages/demo-rust/bindings/Cargo.toml': '[package]\nname = "demo-node"',
    '/repo/packages/demo-rust/src/lib.rs': 'shared codec consumer',
    '/repo/packages/demo-rust/src/index.d.ts': 'types',
    '/repo/packages/shared-codec/Cargo.toml': '[package]\nname = "shared-codec"\nversion = "0.1.0"',
    '/repo/packages/shared-codec/src/lib.rs': 'first codec implementation',
  });
  const calls = [];
  run(volume, 'test', calls);
  calls.length = 0;
  run(volume, operation, calls);
  assert.equal(calls.length, 0, 'unchanged inputs reuse verified native output');
  volume.writeFileSync('/repo/packages/shared-codec/src/lib.rs', 'corrected codec implementation');
  calls.length = 0;
  run(volume, operation, calls);
  assert.equal(calls.filter(([command]) => command === '/node').length, 1, 'changed engine rebuilds native output');
  if (operation === 'test') assert.ok(calls.some(([command]) => command === 'cargo'), 'changed engine reruns native tests');
});

test('unrelated Rust packages do not invalidate native artifacts or Rust test markers', context => {
  const root = '/repo/packages/demo-rust';
  const unrelated = '/repo/packages/unrelated-rust';
  const volume = Volume.fromJSON({
    [`${root}/package.json`]: '{}', [`${root}/Cargo.toml`]: '[package]\nname = "demo"',
    [`${root}/bindings/Cargo.toml`]: '[package]\nname = "demo-node"',
    [`${root}/src/lib.rs`]: 'source', [`${root}/src/index.d.ts`]: 'types',
    [`${unrelated}/Cargo.toml`]: '[package]\nname = "unrelated"',
    [`${unrelated}/src/lib.rs`]: 'unrelated source'
  });
  const calls = [];
  run(volume, 'test', calls);
  volume.writeFileSync(`${unrelated}/src/lib.rs`, 'changed unrelated source');
  const reads = context.mock.method(volume, 'readFileSync');
  calls.length = 0;
  run(volume, 'test', calls);
  assert.equal(calls.length, 0, 'unrelated edits preserve verified native output and Rust tests');
  assert.ok(reads.mock.calls.every(call => !call.arguments[0].startsWith(unrelated)), 'unrelated package files are not hashed');
});

test('external template roots still invalidate native artifacts and Rust tests', () => {
  const root = '/repo/packages/demo-rust';
  const templates = ['agent-defs/src/agents.ts', 'agent-skill-config/src/templates/SKILL.md', 'poe-code-config/src/config.ts'];
  const volume = Volume.fromJSON({
    [`${root}/package.json`]: '{}', [`${root}/Cargo.toml`]: '[package]\nname = "demo"',
    [`${root}/bindings/Cargo.toml`]: '[package]\nname = "demo-node"',
    [`${root}/src/lib.rs`]: 'source', [`${root}/src/index.d.ts`]: 'types',
    ...Object.fromEntries(templates.map(file => ['/repo/packages/' + file, 'template']))
  });
  const calls = [];
  run(volume, 'test', calls);
  for (const file of templates) {
    calls.length = 0;
    volume.writeFileSync('/repo/packages/' + file, 'updated template');
    run(volume, 'test', calls);
    assert.ok(calls.some(([command]) => command === 'cargo'), 'changed template reruns Rust tests');
    assert.equal(calls.filter(([command]) => command === '/node').length, 1, 'changed template rebuilds native output');
  }
});

test('unsupported Cargo ownership declines native cache reuse and publication', context => {
  const root = '/repo/packages/demo-rust';
  const volume = Volume.fromJSON({
    [`${root}/package.json`]: '{}', [`${root}/Cargo.toml`]: '[package]\nname = "demo"\n[dependencies]\nshared.workspace = true',
    [`${root}/bindings/Cargo.toml`]: '[package]\nname = "demo-node"',
    [`${root}/src/lib.rs`]: 'source', [`${root}/src/index.d.ts`]: 'types'
  });
  const calls = [];
  const writes = context.mock.method(volume, 'writeFileSync');
  const copies = context.mock.method(volume, 'copyFileSync');
  for (let attempt = 0; attempt < 2; attempt++) run(volume, 'test', calls);
  assert.equal(calls.filter(([command]) => command === '/node').length, 2);
  assert.equal(calls.filter(([command]) => command === 'cargo').length, 2);
  assert.ok(writes.mock.calls.every(call => !call.arguments[0].includes('napi-artifacts-v2')));
  assert.ok(copies.mock.calls.every(call => !call.arguments[1].includes('napi-artifacts-v2')));
});

for (const asset of ['assets/eng.traineddata', 'fixtures/git-fixtures.bin.zlib', 'tests/fixtures/image.png', 'src/table', 'src/out', 'src/.dist.napi-stage-table']) {
  test(`embedded ${asset} invalidates native build and test results`, () => {
    const root = '/repo/packages/demo-rust';
    const volume = Volume.fromJSON({
      [`${root}/package.json`]: '{}', [`${root}/Cargo.toml`]: '[package]\nname = "demo"',
      [`${root}/bindings/Cargo.toml`]: '[package]\nname = "demo-node"', [`${root}/src/lib.rs`]: 'embedded asset consumer',
      [`${root}/src/index.d.ts`]: 'types', [`${root}/${asset}`]: 'original asset'
    });
    const calls = [];
    run(volume, 'test', calls);
    calls.length = 0;
    run(volume, 'test', calls);
    assert.equal(calls.length, 0, 'unchanged inputs reuse verified output');
    volume.writeFileSync(`${root}/${asset}`, 'corrected asset');
    run(volume, 'test', calls);
    assert.ok(calls.some(([command]) => command === 'cargo'), 'changed asset reruns Rust tests');
    assert.equal(calls.filter(([command]) => command === '/node').length, 1, 'changed asset rebuilds the addon');
  });
}

test('generated output and native staging do not invalidate source cache entries', () => {
  const root = '/repo/packages/demo-rust';
  const volume = Volume.fromJSON({
    [`${root}/package.json`]: '{}', [`${root}/Cargo.toml`]: '[package]\nname = "demo"',
    [`${root}/bindings/Cargo.toml`]: '[package]\nname = "demo-node"', [`${root}/src/lib.rs`]: 'source',
    [`${root}/src/index.d.ts`]: 'types'
  });
  const calls = [];
  run(volume, 'test', calls);
  for (const directory of ['target', 'dist', 'node_modules', 'out', '.dist.napi-stage-example']) {
    volume.mkdirSync(`${root}/${directory}`, { recursive: true });
    volume.writeFileSync(`${root}/${directory}/generated.rs`, 'generated source');
    volume.writeFileSync(`${root}/${directory}/generated.node`, 'generated binary');
  }
  calls.length = 0;
  run(volume, 'test', calls);
  assert.equal(calls.length, 0, 'generated artifacts do not force a rebuild');
});

test('unwritable cache fallback remains checkout-specific', () => {
  const volume = Volume.fromJSON({});
  const target = (root) => {
    const calls = [];
    run(volume, 'lint', calls, { npm_package_json: `${root}/packages/demo-rust/package.json` }, false);
    return calls[0][2].env.CARGO_TARGET_DIR;
  };
  assert.ok(target('/repo').startsWith('/tmp/poe-code/rust-mcp-target/'));
  assert.notEqual(target('/repo'), target('/other'));
  assert.equal(target('/repo'), target('/repo'));
});
