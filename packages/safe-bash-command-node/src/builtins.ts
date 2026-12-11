/** Node helpers run inside the guest; only byte-oriented crypto calls cross out. */
export const builtinsSource = String.raw`
// Capture intrinsics before guest code can replace constructors, getters or methods.
const HashBytes = Uint8Array;
const hashView = Object.getPrototypeOf(HashBytes.prototype);
const hashBuffer = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(hashView, 'buffer').get);
const hashOffset = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(hashView, 'byteOffset').get);
const hashLength = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(hashView, 'byteLength').get);
const copyHashBytes = Function.prototype.call.bind(HashBytes.prototype.set);
const finalized = () => Object.assign(new Error('Digest already called'), {code:'ERR_CRYPTO_HASH_FINALIZED'});
const hash = (algorithm, key) => {
  const id = call('hashCreate', algorithm, key === undefined ? null : Array.from(Buffer.from(key)));
  let done = false;
  return {
    update(data, enc) {
      if (done) throw finalized();
      const bytes = data instanceof HashBytes ? data : Buffer.from(data, enc);
      const length = hashLength(bytes), offset = hashOffset(bytes), buffer = hashBuffer(bytes);
      updateHash(id, undefined, length);
      // A private, fixed-size buffer avoids species constructors and whole-input copies.
      const chunk = new HashBytes(length < 65536 ? length : 65536);
      for (let position = 0; position < length; position += 65536) {
        const count = length - position < 65536 ? length - position : 65536;
        copyHashBytes(chunk, new HashBytes(buffer, offset + position, count));
        updateHash(id, hashBuffer(chunk), count);
      }
      return this;
    },
    digest(enc) {
      if (done) throw finalized();
      encoding(enc); done = true;
      const bytes = Buffer.from(call('hashDigest', id));
      return enc ? bytes.toString(enc) : bytes;
    },
  };
};
const randomFillView = (value, offset, size) => {
  const view = ArrayBuffer.isView(value);
  if (!view && !(value instanceof ArrayBuffer)) throw Object.assign(new TypeError('Expected an ArrayBuffer or ArrayBufferView'), {code:'ERR_INVALID_ARG_TYPE'});
  const width = value.BYTES_PER_ELEMENT || 1;
  if (typeof offset !== 'number') throw Object.assign(new TypeError('Expected a numeric offset'), {code:'ERR_INVALID_ARG_TYPE'});
  offset *= width;
  if (Number.isNaN(offset) || offset < 0 || offset > Math.min(value.byteLength, 2147483647)) throw Object.assign(new RangeError('Invalid random fill offset'), {code:'ERR_OUT_OF_RANGE'});
  offset >>>= 0;
  if (size === undefined) size = value.byteLength - offset;
  else {
    if (typeof size !== 'number') throw Object.assign(new TypeError('Expected a numeric size'), {code:'ERR_INVALID_ARG_TYPE'});
    size *= width;
    if (Number.isNaN(size) || size < 0 || size > 2147483647 || size + offset > value.byteLength) throw Object.assign(new RangeError('Invalid random fill size'), {code:'ERR_OUT_OF_RANGE'});
    size >>>= 0;
  }
  if (size === 0) return null;
  return new Uint8Array(view ? value.buffer : value, (view ? value.byteOffset : 0) + offset, size);
};
const crypto = {
  createHash: algorithm => hash(algorithm),
  createHmac: (algorithm, key) => hash(algorithm, key),
  randomUUID: () => call('randomUUID'),
  randomBytes: size => Buffer.from(call('randomBytes', size)),
  randomFillSync(value, offset = 0, size) {
    const bytes = randomFillView(value, offset, size);
    if (bytes) bytes.set(call('randomBytes', bytes.byteLength));
    return value;
  },
  randomFill(value, offset, size, callback) {
    if (!ArrayBuffer.isView(value) && !(value instanceof ArrayBuffer)) throw Object.assign(new TypeError('Expected an ArrayBuffer or ArrayBufferView'), {code:'ERR_INVALID_ARG_TYPE'});
    if (typeof offset === 'function') { callback = offset; offset = 0; size = value.length; }
    else if (typeof size === 'function') { callback = size; size = value.length - offset; }
    if (typeof callback !== 'function') throw Object.assign(new TypeError('Expected a random fill callback'), {code:'ERR_INVALID_ARG_TYPE'});
    const bytes = randomFillView(value, offset, size);
    if (!bytes) { callback(null, value); return; }
    try { bytes.set(call('randomBytes', bytes.byteLength)); }
    catch (error) { setImmediate(() => callback(error)); return; }
    setImmediate(() => callback(null, value));
  },
};
const webcrypto = {
  getRandomValues(value) {
    if (this !== webcrypto) throw Object.assign(new TypeError('Expected a Crypto receiver'), {code:'ERR_INVALID_THIS'});
    if (!ArrayBuffer.isView(value) || ![Int8Array,Uint8Array,Uint8ClampedArray,Int16Array,Uint16Array,Int32Array,Uint32Array,BigInt64Array,BigUint64Array].some(Type => value instanceof Type)) throw new DOMException('Expected an integer TypedArray', 'TypeMismatchError');
    if (value.byteLength > 65536) throw new DOMException('Random values exceed 65536 bytes', 'QuotaExceededError');
    new Uint8Array(value.buffer, value.byteOffset, value.byteLength).set(call('randomBytes', value.byteLength));
    return value;
  },
  randomUUID() {
    if (this !== webcrypto) throw Object.assign(new TypeError('Expected a Crypto receiver'), {code:'ERR_INVALID_THIS'});
    return call('randomUUID');
  },
};
crypto.webcrypto = webcrypto;
crypto.getRandomValues = webcrypto.getRandomValues.bind(webcrypto);
globalThis.crypto = webcrypto;
const os = {
  constants: {errno},
  EOL:'\n', devNull:'/dev/null', platform:()=>process.platform, arch:()=>process.arch,
  type:()=> 'Linux', release:()=> '6.1.0', hostname:()=> 'localhost', endianness:()=> 'LE',
  homedir:()=>process.env.HOME || '/home/user', tmpdir:()=>process.env.TMPDIR || '/tmp',
  cpus:()=>[{model:'Virtual CPU',speed:2400,times:{user:0,nice:0,sys:0,idle:0,irq:0}}],
};
const inspect = value => {
  if (typeof value !== 'object' || value === null) return String(value);
  const seen = new WeakSet();
  return JSON.stringify(value, (_, entry) => {
    if (typeof entry === 'bigint') return String(entry) + 'n';
    if (entry && typeof entry === 'object') { if (seen.has(entry)) return '[Circular]'; seen.add(entry); }
    return entry;
  });
};
const debugPatterns = process.env.NODE_DEBUG ? process.env.NODE_DEBUG.toUpperCase().split(',') : [];
const deprecationCodes = new Set();
const debugMatches = (name, pattern) => {
  let index=0, token=0, star=-1, matched=0;
  while (index < name.length) {
    if (pattern[token] === '*') { star=token++; matched=index; }
    else if (pattern[token] === name[index]) { token++; index++; }
    else if (star >= 0 && !'\n\r\u2028\u2029'.includes(name[matched])) { token=star+1; index=++matched; }
    else return false;
  }
  while (pattern[token] === '*') token++;
  return token === pattern.length;
};
const customPromisify = Symbol.for('nodejs.util.promisify.custom');
const util = {
  TextEncoder, TextDecoder, inspect,
  promisify(original) {
    'use strict';
    if (typeof original !== 'function') throw Object.assign(new TypeError('Expected a function to promisify'), {code:'ERR_INVALID_ARG_TYPE'});
    const custom = customPromisify;
    if (original[custom]) {
      const fn = original[custom];
      if (typeof fn !== 'function') throw Object.assign(new TypeError('Expected a function for util.promisify.custom'), {code:'ERR_INVALID_ARG_TYPE'});
      return Object.defineProperty(fn, custom, {value:fn,enumerable:false,writable:false,configurable:true});
    }
    function promisified(...args) {
      return new Promise((resolve,reject) => {
        args.push((error,value) => error ? reject(error) : resolve(value));
        Reflect.apply(original,this,args);
      });
    }
    Object.setPrototypeOf(promisified,Object.getPrototypeOf(original));
    Object.defineProperty(promisified,custom,{value:promisified,enumerable:false,writable:false,configurable:true});
    return Object.defineProperties(promisified,Object.getOwnPropertyDescriptors(original));
  },
  deprecate(fn, message, code) {
    if (typeof fn !== 'function') throw new TypeError('Expected a function to deprecate');
    if (code !== undefined && typeof code !== 'string') throw Object.assign(new TypeError('Deprecation code must be a string'),{code:'ERR_INVALID_ARG_TYPE'});
    let warned=false;
    function deprecated(...args) {
      if (!warned && !process.noDeprecation) {
        warned=true;
        if (code === undefined || !deprecationCodes.has(code)) {
          if (typeof message !== 'string' && !(message instanceof Error)) throw Object.assign(new TypeError('Deprecation message must be a string or Error'),{code:'ERR_INVALID_ARG_TYPE'});
          const warning=typeof message === 'string' ? Object.assign(new Error(message),{name:code === 'ExperimentalWarning' ? 'ExperimentalWarning' : 'DeprecationWarning'}) : message;
          if (typeof message === 'string' && code !== undefined && code !== 'ExperimentalWarning') warning.code=code;
          if (code !== undefined) deprecationCodes.add(code);
          const throws=warning.name === 'DeprecationWarning' && process.throwDeprecation;
          process.nextTick(() => {
            if (throws) throw warning;
            if (warning.name === 'DeprecationWarning' && process.noDeprecation) return;
            process.stderr.write('(node:'+process.pid+') '+(warning.code ? '['+warning.code+'] ' : '')+warning.name+': '+warning.message+'\n');
          });
        }
      }
      return new.target ? Reflect.construct(fn,args,new.target) : Reflect.apply(fn,this,args);
    }
    Object.setPrototypeOf(deprecated,fn);
    if (fn.prototype) deprecated.prototype=fn.prototype;
    Object.defineProperty(deprecated,'length',Object.getOwnPropertyDescriptor(fn,'length'));
    return deprecated;
  },
  debuglog(set, callback) {
    let category, enabled, initialized=false;
    const isEnabled = () => {
      if (enabled === undefined) {
        category=String.prototype.toUpperCase.call(set);
        enabled=debugPatterns.some(pattern=>debugMatches(category,pattern));
      }
      return enabled;
    };
    const output = (...args) => {
      if (isEnabled()) process.stderr.write(category+' '+process.pid+': '+(args.length ? util.format(...args) : '')+'\n');
    };
    Object.defineProperty(output,'enabled',{get:isEnabled,configurable:true,enumerable:true});
    const logger = (...args) => {
      if (enabled === false) return;
      isEnabled();
      if (!initialized) { initialized=true; if (typeof callback === 'function') callback(output); }
      return output(...args);
    };
    Object.defineProperty(logger,'enabled',{get:isEnabled,configurable:true,enumerable:true});
    return logger;
  },
  inherits(ctor, superCtor) {
    if (ctor == null || superCtor == null || superCtor.prototype === undefined) throw Object.assign(new TypeError('Expected constructors with prototypes'), {code:'ERR_INVALID_ARG_TYPE'});
    Object.defineProperty(ctor, 'super_', {value:superCtor,writable:true,configurable:true});
    Object.setPrototypeOf(ctor.prototype, superCtor.prototype);
  },
  format(format, ...args) {
    if (typeof format !== 'string') return [format, ...args].map(inspect).join(' ');
    let index=0;
    const output=format.replace(/%[sdifjoO%]/g, token => {
      if (token === '%%') return '%';
      if (index >= args.length) return token;
      const value=args[index++];
      if (token === '%s') return String(value);
      if (token === '%d') return String(Number(value));
      if (token === '%i') return String(parseInt(value,10));
      if (token === '%f') return String(parseFloat(value));
      return inspect(value);
    });
    return output + args.slice(index).map(value => ' ' + inspect(value)).join('');
  },
};
Object.defineProperty(util.promisify,'custom',{value:customPromisify,enumerable:false,writable:false,configurable:true});
const url = {
  get URL() { return globalThis.URL; }, get URLSearchParams() { return globalThis.URLSearchParams; },
  fileURLToPath,
  pathToFileURL(value) { return new URL('file://' + path.resolve(value).split('/').map(encodeURIComponent).join('/')); },
};
const deepEqual = (left, right, strict, seen = new Map()) => {
  if (Object.is(left,right) || !strict && left == right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (strict && Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  }
  if (left instanceof Date || right instanceof Date) return left instanceof Date && right instanceof Date && Object.is(+left,+right);
  if (left instanceof RegExp || right instanceof RegExp) return left instanceof RegExp && right instanceof RegExp && String(left) === String(right) && left.lastIndex === right.lastIndex;
  for (const value of [left,right]) {
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new TypeError('Deep assertions support plain objects, arrays, dates and regular expressions');
  }
  if (seen.has(left)) return seen.get(left) === right;
  seen.set(left,right);
  const keys=Reflect.ownKeys(left).filter(key=>Object.prototype.propertyIsEnumerable.call(left,key));
  const other=Reflect.ownKeys(right).filter(key=>Object.prototype.propertyIsEnumerable.call(right,key));
  return keys.length === other.length && keys.every(key=>Object.hasOwn(right,key) && deepEqual(left[key],right[key],strict,seen));
};
const assertFailure = (message, actual, expected, operator) => {
  if (message instanceof Error) throw message;
  throw Object.assign(new Error(message === undefined ? 'Assertion failed' : String(message)), {name:'AssertionError',code:'ERR_ASSERTION',actual,expected,operator});
};
const assert = (value, message) => { if (!value) assertFailure(message,value,true,'=='); };
Object.assign(assert, {
  ok:assert,
  fail:message=>assertFailure(message),
  equal:(left,right,message)=>{if(left != right)assertFailure(message,left,right,'==');},
  notEqual:(left,right,message)=>{if(left == right)assertFailure(message,left,right,'!=');},
  strictEqual:(left,right,message)=>{if(!Object.is(left,right))assertFailure(message,left,right,'strictEqual');},
  notStrictEqual:(left,right,message)=>{if(Object.is(left,right))assertFailure(message,left,right,'notStrictEqual');},
  deepEqual:(left,right,message)=>{if(!deepEqual(left,right,false))assertFailure(message,left,right,'deepEqual');},
  deepStrictEqual:(left,right,message)=>{if(!deepEqual(left,right,true))assertFailure(message,left,right,'deepStrictEqual');},
});
const strictAssert = Object.assign((value,message)=>assert(value,message),assert,{equal:assert.strictEqual,notEqual:assert.notStrictEqual,deepEqual:assert.deepStrictEqual});
assert.strict = strictAssert;
strictAssert.strict = strictAssert;
`;
