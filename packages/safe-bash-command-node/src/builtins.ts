/** Node helpers run inside the guest; only byte-oriented crypto calls cross out. */
export const builtinsSource = String.raw`
// Capture intrinsics before guest code can replace constructors, getters or methods.
const HashBytes = Uint8Array;
const hashView = Object.getPrototypeOf(HashBytes.prototype);
const hashBuffer = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(hashView, 'buffer').get);
const hashOffset = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(hashView, 'byteOffset').get);
const hashLength = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(hashView, 'byteLength').get);
const hashIsView = ArrayBuffer.isView;
const hashDataView = DataView;
const hashDataBuffer = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(hashDataView.prototype, 'buffer').get);
const hashDataOffset = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(hashDataView.prototype, 'byteOffset').get);
const hashDataLength = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(hashDataView.prototype, 'byteLength').get);
const copyHashBytes = Function.prototype.call.bind(HashBytes.prototype.set);
const cryptoArrayLength = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get);
const cryptoDefineProperty = Object.defineProperty, cryptoParse = JSON.parse;
const comparisonBytes = value => {
  let bytes;
  try {
    if (!hashIsView(value)) bytes = new HashBytes(value, 0, cryptoArrayLength(value));
    else {
      try { bytes = new HashBytes(hashBuffer(value), hashOffset(value), hashLength(value)); }
      catch { bytes = new HashBytes(hashDataBuffer(value), hashDataOffset(value), hashDataLength(value)); }
    }
  } catch {
    throw Object.assign(new TypeError('Expected an ArrayBuffer or ArrayBufferView'), {code:'ERR_INVALID_ARG_TYPE'});
  }
  // Noble reads length; do not let a replaced prototype getter change its scan.
  cryptoDefineProperty(bytes, 'length', {value:hashLength(bytes)});
  return bytes;
};
const finalized = () => Object.assign(new Error('Digest already called'), {code:'ERR_CRYPTO_HASH_FINALIZED'});
const hashOptions = (options, length) => {
  const size = options?.outputLength;
  if (size === undefined) return;
  if (typeof size !== 'number') throw Object.assign(new TypeError('Expected a numeric outputLength'), {code:'ERR_INVALID_ARG_TYPE'});
  if (!Number.isInteger(size) || size < 0 || size > 4294967295) throw Object.assign(new RangeError('Invalid outputLength'), {code:'ERR_OUT_OF_RANGE'});
  if (size !== length) throw Object.assign(new Error('Invalid digest length'), {code:'ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH'});
};
const hash = ([id, length], keyed = false) => {
  let done = false;
  const result = {
    update(data, enc) {
      if (done) throw finalized();
      const bytes = data instanceof HashBytes ? data : hashIsView(data)
        ? data instanceof hashDataView
          ? new HashBytes(hashDataBuffer(data), hashDataOffset(data), hashDataLength(data))
          : new HashBytes(hashBuffer(data), hashOffset(data), hashLength(data))
        : Buffer.from(data, enc);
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
  if (!keyed) result.copy = function(options) {
    if (done) throw finalized();
    hashOptions(options, length);
    return hash([call('hashCopy', id), length]);
  };
  return result;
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
  timingSafeEqual(left, right) {
    const a = comparisonBytes(left), b = comparisonBytes(right);
    if (a.length !== b.length) throw Object.assign(new RangeError('Input buffers must have the same byte length'), {code:'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH'});
    // Primitive metadata avoids guest JSON hooks. Views allocate no byte copies;
    // Noble equalBytes XORs every byte without an early exit on mismatches.
    // Its full scan runs under the guest heap and interrupt budgets.
    const result = cryptoParse(bridge('cryptoBound', '[' + a.length + ']'));
    if (result.error) throw new RangeError(result.error.message);
    return equalCryptoBytes(a, b);
  },
  createHash(algorithm, options) {
    const handle = call('hashCreate', algorithm, null);
    try { hashOptions(options, handle[1]); }
    catch (error) { call('hashDestroy', handle[0]); throw error; }
    return hash(handle);
  },
  createHmac: (algorithm, key) => hash(call('hashCreate', algorithm, Array.from(Buffer.from(key))), true),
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
  TextEncoder, TextDecoder,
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
  if (left instanceof Date || right instanceof Date) {
    if (!(left instanceof Date && right instanceof Date && Object.is(+left,+right))) return false;
  }
  if (left instanceof RegExp || right instanceof RegExp) {
    if (!(left instanceof RegExp && right instanceof RegExp && String(left) === String(right) && left.lastIndex === right.lastIndex)) return false;
  }
  const tag = Object.prototype.toString.call(left);
  if (tag !== Object.prototype.toString.call(right)) return false;
  let valueOf;
  switch (tag) {
    case '[object Number]': valueOf = Number.prototype.valueOf; break;
    case '[object Boolean]': valueOf = Boolean.prototype.valueOf; break;
    case '[object BigInt]': valueOf = BigInt.prototype.valueOf; break;
    case '[object Symbol]': valueOf = Symbol.prototype.valueOf; break;
    case '[object String]': valueOf = String.prototype.valueOf; break;
  }
  if (valueOf) {
    try { if (!Object.is(valueOf.call(left),valueOf.call(right))) return false; }
    catch { return false; }
  }
  if (seen.has(left)) return seen.get(left) === right;
  seen.set(left,right);
  try {
    if (left instanceof Map || left instanceof Set) {
      if (left.size !== right.size) return false;
      const unmatched = new Set(right.keys());
      for (const key of left.keys()) {
        if (unmatched.has(key) && (!(left instanceof Map) || deepEqual(left.get(key),right.get(key),strict,seen))) {
          unmatched.delete(key); continue;
        }
        let matched = false;
        for (const candidate of unmatched) {
          if (deepEqual(key,candidate,strict,seen) && (!(left instanceof Map) || deepEqual(left.get(key),right.get(candidate),strict,seen))) {
            unmatched.delete(candidate); matched = true; break;
          }
        }
        if (!matched) return false;
      }
    } else if (ArrayBuffer.isView(left) || left instanceof ArrayBuffer) {
      if (left.byteLength !== right.byteLength) return false;
      if (!strict && (left instanceof Float32Array || left instanceof Float64Array)) {
        for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return false;
      } else {
        const a = new Uint8Array(left.buffer || left,left.byteOffset || 0,left.byteLength);
        const b = new Uint8Array(right.buffer || right,right.byteOffset || 0,right.byteLength);
        if (!a.every((value,index)=>value === b[index])) return false;
      }
    } else if (left instanceof Error) {
      if (left.name !== right.name || left.message !== right.message || !deepEqual(left.cause,right.cause,strict,seen)) return false;
      if (!deepEqual(left.errors,right.errors,strict,seen)) return false;
    } else if (left instanceof WeakMap || left instanceof WeakSet || left instanceof Promise) return false;
    const keys=strict ? Reflect.ownKeys(left).filter(key=>Object.prototype.propertyIsEnumerable.call(left,key)) : Object.keys(left);
    const other=strict ? Reflect.ownKeys(right).filter(key=>Object.prototype.propertyIsEnumerable.call(right,key)) : Object.keys(right);
    return keys.length === other.length && keys.every(key=>Object.hasOwn(right,key) && deepEqual(left[key],right[key],strict,seen));
  } finally { seen.delete(left); }
};
const assertFailure = (message, actual, expected, operator) => {
  if (message instanceof Error) throw message;
  throw Object.assign(new Error(message === undefined ? 'Assertion failed' : String(message)), {name:'AssertionError',code:'ERR_ASSERTION',actual,expected,operator});
};
const checkException = (thrown, actual, expected, message, operator) => {
  if (typeof expected === 'string') {
    if (thrown && (actual === expected || actual && actual.message === expected)) throw Object.assign(new TypeError('The error matcher is identical to the message'), {code:'ERR_AMBIGUOUS_ARGUMENT'});
    message = expected; expected = undefined;
  }
  if (expected != null && typeof expected !== 'function' && typeof expected !== 'object') {
    throw Object.assign(new TypeError('Expected an error constructor, matcher or validation function'), {code:'ERR_INVALID_ARG_TYPE'});
  }
  if (!thrown) assertFailure(message,undefined,expected,operator);
  if (expected == null) return;
  if (expected instanceof RegExp) {
    if (!expected.test(actual)) assertFailure(message,actual,expected,operator);
  } else if (typeof expected === 'function') {
    if (expected.prototype && actual instanceof expected) return;
    if (Error.isPrototypeOf(expected) || expected === Error || expected.call({},actual) !== true) assertFailure(message,actual,expected,operator);
  } else {
    const keys = Object.keys(expected);
    if (expected instanceof Error) keys.push('name','message');
    if (!keys.length) throw Object.assign(new TypeError('Expected a nonempty error matcher'), {code:'ERR_INVALID_ARG_VALUE'});
    if (actual === null || typeof actual !== 'object' && typeof actual !== 'function' || !keys.every(key =>
      key in actual && (expected[key] instanceof RegExp && typeof actual[key] === 'string'
        ? expected[key].test(actual[key]) : deepEqual(actual[key],expected[key],true)))) assertFailure(message,actual,expected,operator);
  }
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
  throws(fn, expected, message) {
    if (typeof fn !== 'function') throw Object.assign(new TypeError('Expected a function'), {code:'ERR_INVALID_ARG_TYPE'});
    let thrown = false, actual;
    try { fn(); } catch (error) { thrown = true; actual = error; }
    checkException(thrown,actual,expected,message,'throws');
  },
  async rejects(fn, expected, message) {
    const promise = typeof fn === 'function' ? fn() : fn;
    if (!promise || typeof promise.then !== 'function' || typeof promise.catch !== 'function') {
      throw Object.assign(new TypeError('Expected a promise'), {code:typeof fn === 'function' ? 'ERR_INVALID_RETURN_VALUE' : 'ERR_INVALID_ARG_TYPE'});
    }
    let thrown = false, actual;
    try { await promise; } catch (error) { thrown = true; actual = error; }
    checkException(thrown,actual,expected,message,'rejects');
  },
});
const regexpExec = RegExp.prototype.exec;
for (const operator of ['match','doesNotMatch']) {
  assert[operator] = (value,regexp,message) => {
    if (!(regexp instanceof RegExp)) throw Object.assign(new TypeError('Expected a RegExp'), {code:'ERR_INVALID_ARG_TYPE'});
    if (typeof value !== 'string' || (regexpExec.call(regexp,value) !== null) !== (operator === 'match')) {
      assertFailure(message,value,regexp,operator);
    }
  };
}
const strictAssert = Object.assign((value,message)=>assert(value,message),assert,{equal:assert.strictEqual,notEqual:assert.notStrictEqual,deepEqual:assert.deepStrictEqual});
assert.strict = strictAssert;
strictAssert.strict = strictAssert;
`;
