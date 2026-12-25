import { workerData, parentPort, receiveMessageOnPort, type MessagePort } from 'node:worker_threads';
import { Directory, File, type Inode } from '@bjorn3/browser_wasi_shim';
import { createRubyWasi } from './wasi.js';
import { runtimeDirectory } from './runtime-files.js';

const start = workerData as {
  module: WebAssembly.Module; port: MessagePort; control: Int32Array;
  files: Map<string, Uint8Array>; args: string[]; cwd: string; env: Record<string, string>;
  operations: number; openFiles: number;
};
try {
  const libraries = new Map<string, Inode>();
  for (const [path, bytes] of start.files) {
    const parts = path.split('/');
    const name = parts.pop()!;
    let directory = libraries;
    for (const part of parts) {
      let child = directory.get(part);
      if (!child) { child = new Directory(new Map()); directory.set(part, child); }
      if (!(child instanceof Directory)) throw new TypeError('Conflicting Ruby library directory');
      directory = child.contents;
    }
    directory.set(name, new File(bytes, { readonly: true }));
  }
  start.files.clear();
  const env = { GEM_HOME: '/.ruby-libraries', GEM_PATH: '/.ruby-libraries:/usr/local/lib/ruby/gems/4.0.0', ...start.env };
  const runtimeFiles = runtimeDirectory(new URL('./runtime/usr/local/lib/', import.meta.url));
  // WASI's process stubs can report success without executing anything.
  runtimeFiles.set('safe_bash_startup.rb', new File(new TextEncoder().encode(`
module Kernel
  [:system, :spawn, :exec, :\`].each do |name|
    define_method(name) { |*| raise NotImplementedError, "Safe Bash Ruby does not support subprocesses (#{name})" }
    module_function name
  end
end
class << Process
  [:spawn, :exec].each do |name|
    define_method(name) { |*| raise NotImplementedError, "Safe Bash Ruby does not support subprocesses (#{name})" }
  end
end
class << IO
  def popen(*)
    raise NotImplementedError, 'Safe Bash Ruby does not support subprocesses (popen)'
  end
end
# Ruby's Gem marker follows --disable-gems and RUBYOPT; the WASI build needs
# its on-disk RubyGems implementation loaded when that marker is present.
require '/usr/local/lib/safe_bash_threads.rb'
require 'rubygems' if defined?(Gem)
`), { readonly: true }));
  const runtime = createRubyWasi({ args: ['ruby', '-C', start.cwd, '-r/usr/local/lib/safe_bash_startup.rb', ...start.args],
    env: Object.entries(env).map(([name, value]) => `${name}=${value}`),
    runtime: runtimeFiles, libraries,
    operations: start.operations, openFiles: start.openFiles,
    call(op, ...args) {
      Atomics.store(start.control, 0, 0);
      if (Atomics.load(start.control, 1)) throw new Error('Ruby execution cancelled');
      start.port.postMessage({ op, args });
      while (Atomics.load(start.control, 0) === 0 && !Atomics.load(start.control, 1)) Atomics.wait(start.control, 0, 0);
      if (Atomics.load(start.control, 1)) throw new Error('Ruby execution cancelled');
      const reply = receiveMessageOnPort(start.port)?.message;
      if (!reply) throw new Error('Ruby filesystem reply is missing');
      if (reply.error) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
      return reply.value;
    },
  });
  const clockResolution = runtime.wasiImport.clock_res_get!;
  runtime.wasiImport.clock_res_get = (clock, pointer) => {
    // A host exception unwinds Wasm; Ruby rescue/ensure cannot intercept it.
    if (Atomics.load(start.control, 1)) throw new Error('Ruby execution cancelled');
    if (clock === -1 && pointer === 0) return 0;
    return clockResolution(clock, pointer);
  };
  const instance = await WebAssembly.instantiate(start.module, { wasi_snapshot_preview1: runtime.wasiImport });
  const exitCode = runtime.start(instance as unknown as Parameters<typeof runtime.start>[0]);
  parentPort!.postMessage({ exitCode });
} catch (error) { parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
finally { start.port.close(); parentPort!.close(); }
