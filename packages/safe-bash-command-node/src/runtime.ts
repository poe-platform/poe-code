import { fileOperationsSource } from './file-operations.js';
import { bufferSource } from './commands/node/buffer.js';
import { bufferWriteSource } from './buffer-write.js';
import { webPlatformSource } from './web-platform.js';
import { webStreamAdaptersSource } from './web-stream-adapters.js';
import { readlineSource } from './readline.js';
import { eventsSource } from './events.js';
import { cryptoSource, cryptoSigningSource } from './crypto.js';
import { builtinsSource } from './builtins.js';
import { fileStreamsSource } from './file-streams.js';
import { stdioSource } from './stdio.js';
import { fileDescriptorsSource } from './file-descriptors.js';
import { fileStatsSource } from './file-stats.js';
import { zlibSource } from './zlib.js';
import { zlibStreamsSource } from './zlib-streams.js';
import { timersSource } from './timers.js';
import { childProcessSource } from './child-process.js';
import { intlSource } from './intl.js';
import { v8Source } from './v8.js';

/** Executed only inside QuickJS. Private bridges never expose host objects to the guest. */
export const bootstrap = String.raw`
(() => {
// QuickJS inherits stack access from Error.prototype. Give constructed Node
// errors their own property so replacement stays hidden and deletion still works.
const getErrorStack = Object.getOwnPropertyDescriptor(Error.prototype, 'stack').get;
for (const NativeError of [Error, TypeError, RangeError, SyntaxError, ReferenceError, URIError, EvalError, AggregateError]) {
  const ownStack = error => Object.defineProperty(error, 'stack', {
    value: getErrorStack.call(error), writable: true, configurable: true, enumerable: false,
  });
  const NodeError = new Proxy(NativeError, {
    apply(target, receiver, args) { return ownStack(Reflect.apply(target, receiver, args)); },
    construct(target, args, newTarget) { return ownStack(Reflect.construct(target, args, newTarget)); },
  });
  if (NativeError.name !== 'Error') Object.setPrototypeOf(NodeError, Error);
  Object.defineProperty(NativeError.prototype, 'constructor', { value: NodeError, writable: true, configurable: true });
  globalThis[NativeError.name] = NodeError;
}
const bridge = globalThis.__host;
const monotonicTime = globalThis.__hrtime;
delete globalThis.__hrtime;
const bufferEquals = globalThis.__bufferEquals;
delete globalThis.__bufferEquals;
delete globalThis.__host;
const updateHash = globalThis.__hashUpdate;
delete globalThis.__hashUpdate;
const schedule = globalThis.__schedule;
const scheduleTick = globalThis.__nextTick;
const cancelTimer = globalThis.__cancelTimer;
const exitProcess = globalThis.__exitProcess;
delete globalThis.__exitProcess;
const reportCallbackError = globalThis.__reportCallbackError;
delete globalThis.__schedule;
delete globalThis.__nextTick;
delete globalThis.__cancelTimer;
delete globalThis.__reportCallbackError;
globalThis.global = globalThis;
const runCallback = (callback, args) => {
  try {
    const result = callback(...args);
    if (result instanceof Promise) result.then(undefined, reportCallbackError);
  } catch (error) { reportCallbackError(error); }
};
${timersSource}
globalThis.queueMicrotask = callback => {
  if (typeof callback !== 'function') throw new TypeError('Microtask callback must be a function');
  Promise.resolve().then(() => runCallback(callback, []));
};
const errno = Object.freeze({ENOENT:2, EBADF:9});
const byteSet = Function.prototype.call.bind(Uint8Array.prototype.set);
const call = (op, ...args) => {
  let binary, length;
  if (op === 'fileWrite') {
    const bytes = args[1];
    args[1] = bufferLength(bytes);
    const size = args[1], storage = bufferStorage(bytes), start = bufferByteOffset(bytes);
    binary = offset => {
      const remaining = size - offset;
      const chunk = new bufferBytes(remaining < 65536 ? remaining : 65536);
      byteSet(chunk, new bufferBytes(storage, start + offset, bufferLength(chunk)));
      return bufferStorage(chunk);
    };
  } else if (op === 'decode' || op === 'decodeText' || op === 'transcode') {
    const bytes = new bufferBytes(args.shift());
    binary = bufferStorage(bytes);
    length = bufferLength(bytes);
  } else if (op === 'dateTimeFormat') binary = args.shift();
  const response = bridge(op, JSON.stringify(args), binary, length);
  if (op === 'dateTimeFormatCreate' && typeof response !== 'string') return response;
  // Copy external bridge storage into guest-owned memory so retained reads count
  // against the QuickJS heap limit. Typed-array construction avoids numeric JSON.
  if (typeof response !== 'string') return new Buffer(new bufferBytes(response));
  const result = JSON.parse(response);
  if (result.error) {
    const ErrorClass = { TypeError, RangeError, SyntaxError }[result.error.name] || Error;
    const error = Object.assign(new ErrorClass(result.error.message), {code: result.error.code});
    if (result.error.errno !== undefined) error.errno = result.error.errno;
    if (Object.hasOwn(errno, error.code)) error.errno = -errno[error.code];
    throw error;
  }
  return result.value;
};
${intlSource}
const encoding = value => {
  if (value != null && !Buffer.isEncoding(value)) throw Object.assign(new TypeError('Unknown encoding: ' + value), {code:'ERR_INVALID_ARG_VALUE'});
  return value;
};
const __safeBashBuffer = {
  equals: bufferEquals,
  encode: (value, encoding) => call('encode', value, encoding),
  decodeView: (view, encoding) => call('decode', view, encoding),
  isEncoding: value => call('isEncoding', value),
  byteLength: (value, encoding) => call('byteLength', value, encoding),
};
${bufferSource}
${bufferWriteSource}
globalThis.Buffer = Buffer;
const bufferModule = { Buffer, transcode(source, fromEncoding, toEncoding) {
  if (!(source instanceof bufferBytes) || !ArrayBuffer.isView(source)) throw Object.assign(new TypeError('The "source" argument must be a Buffer or Uint8Array'), {code:'ERR_INVALID_ARG_TYPE'});
  if (bufferLength(source) === 0) return Buffer.alloc(0);
  const normalize = value => {
    if (value == null || value === '') return 'utf8';
    if (value instanceof String) value = String.prototype.valueOf.call(value);
    if (typeof value === 'string') {
      const name = value.toLowerCase();
      if (['utf8','utf-8'].includes(name)) return 'utf8';
      if (['utf16le','utf-16le','ucs2','ucs-2'].includes(name)) return 'utf16le';
      if (['latin1','binary'].includes(name)) return 'latin1';
      if (name === 'ascii') return name;
    }
    throw Object.assign(new Error('Unable to transcode Buffer [U_ILLEGAL_ARGUMENT_ERROR]'), {code:'U_ILLEGAL_ARGUMENT_ERROR',errno:1});
  };
  return call('transcode', source, normalize(fromEncoding), normalize(toEncoding));
} };
globalThis.TextEncoder = class TextEncoder {
  get encoding() { return 'utf-8'; }
  encode(value = '') { return new Uint8Array(call('encode', String(value))); }
  encodeInto(value, destination) {
    if (!(destination instanceof Uint8Array)) throw new TypeError('Expected a Uint8Array destination');
    const result = call('encodeInto', String(value), destination.length);
    destination.set(result.bytes);
    return { read: result.read, written: result.written };
  }
};
globalThis.TextDecoder = class TextDecoder {
  #id; #encoding; #fatal; #ignoreBOM;
  constructor(label = 'utf-8', options = {}) {
    const result = call('createDecoder', String(label), !!options.fatal, !!options.ignoreBOM);
    this.#id = result.id; this.#encoding = result.encoding;
    this.#fatal = !!options.fatal; this.#ignoreBOM = !!options.ignoreBOM;
  }
  get encoding() { return this.#encoding; }
  get fatal() { return this.#fatal; }
  get ignoreBOM() { return this.#ignoreBOM; }
  decode(input = new Uint8Array(), options = {}) {
    if (input instanceof ArrayBuffer) input = new Uint8Array(input);
    else if (ArrayBuffer.isView(input)) input = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    else throw new TypeError('Expected an ArrayBuffer or view');
    return call('decodeText', input, this.#id, !!options.stream);
  }
};
${webPlatformSource}
const urlError = (code, message) => Object.assign(new TypeError(message), {code});
const fileURLToPath = value => {
  const parsed = typeof value === 'string' ? new URL(value) : value;
  if (!(parsed instanceof URL)) throw new TypeError('Expected a file URL');
  if (parsed.protocol !== 'file:') throw urlError('ERR_INVALID_URL_SCHEME','The URL must be of scheme file');
  if (parsed.hostname !== '') throw urlError('ERR_INVALID_FILE_URL_HOST','File URL host must be empty or localhost');
  if (parsed.pathname.toLowerCase().includes('%2f')) throw urlError('ERR_INVALID_FILE_URL_PATH','Encoded slashes are not allowed');
  return decodeURIComponent(parsed.pathname);
};
let pathDecoder;
const filePath = value => {
  if (value instanceof URL) value = fileURLToPath(value);
  if (value instanceof Uint8Array) value = (pathDecoder ??= new TextDecoder('utf-8', {fatal:true,ignoreBOM:true})).decode(value);
  if (typeof value !== 'string' || value.includes('\0')) throw new TypeError('Expected a virtual path');
  return value;
};
const fileEncoding = (options, allowBuffer = false) => {
  if (options !== null && typeof options === 'object') {
    for (const key of Object.keys(options)) if (key !== 'encoding') throw new Error('Unsupported fs option: ' + key);
    options = options.encoding;
  }
  return allowBuffer && options === 'buffer' ? options : encoding(options);
};
const writeOptions = (options, flag = 'w') => {
  if (typeof options === 'string') options = {encoding:options};
  options ??= {};
  if (typeof options !== 'object') throw new TypeError('Expected write options');
  for (const key of Object.keys(options)) if (!['encoding','flag','mode'].includes(key)) throw new TypeError('Unsupported fs option: ' + key);
  const mode = options.mode;
  if (mode != null && (!Number.isInteger(mode) || mode < 0 || mode > 0o7777)) throw new TypeError('Invalid file mode');
  return {encoding:encoding(options.encoding),flag:options.flag ?? flag,mode};
};
const directoryOptions = options => {
  if (typeof options === 'string') options = {encoding:options};
  options ??= {};
  if (typeof options !== 'object') throw new TypeError('Expected directory options');
  for (const key of Object.keys(options)) if (!['encoding','withFileTypes','recursive'].includes(key)) throw new TypeError('Unsupported directory option: ' + key);
  if (options.recursive !== undefined && typeof options.recursive !== 'boolean') throw new TypeError('Expected boolean recursive');
  const enc = options.encoding || 'utf8';
  if (enc !== 'buffer') encoding(enc);
  return {encoding:enc,withFileTypes:!!options.withFileTypes,recursive:!!options.recursive};
};
class Dirent {
  #type;
  constructor(name, type, parentPath) { this.name = name; this.#type = type; this.parentPath = parentPath; }
  get path() { return this.parentPath; }
  isFile() { return this.#type === 'file'; }
  isDirectory() { return this.#type === 'directory'; }
  isSymbolicLink() { return this.#type === 'symlink'; }
  isCharacterDevice() { return this.#type === 'character'; }
  isBlockDevice() { return false; }
  isFIFO() { return this.#type === 'fifo'; }
  isSocket() { return this.#type === 'socket'; }
}
const fs = {
  Dirent,
  readdirSync(path, options) {
    path = filePath(path);
    options = directoryOptions(options);
    const enc = options.encoding;
    return call('readdir', path, options.recursive, options.withFileTypes).map(entry => {
      const bytes = Buffer.from(entry.name), name = enc === 'buffer' ? bytes : bytes.toString(enc);
      return options.withFileTypes ? new Dirent(name, entry.type, entry.parentPath ?? path) : name;
    });
  },
  readdir(path, options, callback) {
    if (typeof options === 'function') { callback = options; options = undefined; }
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    path = filePath(path);
    options = directoryOptions(options);
    setImmediate(() => {
      let entries;
      try { entries = fs.readdirSync(path, options); }
      catch (error) { return callback(error); }
      return callback(null, entries);
    });
  },
  readFileSync(path, enc) {
    if (typeof path !== 'number') path = filePath(path);
    enc = fileEncoding(enc);
    let bytes;
    if (typeof path === 'number' && path > 2) {
      const chunks = [];
      while (true) {
        const chunk = call('fileRead', path, 65536);
        if (!chunk.length) break;
        chunks.push(chunk);
      }
      bytes = Buffer.concat(chunks);
    } else bytes = call('read', path);
    return enc ? bytes.toString(enc) : bytes;
  },
  writeFileSync(path, data, options) {
    if (typeof path !== 'number') path = filePath(path);
    options = writeOptions(options);
    const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(data, typeof data === 'string' ? options.encoding : undefined);
    if (typeof path === 'number' && path <= 2) { call('write', path, Array.from(bytes)); return; }
    const owned = typeof path !== 'number', fd = owned ? fs.openSync(path, options.flag, options.mode) : path;
    try {
      let offset = 0;
      while (offset < bytes.length) offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);
    } finally { if (owned) fs.closeSync(fd); }
  },
  readFile(path, options, callback) {
    if (typeof options === 'function') { callback = options; options = undefined; }
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    const enc = fileEncoding(options);
    if (typeof path !== 'number') path = filePath(path);
    setImmediate(() => {
      let data;
      try { data = fs.readFileSync(path, enc); }
      catch (error) { return callback(error); }
      return callback(null, data);
    });
  },
  writeFile(path, data, options, callback) {
    if (typeof options === 'function') { callback = options; options = undefined; }
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    options = writeOptions(options);
    if (typeof path !== 'number') path = filePath(path);
    setImmediate(() => {
      try { fs.writeFileSync(path, data, options); }
      catch (error) { return callback(error); }
      return callback(null);
    });
  },
  existsSync(path) { try { call('stat', filePath(path)); return true; } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false; throw e; } },
  accessSync(path, mode = 0) {
    if (!Number.isInteger(mode) || mode < 0 || mode > 7) throw new TypeError('Invalid access mode');
    call('access', filePath(path), mode);
  },
  access(path, mode, callback) {
    if (typeof mode === 'function') { callback = mode; mode = undefined; }
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    if (mode !== undefined && (!Number.isInteger(mode) || mode < 0 || mode > 7)) throw new TypeError('Invalid access mode');
    path = filePath(path);
    setImmediate(() => {
      try { fs.accessSync(path, mode); } catch (error) { return callback(error); }
      return callback(null);
    });
  },
  readlinkSync(path, options) {
    const enc = fileEncoding(options, true), bytes = Buffer.from(call('readlink', filePath(path)));
    return enc === 'buffer' ? bytes : bytes.toString(enc);
  },
  mkdirSync(path, options = {}) { call('mkdir', filePath(path), options.recursive === true); },
  rmdirSync(path, options = {}) {
    if (options === null || typeof options !== 'object' || Object.keys(options).length) throw new TypeError('Unsupported rmdir options');
    call('rmdir', filePath(path));
  },
  unlinkSync(path) { call('unlink', filePath(path)); },
  unlink(path, callback) {
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    path = filePath(path);
    setImmediate(() => {
      try { fs.unlinkSync(path); } catch (error) { return callback(error); }
      return callback(null);
    });
  },
};
for (const native of [false, true]) {
  const realpathSync = (path, options) => {
    const enc = fileEncoding(options, true);
    const resolved = call('realpath', filePath(path), native);
    return enc === 'buffer' ? Buffer.from(resolved) : enc ? Buffer.from(resolved).toString(enc) : resolved;
  };
  const realpath = (path, options, callback) => {
    if (typeof options === 'function') { callback = options; options = undefined; }
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    const enc = fileEncoding(options, true);
    path = filePath(path);
    if (!native) {
      path = call('resolve', process.cwd(), path);
    }
    setImmediate(() => {
      let resolved;
      try { resolved = realpathSync(path, enc); } catch (error) { return callback(error); }
      return callback(null, resolved);
    });
  };
  if (native) { fs.realpathSync.native = realpathSync; fs.realpath.native = realpath; }
  else { fs.realpathSync = realpathSync; fs.realpath = realpath; }
}
fs.promises = {
  async access(path, mode) { fs.accessSync(path, mode); },
  async readFile(path, encoding) { return fs.readFileSync(path, encoding); },
  async writeFile(path, data, encoding) { fs.writeFileSync(path, data, encoding); },
  async readdir(path, options) { return fs.readdirSync(path, options); },
};
${fileStatsSource}
const https = {
  get() { throw new Error('Network access is unavailable in embedded Node'); },
  request() { throw new Error('Network access is unavailable in embedded Node'); },
};
function __setup(config, platformSource) {
  function hrtime(previous) {
    if (previous !== undefined) {
      if (!Array.isArray(previous)) throw Object.assign(new TypeError('The "time" argument must be an Array.'), {code:'ERR_INVALID_ARG_TYPE'});
      if (previous.length !== 2) throw Object.assign(new RangeError('The "time" argument must contain two entries.'), {code:'ERR_OUT_OF_RANGE'});
    }
    const now = monotonicTime();
    const time = [Math.floor(now / 1000), Math.floor((now % 1000) * 1e6)];
    if (previous !== undefined) {
      time[0] -= previous[0]; time[1] -= previous[1];
      if (time[1] < 0) { time[0]--; time[1] += 1e9; }
    }
    return time;
  }
  hrtime.bigint = () => {
    const time = hrtime();
    return BigInt(time[0]) * 1000000000n + BigInt(time[1]);
  };
  let exitCode;
  globalThis.process = {argv: config.argv, argv0: 'node', execPath: '/virtual/bin/node', execArgv: [], version: 'v22.0.0', versions: {node: '22.0.0'}, platform: 'linux', arch: 'x64', pid: 1, ppid: 0, env: config.env, cwd: () => config.cwd, hrtime,
    get exitCode() { return exitCode; },
    set exitCode(code) {
      if (code === undefined || code === null) { exitCode = undefined; return; }
      if (typeof code === 'string' && code.trim() !== '' && !Number.isNaN(Number(code))) code = Number(code);
      if (typeof code !== 'number') throw Object.assign(new TypeError('The "code" argument must be of type number.'), {code:'ERR_INVALID_ARG_TYPE'});
      if (!Number.isInteger(code)) throw Object.assign(new RangeError('The value of "code" is out of range. It must be an integer.'), {code:'ERR_OUT_OF_RANGE'});
      exitCode = code | 0;
    },
    exit(code) {
      if (code !== undefined) process.exitCode = code;
      const value = process.exitCode ?? 0;
      if (!process._exiting) { process._exiting = true; process.emit('exit', value); }
      exitProcess(process.exitCode ?? 0);
      while (true) {}
    },
    chdir(directory) { config.cwd = call('chdir', directory); },
    umask(mask) {
      if (mask !== undefined) throw Object.assign(new Error('Changing process.umask is unsupported; configure filesystem permissions'), {code:'ERR_METHOD_NOT_IMPLEMENTED'});
      return 0;
    },
    nextTick(callback, ...args) {
      if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
      scheduleTick(() => runCallback(callback, args));
    },
    release: { name: 'node' },
  };
  Object.defineProperty(process, Symbol.toStringTag, {value:'process', writable:true});
  globalThis.console = {
    log: (...values) => { process.stdout.write(util.format(...values) + '\n'); },
    error: (...values) => { process.stderr.write(util.format(...values) + '\n'); },
  };
  console.warn = console.error;
  console.info = console.log;
  const path = {sep:'/', delimiter:':',
    isAbsolute(value) {
      if (typeof value !== 'string') throw Object.assign(new TypeError('Expected a string path'), {code:'ERR_INVALID_ARG_TYPE'});
      return value.startsWith('/');
    },
    resolve: (...parts) => parts.reduce((base, part) => call('resolve', base, part), config.cwd),
    dirname: value => call('dirname', value),
    join: (...parts) => call('path', 'join', ...parts),
    basename: (value, suffix) => call('path', 'basename', value, suffix),
    normalize: value => call('path', 'normalize', value),
    parse: value => call('path', 'parse', value),
    format: value => call('path', 'format', value),
    extname: value => call('path', 'extname', value),
    relative: (from, to) => call('path', 'relative', from, to),
  };
  path.posix = path;
  ${builtinsSource}
  ${cryptoSource}
  ${v8Source}
  const child = {};
  globalThis.performance = { now: () => call('performanceNow') };
  const builtins = { fs, 'fs/promises': fs.promises, https, child_process: child, path, process: globalThis.process, buffer: bufferModule,
    crypto, os, util, url, v8, assert, 'assert/strict': strictAssert, perf_hooks: { performance },
    timers: { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate },
    'timers/promises': timerPromises };
  const platform = {exports:{}};
  const platformRequire = name => {
    if (!Object.hasOwn(builtins, name)) throw new Error('Unsupported platform import: ' + name);
    return builtins[name];
  };
  new Function('require', 'module', platformSource)(platformRequire, platform);
  const equalCryptoBytes = platform.exports.equalCryptoBytes;
  delete platform.exports.equalCryptoBytes;
  Object.assign(builtins, platform.exports);
  ${eventsSource}
  ${cryptoSigningSource}
  Object.setPrototypeOf(process, builtins.events.EventEmitter.prototype);
  builtins.events.EventEmitter.call(process);
  ${webStreamAdaptersSource}
  ${readlineSource}
  ${stdioSource}
  ${childProcessSource}
  ${fileDescriptorsSource}
  ${fileOperationsSource}
  ${fileStreamsSource}
  ${zlibSource}
  ${zlibStreamsSource}
  const cache = Object.create(null);
  const load = parent => {
    const resolve = name => {
      if (typeof name !== 'string') throw new TypeError('Module name must be a string');
      const builtin = name.startsWith('node:') ? name.slice(5) : name;
      return Object.hasOwn(builtins, builtin) ? name : call('moduleResolve', parent.filename, name);
    };
    const require = name => {
      const filename = resolve(name);
      const builtin = filename.startsWith('node:') ? filename.slice(5) : filename;
      if (Object.hasOwn(builtins, builtin)) return builtins[builtin];
      if (Object.hasOwn(cache, filename)) return cache[filename].exports;
      const bundled = filename.startsWith('bundled:');
      let source = bundled ? call('package', filename.slice(8)) : call('source', filename);
      if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
      if (source.startsWith('#!')) { const end = source.indexOf('\n'); source = end < 0 ? '' : source.slice(end); }
      const module = {id:filename, filename, exports:{}, loaded:false, parent, children:[]};
      module.require = load(module);
      cache[filename] = module;
      parent.children.push(module);
      try {
        if (!bundled && filename.endsWith('.json')) module.exports = JSON.parse(source);
        else new Function('exports', 'require', 'module', '__filename', '__dirname', source)(module.exports, module.require, module, filename, path.dirname(filename));
        module.loaded = true;
        return module.exports;
      } catch (e) { delete cache[filename]; parent.children.splice(parent.children.indexOf(module), 1); throw e; }
    };
    require.resolve = resolve;
    require.cache = cache;
    require.main = main;
    return require;
  };
  const main = {id:'.', filename:config.filename.startsWith('/') ? config.filename : path.join(config.cwd, config.filename), exports:{}, loaded:false, parent:null, children:[]};
  builtins.module = {
    createRequire(filename) {
      if (filename instanceof URL || typeof filename === 'string' && filename.startsWith('file:')) filename = url.fileURLToPath(filename);
      if (typeof filename !== 'string' || !filename.startsWith('/')) throw new TypeError('createRequire expects an absolute virtual filename or file URL');
      return load({filename:filename.endsWith('/') ? filename + '[require]' : filename, children:[]});
    },
  };
  process.getBuiltinModule = name => {
    if (typeof name !== 'string') throw Object.assign(new TypeError('Module name must be a string'), {code:'ERR_INVALID_ARG_TYPE'});
    const builtin = name.startsWith('node:') ? name.slice(5) : name;
    return Object.hasOwn(builtins, builtin) ? builtins[builtin] : undefined;
  };
  globalThis.__filename = config.filename;
  globalThis.__dirname = config.filename.startsWith('/') ? path.dirname(config.filename) : config.cwd;
  main.require = load(main);
  if (!config.moduleMode && config.filename.startsWith('/')) cache[config.filename] = main;
  globalThis.require = main.require;
  globalThis.module = main;
  globalThis.exports = module.exports;
  return Object.fromEntries(Object.entries(builtins).map(([name, value]) => [name, Object.keys(value)]));
}
return __setup;
})()
`;
