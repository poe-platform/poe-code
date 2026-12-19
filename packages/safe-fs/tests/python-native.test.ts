import { mkdirFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, writeFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createPythonNativeSyscalls } from '../src/python/native.js';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createDeviceFuseFileSystem } from '../src/fs/devices/index.js';
import { PythonFileSystem, PythonStatTranslator } from '../src/python/index.js';

function fixture(dispatch: (request: { op: string; args: unknown[] }) => Promise<unknown>, signal = new AbortController().signal, getUmask?: () => number, maxTransferBytes = 2) {
  const memory = new Uint8Array(65536);
  const freed: number[] = [];
  const streams: any[] = [{fd:0}, {fd:1}, {fd:2}];
  const runtime = {
    HEAPU8: memory,
    mmapAlloc(length: number) { memory.fill(0, 4096, 4096 + length); return 4096; },
    _free(pointer: number) { freed.push(pointer); },
    FS: {
      streams,
      MAX_OPEN_FDS: 32,
      getStream(fd: number) { return streams[fd]; },
      createStream(stream: any, fd = -1) {
        if (fd === -1) fd = Math.max(3, streams.length);
        streams[fd] = { ...stream, fd };
        return streams[fd];
      },
      closeStream(fd: number) { streams[fd] = null; },
    },
  };
  const native = createPythonNativeSyscalls({ runtime, dispatch, ...(getUmask ? {getUmask} : {}), cwd: '/work',
    runtimeMount: '/.runtime', maxTransferBytes, signal });
  function text(value: string, pointer = 128) { memory.set(new TextEncoder().encode(value + '\0'), pointer); return pointer; }
  function vector(pointer = 1024, length = 3) { new DataView(memory.buffer).setUint32(512, pointer, true); new DataView(memory.buffer).setUint32(516, length, true); }
  return { ...native, memory, text, vector, streams, freed };
}

for(const name of ['entry','entry-with-more-than-16-bytes'])test(`native paths and symlink targets preserve leading U+FEFF: ${name}`, async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, '/work');
  await writeFuseFile(backend, '/work/'+name, Uint8Array.of(1));
  await writeFuseFile(backend, '/work/\uFEFF'+name, Uint8Array.of(2));
  const filesystem = new PythonFileSystem(backend, {cwd:'/work'});
  const metadata = new PythonStatTranslator();
  const native = fixture(async request => {
    const result = await filesystem.dispatch(request);
    return request.op === 'fstat' ? metadata.translate(result as Parameters<typeof metadata.translate>[0]) : result;
  });
  try {
    const fd = await native.invoke('__syscall_openat', [-100,native.text('\uFEFF'+name),0,0]);
    assert.ok(fd >= 3, String(fd));
    native.vector(1024, 1);
    assert.equal(await native.invoke('fd_read', [fd,512,1,600]), 0);
    assert.equal(native.memory[1024], 2);
    assert.equal(await native.invoke('fd_close', [fd]), 0);
    assert.equal(await native.invoke('__syscall_symlinkat', [native.text('\uFEFF'+name),-100,native.text('link',256)]), 0);
    assert.equal(await filesystem.dispatch({op:'readlink',args:['/work/link']}), '\uFEFF'+name);
  } finally { await native.close(); await filesystem.close(); await backend.destroy(); }
});

test('native directory scans retain their lookup root, share duplicate offsets and rewind', async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, '/work/fonts', {recursive:true});
  await writeFuseFile(backend, '/work/fonts/café.ttf', Uint8Array.of(1));
  await writeFuseFile(backend, '/work/fonts/second.ttf', Uint8Array.of(2));
  const filesystem = new PythonFileSystem(backend, {cwd:'/work'});
  const metadata = new PythonStatTranslator();
  const native = fixture(async request => {
    const result = await filesystem.dispatch(request);
    return ['fstat','directoryLookup'].includes(request.op)
      ? metadata.translate(result as Parameters<typeof metadata.translate>[0]) : result;
  });
  const view = new DataView(native.memory.buffer);
  const name = () => new TextDecoder().decode(native.memory.subarray(1043, native.memory.indexOf(0,1043)));
  try {
    const fd = await native.invoke('__syscall_openat', [-100,native.text('fonts'),65536|524288,0]);
    assert.ok(fd >= 3, String(fd));
    assert.equal(await native.invoke('__syscall_fstat64',[fd,2048]),0);
    assert.equal(view.getUint32(2052,true) & 0o170000,0o040000);
    const duplicate = await native.invoke('__syscall_dup',[fd]);
    await renameFusePath(backend,'/work/fonts','/work/moved');
    await mkdirFusePath(backend,'/work/fonts');
    await writeFuseFile(backend,'/work/fonts/wrong.ttf',Uint8Array.of(3));
    assert.equal(await native.invoke('__syscall_getdents64',[fd,1024,279]),-28);
    assert.equal(await native.invoke('__syscall_getdents64',[fd,65530,280]),-28);
    assert.equal(await native.invoke('__syscall_getdents64',[fd,1024,280]),280);
    const first=name();
    assert.equal(view.getUint16(1040,true),280);
    assert.equal(native.memory[1042],8);
    const expected=metadata.translate(await filesystem.dispatch({op:'lstat',args:['/work/moved/'+first]}) as Parameters<typeof metadata.translate>[0]);
    assert.equal(view.getBigUint64(1024,true),BigInt(expected.ino));
    assert.equal(await native.invoke('__syscall_getdents64',[duplicate,1024,280]),280);
    assert.deepEqual(new Set([first,name()]),new Set(['café.ttf','second.ttf']));
    assert.equal(await native.invoke('__syscall_getdents64',[fd,1024,280]),0);
    assert.equal(await native.invoke('fd_seek',[duplicate,0n,0,600]),0);
    assert.equal(await native.invoke('__syscall_getdents64',[fd,1024,560]),560);
    assert.equal(await native.invoke('fd_close',[fd]),0);
    assert.equal(await native.invoke('fd_close',[duplicate]),0);
    assert.equal(await native.invoke('__syscall_openat',[-100,native.text('/work/moved/café.ttf'),65536,0]),-54);
  } finally { await native.close(); await filesystem.close(); await backend.destroy(); }
});

test('native device descriptors support fstat without inventing unknown device numbers', async () => {
  const backend = createDeviceFuseFileSystem();
  const filesystem = new PythonFileSystem(backend, {cwd:'/'});
  const metadata = new PythonStatTranslator();
  let omitDevice = false;
  const native = fixture(async request => {
    const value = await filesystem.dispatch(request);
    if (request.op !== 'fstat') return value;
    const translated = metadata.translate(value as Parameters<typeof metadata.translate>[0]);
    return omitDevice ? {...translated, rdev:undefined} : translated;
  });
  try {
    for (const [name, minor] of [['null',3],['zero',5],['random',8],['urandom',9]] as const) {
      const fd = await native.invoke('__syscall_openat', [-100,native.text('/'+name),0,0]);
      assert.ok(fd >= 3);
      assert.equal(await native.invoke('__syscall_fstat64',[fd,1024]),0);
      const view = new DataView(native.memory.buffer);
      assert.equal(view.getUint32(1028,true) & 0o170000,0o020000);
      assert.equal(view.getUint32(1044,true),256+minor);
      omitDevice = true;
      assert.equal(await native.invoke('__syscall_fstat64',[fd,1024]),-61);
      omitDevice = false;
      assert.equal(await native.invoke('fd_close',[fd]),0);
    }
  } finally { await native.close(); await filesystem.close(); await backend.destroy(); }
});

test('fcntl duplicates retain one open description and use the lowest available descriptor', async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, '/work');
  await writeFuseFile(backend, '/work/input', Uint8Array.of(1, 2, 3));
  const filesystem = new PythonFileSystem(backend, {cwd:'/work'});
  const closed: unknown[] = [];
  const native = fixture(request => {
    if (request.op === 'close') closed.push(request.args[0]);
    return filesystem.dispatch(request);
  });
  const view = new DataView(native.memory.buffer);
  try {
    const fd = await native.invoke('__syscall_openat', [-100, native.text('input'), 0, 0]);
    view.setInt32(800, 10, true);
    const duplicate = await native.invoke('__syscall_fcntl64', [fd, 0, 800]);
    assert.equal(duplicate, 10);
    assert.equal(await native.invoke('__syscall_fcntl64', [fd, 0, 800]), 11);
    await renameFusePath(backend, '/work/input', '/work/moved');
    native.vector(1024, 1);
    assert.equal(await native.invoke('fd_read', [duplicate, 512, 1, 600]), 0);
    assert.equal(native.memory[1024], 1);
    assert.equal(await native.invoke('fd_read', [fd, 512, 1, 600]), 0);
    assert.equal(native.memory[1024], 2);
    assert.equal(await native.invoke('fd_close', [duplicate]), 0);
    assert.equal(await native.invoke('__syscall_fcntl64', [fd, 0, 800]), 10);
    assert.equal(await native.invoke('fd_close', [fd]), 0);
    assert.deepEqual(closed, []);
    assert.equal(await native.invoke('fd_read', [10, 512, 1, 600]), 0);
    assert.equal(native.memory[1024], 3);
    await native.close();
    assert.equal(closed.length, 1);
  } finally { await native.close(); await filesystem.close(); }
});

test('fcntl duplication rejects invalid bounds and exhaustion without leaking references', async () => {
  const closed: unknown[] = [];
  const native = fixture(async request => {
    if (request.op === 'open') return 7;
    if (request.op === 'fileInfo') return {};
    if (request.op === 'close') closed.push(request.args[0]);
  });
  const fd = await native.invoke('__syscall_openat', [-100, native.text('input'), 0, 0]);
  const view = new DataView(native.memory.buffer);
  for (const minimum of [-1, 33]) {
    view.setInt32(800, minimum, true);
    assert.equal(await native.invoke('__syscall_fcntl64', [fd, 0, 800]), -28);
  }
  assert.equal(await native.invoke('__syscall_fcntl64', [fd, 0, 65534]), -28);
  view.setInt32(800, 32, true);
  assert.equal(await native.invoke('__syscall_fcntl64', [fd, 0, 800]), 32);
  assert.equal(await native.invoke('__syscall_fcntl64', [fd, 0, 800]), -33);
  assert.equal(await native.invoke('fd_close', [0]), 0);
  view.setInt32(800, 0, true);
  assert.equal(await native.invoke('__syscall_fcntl64', [fd, 0, 800]), 0);
  assert.equal(await native.invoke('__syscall_fcntl64', [0, 1, 0]), 0);
  await native.close();
  assert.deepEqual(closed, [7]);
});

test('non-inheritable duplicates retain independent descriptor flags', async () => {
  const native = fixture(async request => request.op === 'open' ? 7 : {});
  const fd = await native.invoke('__syscall_openat', [-100, native.text('input'), 524288, 0]);
  const view = new DataView(native.memory.buffer);
  view.setInt32(800, 0, true);
  const duplicate = await native.invoke('__syscall_fcntl64', [fd, 1030, 800]);
  assert.ok(duplicate > fd);
  assert.equal(await native.invoke('__syscall_fcntl64', [fd, 1, 0]), 1);
  assert.equal(await native.invoke('__syscall_fcntl64', [duplicate, 1, 0]), 1);
  assert.equal(await native.invoke('__syscall_fcntl64', [duplicate, 2, 800]), 0);
  assert.equal(await native.invoke('__syscall_fcntl64', [duplicate, 1, 0]), 0);
  assert.equal(await native.invoke('__syscall_fcntl64', [fd, 1, 0]), 1);
  assert.equal(await native.invoke('__syscall_fcntl64', [duplicate, 2, 65534]), -28);
  view.setInt32(800, 1, true);
  assert.equal(await native.invoke('__syscall_fcntl64', [duplicate, 2, 800]), 0);
  assert.equal(await native.invoke('__syscall_fcntl64', [duplicate, 1, 0]), 1);
  await native.invoke('fd_close', [duplicate]);
  view.setInt32(800, duplicate, true);
  assert.equal(await native.invoke('__syscall_fcntl64', [fd, 0, 800]), duplicate);
  assert.equal(await native.invoke('__syscall_fcntl64', [duplicate, 1, 0]), 0);
  const plain = await native.invoke('__syscall_dup', [fd]);
  assert.equal(await native.invoke('__syscall_fcntl64', [plain, 1, 0]), 0);
  await native.close();
});

test('dup3 captures native stdout and restores its retained stream without reopening files', async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, '/work');
  const filesystem = new PythonFileSystem(backend, {cwd:'/work'});
  const outputs: string[] = [];
  const native = fixture(async request => {
    if (request.op === 'stdout' || request.op === 'stderr') { outputs.push(request.op); return; }
    return filesystem.dispatch(request);
  });
  try {
    const saved = await native.invoke('__syscall_dup', [1]);
    const file = await native.invoke('__syscall_openat', [-100,native.text('capture'),578,0]);
    assert.equal(await native.invoke('__syscall_dup3', [file,1,524288]), 1);
    assert.equal(await native.invoke('__syscall_fcntl64', [1,1,0]), 1);
    await renameFusePath(backend, '/work/capture', '/work/moved');
    native.memory.set([41,42,43],1024);
    native.vector();
    assert.equal(await native.invoke('fd_write', [1,512,1,600]), 0);
    assert.equal(await native.invoke('fd_seek', [file,0n,1,600]), 0);
    assert.equal(new DataView(native.memory.buffer).getBigInt64(600,true),3n);
    assert.equal(await native.invoke('fd_close', [file]), 0);
    assert.deepEqual(await readFuseFile(backend,'/work/moved'),Uint8Array.of(41,42,43));
    assert.equal(await native.invoke('__syscall_dup3', [saved,1,0]), 1);
    assert.equal(await native.invoke('__syscall_fcntl64', [1,1,0]), 0);
    assert.equal(await native.invoke('fd_close', [saved]), 0);
    native.vector(1024,1);
    assert.equal(await native.invoke('fd_write', [1,512,1,600]), 0);
    assert.equal(await native.invoke('fd_write', [2,512,1,600]), 0);
    assert.deepEqual(outputs,['stdout','stderr']);
  } finally { await native.close(); await filesystem.close(); await backend.destroy(); }
});

test('dup3 validates before replacement and shares offsets and independent inheritance', async () => {
  let opened = 0;
  const closed: unknown[] = [];
  const native = fixture(async request => {
    if (request.op === 'open') return ++opened;
    if (request.op === 'fileInfo') return {seekable:true};
    if (request.op === 'close') closed.push(request.args[0]);
  });
  const source = await native.invoke('__syscall_openat',[-100,native.text('source'),524288,0]);
  const target = await native.invoke('__syscall_openat',[-100,native.text('target'),0,0]);
  for (const [args,code] of [[[source,source,0],-28],[[source,target,1],-28],
    [[source,-1,0],-8],[[source,32,0],-8],[[31,target,0],-8]] as const) {
    assert.equal(await native.invoke('__syscall_dup3',args),code);
    assert.deepEqual(closed,[]);
  }
  assert.equal(await native.invoke('__syscall_dup3',[source,target,0]),target);
  assert.deepEqual(closed,[2]);
  assert.equal(await native.invoke('__syscall_fcntl64',[source,1,0]),1);
  assert.equal(await native.invoke('__syscall_fcntl64',[target,1,0]),0);
  assert.equal(await native.invoke('fd_seek',[target,7n,0,600]),0);
  assert.equal(await native.invoke('fd_seek',[source,0n,1,600]),0);
  assert.equal(new DataView(native.memory.buffer).getBigInt64(600,true),7n);
  assert.equal(await native.invoke('fd_close',[source]),0);
  assert.deepEqual(closed,[2]);
  await native.close();
  assert.deepEqual(closed,[2,1]);
});

test('dup3 refuses private or unowned streams without closing the destination', async () => {
  const native = fixture(async request => request.op === 'open' ? 7 : {});
  const fd = await native.invoke('__syscall_openat',[-100,native.text('input'),0,0]);
  native.streams[12] = {fd:12,path:'/.runtime/lib/private'};
  native.streams[13] = {fd:13,path:'/foreign'};
  const output = native.streams[1];
  assert.equal(await native.invoke('__syscall_dup3',[12,1,0]),-138);
  assert.equal(native.streams[1],output);
  for (const target of [12,13]) {
    const stream = native.streams[target];
    assert.equal(await native.invoke('__syscall_dup3',[fd,target,0]),-138);
    assert.equal(native.streams[target],stream);
  }
  await native.close();
});

for (const target of [0,4]) for (const operation of ['__syscall_dup','__syscall_fcntl64']) test(`${operation} delegates read-only runtime resources into descriptor ${target}`, async () => {
  const source = {fd:3,path:'/.runtime/lib/schema.xsl'};
  const streams = new Map([[0,{fd:0,path:'/dev/stdin'}], [3,source], [7,{fd:7,path:'/foreign'}]]);
  const calls: string[] = [];
  const native = createPythonNativeSyscalls({
    runtime:{HEAPU8:new Uint8Array(64),FS:{
      getStream:(fd:number)=>streams.get(fd),closeStream:(fd:number)=>streams.delete(fd),
      fstat:(fd:number)=>{assert.equal(fd,target);return {size:5,atime:new Date(0),mtime:new Date(0),ctime:new Date(0)};},
    }},
    cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:64,
    signal:new AbortController().signal,
    async dispatch(){assert.fail('Private resources must stay with the runtime');},
    original(name,args){
      calls.push(name);
      if(name===operation){
        assert.equal(args[0],3);
        streams.set(target,{...source,fd:target});return target;
      }
      assert.equal(args[0],target);
      if(name==='fd_close')streams.delete(target);
      return 0;
    },
  });
  try {
    if(target===0)assert.equal(await native.invoke('fd_close',[0]),0);
    assert.equal(await native.invoke(operation,operation==='__syscall_dup'?[3]:[3,1030,0]),target);
    assert.equal((await native.metadata(target,true)).size,5);
    assert.equal(await native.invoke('__syscall_fstat64',[target,0]),0);
    assert.equal(await native.invoke('fd_read',[target,0,0,0]),0);
    assert.equal(await native.invoke('fd_write',[target,0,0,0]),69);
    assert.equal(await native.invoke('fd_close',[target]),0);
    assert.equal(await native.invoke('__syscall_dup',[target]),-8);
    assert.equal(await native.invoke('__syscall_dup',[7]),-8);
    assert.deepEqual(calls,[...(target===0?['fd_close']:[]),operation,'__syscall_fstat64','fd_read','fd_close']);
    assert.equal(streams.get(3),source);
  } finally {await native.close();}
});

test('cancellation during dup3 destination retirement does not acquire a new reference', async () => {
  const controller = new AbortController();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let opened = 0;
  const closed: unknown[] = [];
  const native = fixture(async request => {
    if (request.op === 'open') return ++opened;
    if (request.op === 'fileInfo') return {};
    if (request.op === 'close') {
      closed.push(request.args[0]);
      if (request.args[0] === 2) { entered.resolve(); await release.promise; }
    }
  },controller.signal);
  const source = await native.invoke('__syscall_openat',[-100,native.text('source'),0,0]);
  const target = await native.invoke('__syscall_openat',[-100,native.text('target'),0,0]);
  const replacing = native.invoke('__syscall_dup3',[source,target,0]);
  await entered.promise;
  controller.abort();
  release.resolve();
  assert.equal(await replacing,-11);
  assert.equal(native.streams[target],null);
  await native.close();
  assert.deepEqual(closed,[2,1]);
});

test('native open/read uses retained canonical bytes and bounded requests', async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, '/work');
  await writeFuseFile(backend, '/work/input', new Uint8Array([0, 255, 42]));
  const filesystem = new PythonFileSystem( backend, { cwd: '/work', maxTransferBytes: 2 });
  const requests: string[] = [];
  const native = fixture(async request => { requests.push(request.op); await Promise.resolve(); return filesystem.dispatch(request); });
  try {
    const fd = await native.invoke('__syscall_openat', [-100, native.text('input'), 0, 0]);
    assert.ok(fd >= 3);
    await renameFusePath(backend, '/work/input', '/work/moved');
    native.vector();
    assert.equal(await native.invoke('fd_read', [fd, 512, 1, 600]), 0);
    assert.deepEqual(Array.from(native.memory.slice(1024, 1027)), [0, 255, 42]);
    assert.equal(new DataView(native.memory.buffer).getUint32(600, true), 3);
    assert.equal(await native.invoke('fd_close', [fd]), 0);
    assert.deepEqual(requests, ['open', 'fileInfo', 'read', 'read', 'close']);
  } finally { await filesystem.close(); }
});

test('native file mappings read bounded positioned bytes and flush only shared writable mappings', async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, '/work');
  await writeFuseFile(backend, '/work/input', Uint8Array.of(1, 2, 3, 4));
  const filesystem = new PythonFileSystem(backend, {cwd:'/work'});
  const requests: {op:string;args:unknown[]}[] = [];
  const metadata = new PythonStatTranslator();
  const native = fixture(async request => {
    requests.push(request);
    const value = await filesystem.dispatch(request);
    return request.op === 'fstat' ? metadata.translate(value as Parameters<typeof metadata.translate>[0]) : value;
  });
  const view = new DataView(native.memory.buffer);
  try {
    const fd = await native.invoke('__syscall_openat', [-100, native.text('input'), 2, 0]);
    assert.equal(await native.invoke('_mmap_js', [5, 3, 1, fd, 1n, 700, 704]), 0);
    assert.equal(view.getUint32(700, true), 1);
    const mapped = view.getUint32(704, true);
    assert.deepEqual([...native.memory.slice(mapped, mapped + 5)], [2, 3, 4, 0, 0]);
    assert.deepEqual(requests.filter(request => request.op === 'read').map(request => request.args.slice(1)), [[2,1],[2,3],[2,4]]);
    native.vector(1024, 1);
    assert.equal(await native.invoke('fd_read', [fd, 512, 1, 600]), 0);
    assert.equal(native.memory[1024], 1);
    native.memory.set([8,9], mapped);
    assert.equal(await native.invoke('_msync_js', [mapped, 2, 3, 2, fd, 1n]), 0);
    assert.equal(requests.filter(request => request.op === 'write').length, 0);
    assert.equal(await native.invoke('_msync_js', [mapped, 2, 1, 1, fd, 1n]), 0);
    assert.equal(requests.filter(request => request.op === 'write').length, 0);
    assert.equal(await native.invoke('_msync_js', [mapped, 2, 3, 1, fd, 1n]), 0);
    native.memory[mapped + 2] = 7;
    assert.equal(await native.invoke('_munmap_js', [mapped + 2, 1, 3, 1, fd, 3n]), 0);
    const reader = await native.invoke('__syscall_openat', [-100, native.text('input'), 0, 0]);
    native.vector(1024, 4);
    assert.equal(await native.invoke('fd_read', [reader,512,1,600]), 0);
    assert.deepEqual([...native.memory.slice(1024,1028)], [1,8,9,7]);
  } finally { await native.close(); await filesystem.close(); await backend.destroy(); }
});

test('native mapping rejects invalid permissions, nonseekable files and buffer bounds', async () => {
  let seekable = true;
  const native = fixture(async request => {
    if (request.op === 'open') return 7;
    if (request.op === 'fileInfo') return {seekable};
    if (request.op === 'fstat') return {type:'file'};
    if (request.op === 'read') return new Uint8Array();
  });
  const fd = await native.invoke('__syscall_openat', [-100,native.text('input'),0,0]);
  assert.equal(await native.invoke('_mmap_js',[4,1,2,0,0n,700,704]),-43);
  assert.equal(await native.invoke('_mmap_js',[4,3,1,fd,0n,700,704]),-2);
  assert.equal(await native.invoke('_mmap_js',[4,3,2,fd,0n,700,704]),0);
  assert.equal(await native.invoke('_mmap_js',[0,1,2,fd,0n,700,704]),-28);
  assert.equal(await native.invoke('_mmap_js',[4,1,2,fd,-1n,700,704]),-28);
  assert.equal(await native.invoke('_mmap_js',[4,1,2,fd,BigInt(Number.MAX_SAFE_INTEGER),700,704]),-61);
  assert.equal(await native.invoke('_mmap_js',[4,1,2,fd,0n,65535,704]),-28);
  assert.equal(await native.invoke('_msync_js',[4096,4,3,1,fd,0n]),-2);
  assert.equal(await native.invoke('_msync_js',[65535,4,3,2,fd,0n]),-28);
  seekable = false;
  const stream = await native.invoke('__syscall_openat', [-100,native.text('stream'),0,0]);
  assert.equal(await native.invoke('_mmap_js',[4,1,2,stream,0n,700,704]),-43);
  await native.close();
});

test('failed native mapping frees its allocation without publishing a pointer', async () => {
  const native = fixture(async request => {
    if (request.op === 'open') return 7;
    if (request.op === 'fileInfo') return {seekable:true};
    if (request.op === 'fstat') return {type:'file'};
    if (request.op === 'read') throw {code:'ENOTSUP'};
  });
  const fd = await native.invoke('__syscall_openat', [-100,native.text('input'),0,0]);
  assert.equal(await native.invoke('_mmap_js',[4,1,2,fd,0n,700,704]),-138);
  assert.deepEqual(native.freed,[4096]);
  assert.deepEqual([...native.memory.slice(700,708)],Array(8).fill(0));
  await native.close();
});

test('native reads accept Infinity and keep request lengths finite', async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, '/work');
  await writeFuseFile(backend, '/work/input', Uint8Array.of(1, 2, 3));
  const filesystem = new PythonFileSystem( backend, { cwd: '/work' });
  const native = fixture(request => filesystem.dispatch(request), undefined, undefined, Infinity);
  try {
    const fd = await native.invoke('__syscall_openat', [-100, native.text('input'), 0, 0]);
    native.vector();
    assert.equal(await native.invoke('fd_read', [fd, 512, 1, 600]), 0);
    assert.deepEqual(Array.from(native.memory.slice(1024, 1027)), [1, 2, 3]);
    assert.equal(new DataView(native.memory.buffer).getUint32(600, true), 3);
  } finally { await filesystem.close(); }
});

test('native errno signs distinguish musl and WASI without leaking backend errors', async () => {
  const native = fixture(async () => { throw Object.assign(new Error('private host detail'), {code:'ENOENT'}); });
  assert.equal(await native.invoke('__syscall_openat', [-100, native.text('absent'), 0, 0]), -44);
  assert.equal(await native.invoke('fd_read', [91, 512, 1, 600]), 8);
  assert.equal(await native.invoke('__syscall_socket', [0, 0, 0]), -52);
});

test('binary native output awaits backpressure and owns each bounded fragment', async () => {
  const writes: number[][] = [];
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const native = fixture(async request => {
    assert.equal(request.op, 'stdout');
    writes.push(Array.from(request.args[0] as Uint8Array));
    if (writes.length === 1) await blocked;
  });
  native.vector();
  native.memory.set([0, 255, 42], 1024);
  let completed = false;
  const pending = native.invoke('fd_write', [1, 512, 1, 600]).then(value => { completed = true; return value; });
  await Promise.resolve();
  assert.equal(completed, false);
  assert.deepEqual(writes, [[0, 255]]);
  release();
  assert.equal(await pending, 0);
  assert.deepEqual(writes, [[0, 255], [42]]);
  assert.equal(new DataView(native.memory.buffer).getUint32(600, true), 3);
});

test('native bridge never delegates canonical paths or unknown descriptors to MEMFS', async () => {
  const native = fixture(async () => { throw Object.assign(new Error(), { code: 'ENOTSUP' }); });
  assert.equal(await native.invoke('__syscall_stat64', [native.text('/work/input'), 1024]), -138);
  assert.equal(await native.invoke('__syscall_getdents64', [99, 1024, 1024]), -8);
  assert.equal(await native.invoke('fd_close', [99]), 8);
});

test('native seek controls subsequent reads without reopening the path', async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, '/work');
  await writeFuseFile(backend, '/work/input', new Uint8Array([0, 255, 42]));
  const filesystem = new PythonFileSystem( backend, { cwd: '/work', maxTransferBytes: 2 });
  const metadata = new PythonStatTranslator();
  const native = fixture(async request => {
    const value = await filesystem.dispatch(request);
    return ["stat", "lstat", "fstat"].includes(request.op) ? metadata.translate(value as Parameters<typeof metadata.translate>[0]) : value;
  });
  try {
    const fd = await native.invoke('__syscall_openat', [-100, native.text('input'), 0, 0]);
    assert.equal(await native.invoke('fd_seek', [fd, 2n, 0, 608]), 0);
    native.vector();
    assert.equal(await native.invoke('fd_read', [fd, 512, 1, 600]), 0);
    assert.equal(native.memory[1024], 42);
    assert.equal(new DataView(native.memory.buffer).getUint32(600, true), 1);
  } finally { await native.close(); await filesystem.close(); }
});

test('retirement closes all native descriptors using serial canonical dispatch', async () => {
  let next = 1;
  let active = false;
  const closed: number[] = [];
  const native = fixture(async request => {
    assert.equal(active, false);
    active = true;
    try {
      await Promise.resolve();
      if (request.op === 'open') return next++;
      if (request.op === 'fileInfo') return {};
      if (request.op === 'close') closed.push(request.args[0] as number);
    } finally { active = false; }
  });
  await native.invoke('__syscall_openat', [-100, native.text('one'), 0, 0]);
  await native.invoke('__syscall_openat', [-100, native.text('two'), 0, 0]);
  await native.close();
  assert.deepEqual(closed, [1, 2]);
});

test('metadata projection preserves absent allocation data instead of inventing native stat fields', async () => {
  const native = fixture(async request => {
    assert.deepEqual(request, {op:'stat',args:['/work/input']});
    return {type:'file', mode:0o644, size:3, mtimeMs:7};
  });
  const metadata = await native.metadata('input', true);
  assert.equal(metadata.mode,0o100644);
  assert.equal(metadata.size,3);
  assert.equal(metadata.mtimeMs,7);
  assert.equal(metadata.blocks,undefined);
  assert.equal(metadata.ino,undefined);
});

test('closing binary stdio revokes that descriptor without affecting its sibling', async () => {
  const operations: string[] = [];
  const native = fixture(async request => { operations.push(request.op); });
  native.vector();
  assert.equal(await native.invoke('fd_close', [1]), 0);
  assert.equal(await native.invoke('fd_write', [1,512,1,600]), 8);
  assert.equal(await native.invoke('fd_write', [2,512,1,600]), 0);
  assert.equal(await native.invoke('fd_close', [1]), 8);
  assert.deepEqual(operations, ['stderr','stderr']);
});

test('duplicated standard descriptors retain their stream after the original closes', async () => {
  const operations: string[] = [];
  const native = fixture(async request => {
    operations.push(request.op);
    if (request.op === 'stdin') return Uint8Array.of(42);
  });
  const view = new DataView(native.memory.buffer);
  native.vector(1024, 1);
  view.setInt32(800, 8, true);
  const output = await native.invoke('__syscall_fcntl64', [1, 1030, 800]);
  assert.equal(output, 8);
  const input = await native.invoke('__syscall_dup', [0]);
  assert.ok(input > 2);
  assert.equal(await native.invoke('__syscall_fcntl64', [output, 1, 0]), 1);
  assert.equal(await native.invoke('__syscall_fcntl64', [input, 1, 0]), 0);
  assert.equal(await native.invoke('fd_close', [1]), 0);
  assert.equal(await native.invoke('fd_close', [0]), 0);
  assert.equal(await native.invoke('fd_write', [output, 512, 1, 600]), 0);
  assert.equal(await native.invoke('fd_read', [input, 512, 1, 600]), 0);
  assert.equal(native.memory[1024], 42);
  assert.equal(await native.invoke('fd_read', [output, 512, 1, 600]), 8);
  assert.equal(await native.invoke('fd_write', [input, 512, 1, 600]), 8);
  assert.equal(await native.invoke('fd_seek', [output, 0n, 0, 600]), 70);
  assert.equal(await native.invoke('__syscall_ioctl', [output, 0, 0]), -59);
  assert.equal(await native.invoke('__syscall_dup', [1]), -8);
  assert.equal(await native.invoke('fd_close', [output]), 0);
  assert.equal(await native.invoke('fd_close', [output]), 8);
  assert.equal(await native.invoke('fd_write', [output, 512, 1, 600]), 8);
  await native.close();
  assert.equal(native.streams[input], null);
  assert.deepEqual(operations, ['stdout', 'stdin']);
});

test('cancellation closes a late native acquisition before returning terminal ECANCELED', async () => {
  const controller = new AbortController();
  const closed: unknown[] = [];
  const native = fixture(async request => {
    if (request.op === 'open') { controller.abort(); return 7; }
    assert.equal(request.op,'close');
    closed.push(request.args[0]);
  }, controller.signal);
  assert.equal(await native.invoke('__syscall_openat',[-100,native.text('late'),0,0]),-11);
  await native.close();
  assert.deepEqual(closed,[7]);
});

test('cancellation never asks libc to retry native I/O with EINTR', async () => {
  const controller = new AbortController();
  const native = fixture(async () => { assert.fail('canceled native I/O reached the backend'); }, controller.signal);
  controller.abort();
  native.vector();
  assert.equal(await native.invoke('fd_read', [0, 512, 1, 600]), 11);
  assert.equal(await native.invoke('fd_write', [1, 512, 1, 600]), 11);
  await native.close();
});

test('metadata participates in native admission and retirement barriers', async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => {release=resolve;});
  const native = fixture(async () => { await held; return {type:'file', mode:0o644, size:0}; });
  const metadata = native.metadata('input',true);
  assert.equal(await native.invoke('__syscall_getcwd',[1024,1024]),-10);
  let retired = false;
  const retirement = native.close().then(() => {retired=true;});
  await Promise.resolve();
  assert.equal(retired,false);
  release();
  await metadata;
  await retirement;
  assert.equal(retired,true);
});

test('negative descriptors never acquire stderr authority', async () => {
  const native = fixture(async () => { assert.fail('invalid descriptor dispatched'); });
  native.vector();
  assert.equal(await native.invoke('fd_write',[-1,512,1,600]),8);
  assert.equal(await native.invoke('fd_read',[-1,512,1,600]),8);
  assert.equal(await native.invoke('__syscall_ioctl',[-1,0,0]),-8);
});

test('native retirement closes only its invocation on a borrowed filesystem', async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, '/work');
  await writeFuseFile(backend, '/work/input',new Uint8Array([42]));
  const filesystem = new PythonFileSystem( backend,{cwd:'/work'});
  const first = fixture(request => filesystem.dispatch(request));
  const sibling = fixture(request => filesystem.dispatch(request));
  try {
    await first.invoke('__syscall_openat',[-100,first.text('input'),0,0]);
    const fd = await sibling.invoke('__syscall_openat',[-100,sibling.text('input'),0,0]);
    await first.close();
    sibling.vector();
    assert.equal(await sibling.invoke('fd_read',[fd,512,1,600]),0);
    assert.equal(sibling.memory[1024],42);
  } finally { await first.close(); await sibling.close(); await filesystem.close(); }
});

test('native backend cancellation, unsupported operations and timeouts retain errno identity', async () => {
  for (const [code, number] of [['ECANCELED',11],['EOPNOTSUPP',138],['ETIMEDOUT',73]] as const) {
    const native = fixture(async () => { throw {code}; });
    assert.equal(await native.invoke('__syscall_openat',[-100,native.text('input'),0,0]),-number);
  }
});

test('empty metadata paths are not silently changed to cwd', async () => {
  const native = fixture(async () => { assert.fail('empty path reached backend'); });
  await assert.rejects(native.metadata('',true),{code:'ENOENT'});
});

test('an admitted metadata failure cannot bypass descriptor retirement', async () => {
  let reject!: (error: unknown) => void;
  const held = new Promise<void>((_resolve, fail) => {reject=fail;});
  const closed: unknown[] = [];
  const native = fixture(async request => {
    if (request.op === 'open') return 1;
    if (request.op === 'fileInfo') return {};
    if (request.op === 'stat') return held;
    if (request.op === 'close') closed.push(request.args[0]);
  });
  await native.invoke('__syscall_openat',[-100,native.text('input'),0,0]);
  const metadata = assert.rejects(native.metadata('input',true),{code:'ENOENT'});
  const retirement = native.close();
  reject({code:'ENOENT'});
  await metadata;
  await retirement;
  assert.deepEqual(closed,[1]);
});

test('native read seek needs positioned reads, not an unrelated backend cursor query', async () => {
  const native = fixture(async request => {
    if (request.op === 'open') return 1;
    if (request.op === 'fileInfo') return {seekable:true};
    if (request.op === 'read') { assert.equal(request.args[2],2); return new Uint8Array([42]); }
  });
  const fd = await native.invoke('__syscall_openat',[-100,native.text('input'),0,0]);
  assert.equal(await native.invoke('fd_seek',[fd,2n,0,608]),0);
  native.vector();
  assert.equal(await native.invoke('fd_read',[fd,512,1,600]),0);
  assert.equal(native.memory[1024],42);
  await native.close();
});

test('native append refuses unavailable cursor semantics before any writes', async () => {
  const closed: unknown[] = [];
  const native = fixture(async request => {
    if (request.op === 'open') return 1;
    if (request.op === 'fileInfo') return {seekable:true};
    assert.equal(request.op,'close'); closed.push(request.args[0]);
  });
  assert.equal(await native.invoke('__syscall_openat',[-100,native.text('output'),1025,0]),-138);
  assert.deepEqual(closed,[1]);
});

test('native creation syscalls use the invocation guest mask', async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, '/work');
  const filesystem = new PythonFileSystem( backend, {cwd:'/work'});
  let mask = 0o22;
  const native = fixture(request => filesystem.dispatch(request), undefined, () => mask);
  try {
    new DataView(native.memory.buffer).setUint32(800,0o666,true);
    const fd = await native.invoke('__syscall_openat',[-100,native.text('created'),193,800]);
    assert.ok(fd >= 3);
    assert.equal((await statFusePath(backend, '/work/created')).mode! & 0o777,0o644);
    mask = 0o77;
    assert.equal(await native.invoke('__syscall_mkdirat',[-100,native.text('directory'),0o777]),0);
    assert.equal((await statFusePath(backend, '/work/directory')).mode! & 0o777,0o700);
    await native.invoke('fd_close',[fd]);
  } finally {await native.close(); await filesystem.close();}
});

test('native utimensat updates caller timestamps and preserves omitted fields', async () => {
  const calls: unknown[] = [];
  const native=fixture(async request=>{calls.push(request);return {atimeMs:123,mtimeMs:456};});
  const view=new DataView(native.memory.buffer);
  view.setBigInt64(512,2n,true);view.setInt32(520,500000000,true);
  view.setBigInt64(528,0n,true);view.setInt32(536,1073741822,true);
  assert.equal(await native.invoke('__syscall_utimensat',[-100,native.text('module.py'),512,0]),0);
  assert.deepEqual(calls,[{op:'stat',args:['/work/module.py']},{op:'utimes',args:['/work/module.py',2500,456]}]);
  calls.length=0;
  view.setInt32(520,1073741822,true);
  assert.equal(await native.invoke('__syscall_utimensat',[-100,128,512,0]),0);
  assert.equal(calls.length,0);
  const before=Date.now();
  assert.equal(await native.invoke('__syscall_utimensat',[-100,128,0,0]),0);
  const update=calls.at(0) as {op:string;args:[string,number,number]};
  assert.equal(update.op,'utimes');assert.equal(update.args[1],update.args[2]);
  assert.ok(update.args[1]>=before&&update.args[1]<=Date.now());
  view.setInt32(520,1000000000,true);
  assert.equal(await native.invoke('__syscall_utimensat',[-100,128,512,0]),-28);
  assert.equal(await native.invoke('__syscall_utimensat',[-100,128,65530,0]),-28);
  assert.equal(await native.invoke('__syscall_utimensat',[-100,native.text('/.runtime/file'),0,0]),-69);
  assert.equal(await native.invoke('__syscall_utimensat',[-100,native.text('module.py'),0,256]),-138);
});


test('native stat accepts caller storage without optional allocation observations', async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, '/work');
  await writeFuseFile(backend, '/work/library.so', Uint8Array.of(0, 97, 115, 109));
  const filesystem = new PythonFileSystem( backend, {cwd:'/work',maxTransferBytes:2});
  const metadata = new PythonStatTranslator();
  const native = fixture(async request => {
    const value = await filesystem.dispatch(request);
    return ["stat", "lstat", "fstat"].includes(request.op) ? metadata.translate(value as Parameters<typeof metadata.translate>[0]) : value;
  });
  try {
    assert.equal(await native.invoke('__syscall_stat64', [native.text('library.so'), 1024]), 0);
    const view = new DataView(native.memory.buffer);
    assert.equal(view.getBigInt64(1024 + 24, true), 4n);
    assert.equal(view.getInt32(1024 + 36, true), -1);
    assert.equal((await native.metadata('library.so', true)).blocks, undefined);
  } finally { await native.close(); await filesystem.close(); }
});

test('seekable native reads fill the guest buffer through bounded host fragments', async () => {
 const backend=createMemoryFuseFileSystem();await mkdirFusePath(backend, '/work');
 await writeFuseFile(backend, '/work/input',Uint8Array.of(1,2,3,4,5));
 const filesystem=new PythonFileSystem( backend,{cwd:'/work',maxTransferBytes:2});
 const reads:unknown[][]=[];
 const native=fixture(request=>{if(request.op==='read')reads.push(request.args.slice(1));return filesystem.dispatch(request);});
 try{
  const fd=await native.invoke('__syscall_openat',[-100,native.text('input'),0,0]);
  native.vector(1024,5);
  assert.equal(await native.invoke('fd_read',[fd,512,1,600]),0);
  assert.equal(new DataView(native.memory.buffer).getUint32(600,true),5);
  assert.deepEqual(Array.from(native.memory.slice(1024,1029)),[1,2,3,4,5]);
  assert.deepEqual(reads,[[2,0],[2,2],[1,4]]);
 }finally{await native.close();await filesystem.close();}
});

test('streaming stdin reads return after one fragment instead of waiting to fill the guest buffer',async()=>{
 let reads=0;
 const native=fixture(async request=>{assert.equal(request.op,'stdin');assert.equal(++reads,1);return [1,2];});
 native.vector(1024,5);
 assert.equal(await native.invoke('fd_read',[0,512,1,600]),0);
 assert.equal(new DataView(native.memory.buffer).getUint32(600,true),2);
 await native.close();
});

function flock(native: ReturnType<typeof fixture>, fd: number, command: number, type: number, start = 1073741824n, length = 1n, whence = 0) {
  const view = new DataView(native.memory.buffer);
  view.setUint32(700, 720, true);
  view.setInt16(720, type, true);
  view.setInt16(722, whence, true);
  view.setBigInt64(728, start, true);
  view.setBigInt64(736, length, true);
  return native.invoke('__syscall_fcntl64', [fd, command, 700]);
}

test('native POSIX locks arbitrate retained inode ranges across Python sessions', async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, '/work');
  await writeFuseFile(backend, '/work/db', new Uint8Array(64));
  const sessions = [0, 1].map(() => {
    const filesystem = new PythonFileSystem(backend, { cwd: '/work' });
    const metadata = new PythonStatTranslator();
    const native = fixture(async request => {
      const value = await filesystem.dispatch(request);
      return request.op === 'fstat' ? metadata.translate(value as Parameters<typeof metadata.translate>[0]) : value;
    });
    return { filesystem, native };
  });
  const [a, b] = sessions.map(session => session.native);
  try {
    const fd = await a!.invoke('__syscall_openat', [-100, a!.text('db'), 2, 0]);
    await renameFusePath(backend, '/work/db', '/work/moved');
    const other = await b!.invoke('__syscall_openat', [-100, b!.text('moved'), 2, 0]);
    assert.equal(await flock(a!, fd, 13, 0), 0, 'F_SETLK64 read lock is supported');
    assert.equal(await flock(b!, other, 12, 1), 0, 'F_GETLK64 is supported');
    assert.equal(new DataView(b!.memory.buffer).getInt16(720, true), 0);
    assert.equal(await flock(b!, other, 13, 0), 0, 'readers coexist');
    assert.equal(await flock(b!, other, 13, 1), -6, 'writer conflicts with another reader');
    assert.equal(await flock(b!, other, 12, 1), 0);
    assert.equal(new DataView(b!.memory.buffer).getInt16(720, true), 0, 'F_GETLK reports reader');
    assert.equal(await flock(a!, fd, 13, 2), 0);
    assert.equal(await flock(b!, other, 13, 1), 0, 'upgrade after other reader releases');
    assert.equal(await flock(a!, fd, 13, 1), -6);
    assert.equal(await flock(a!, fd, 13, 1, 1073741825n), 0, 'adjacent range is independent');
    assert.equal(await flock(b!, other, 13, 2), 0);
    assert.equal(await flock(a!, fd, 13, 1, 0n, 0n), 0, 'zero length locks to infinity');
    assert.equal(await flock(a!, fd, 13, 2, 10n, 10n), 0, 'partial unlock splits');
    assert.equal(await flock(b!, other, 13, 1, 10n, 10n), 0);
    assert.equal(await flock(b!, other, 13, 1, 9n, 1n), -6);
    assert.equal(await flock(b!, other, 13, 1, 20n, 1n), -6);
    const duplicate = await a!.invoke('__syscall_dup', [fd]);
    assert.equal(await a!.invoke('fd_close', [duplicate]), 0);
    assert.equal(await flock(b!, other, 13, 1, 20n, 1n), 0, 'closing any duplicate releases process locks');
    assert.equal(await flock(a!, fd, 13, 1, 60n, -10n), 0, 'negative length covers preceding bytes');
    assert.equal(await flock(b!, other, 13, 1, -14n, 10n, 2), -6, 'SEEK_END uses retained size');
    assert.equal(await flock(a!, fd, 14, 1), -138, 'blocking locks remain explicitly unsupported');
    assert.equal(await flock(a!, fd, 13, 1, -1n), -28);
    assert.equal(await a!.invoke('fd_close', [fd]), 0);
    assert.equal(await flock(b!, other, 13, 1, 50n, 10n), 0);
  } finally {
    for (const { native, filesystem } of sessions) { await native.close(); await filesystem.close(); }
    await backend.destroy();
  }
});

test('native duplicates still close with a dispatcher that does not support locks', async () => {
  const native = fixture(async request => {
    if (request.op === 'open') return 1;
    if (request.op === 'fileInfo') return {};
    if (request.op === 'close') return;
    throw { code: 'ENOTSUP' };
  });
  try {
    const fd = await native.invoke('__syscall_openat', [-100, native.text('file'), 0, 0]);
    const duplicate = await native.invoke('__syscall_dup', [fd]);
    assert.equal(await native.invoke('fd_close', [duplicate]), 0);
    assert.equal(await native.invoke('fd_close', [fd]), 0);
  } finally { await native.close(); }
});
