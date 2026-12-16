/** Native keys stay in an invocation-owned host map; algorithms and bytes are copied. */
export const cryptoSource = String.raw`
for (const name of ['createCipheriv','createDecipheriv','Sign','Verify','pbkdf2','pbkdf2Sync','scryptSync','getCiphers','createECDH']) {
  Object.defineProperty(crypto,name,{get(){
    new Function('require','module',call('cryptoSource'))(platformRequire,{exports:{}});
    return crypto[name];
  },configurable:true,enumerable:true});
}
const cryptoKeys = new WeakMap();
class CryptoKey {
  constructor() { throw new TypeError('Illegal constructor'); }
  get [Symbol.toStringTag]() { return 'CryptoKey'; }
}
globalThis.CryptoKey = CryptoKey;
const encodeCrypto = value => {
  if (cryptoKeys.has(value)) return ['key',cryptoKeys.get(value)];
  if (ArrayBuffer.isView(value)) return ['bytes',Array.from(new Uint8Array(value.buffer,value.byteOffset,value.byteLength))];
  if (value instanceof ArrayBuffer) return ['bytes',Array.from(new Uint8Array(value))];
  if (Array.isArray(value)) return ['array',value.map(encodeCrypto)];
  if (value && typeof value === 'object') return ['object',Object.entries(value).map(([key,entry])=>[key,encodeCrypto(entry)])];
  return value;
};
const decodeCrypto = value => {
  if (!Array.isArray(value)) return value;
  const [kind,data,metadata] = value;
  if (kind === 'bytes') return Uint8Array.from(data).buffer;
  if (kind === 'array') return data.map(decodeCrypto);
  if (kind === 'object') return Object.fromEntries(data.map(([key,entry])=>[key,decodeCrypto(entry)]));
  if (kind === 'key') {
    const key = Object.create(CryptoKey.prototype);
    Object.defineProperties(key,{
      type:{value:metadata.type,enumerable:true},extractable:{value:metadata.extractable,enumerable:true},
      algorithm:{value:decodeCrypto(metadata.algorithm),enumerable:true},usages:{value:metadata.usages,enumerable:true},
    });
    if (key.algorithm.publicExponent) key.algorithm.publicExponent = new Uint8Array(key.algorithm.publicExponent);
    cryptoKeys.set(key,data);return key;
  }
};
const subtleCall = (name,args) => {
  const result = call('subtle',name,encodeCrypto(args));
  if (result.failure) {
    const {name,message} = result.failure;
    if (name === 'TypeError') throw new TypeError(message);
    if (name === 'RangeError') throw new RangeError(message);
    throw new DOMException(message,name);
  }
  return decodeCrypto(result.value);
};
webcrypto.subtle = {};
for (const name of ['digest','encrypt','decrypt','sign','verify','generateKey','importKey','exportKey','deriveBits','deriveKey','wrapKey','unwrapKey']) {
  webcrypto.subtle[name] = async function(...args) {
    if (this !== webcrypto.subtle) throw Object.assign(new TypeError('Expected a SubtleCrypto receiver'),{code:'ERR_INVALID_THIS'});
    return subtleCall(name,args);
  };
}
crypto.subtle = webcrypto.subtle;
class KeyObject {
  constructor(key,asymmetricKeyType) { this.key=key;this.type=key.type;this.asymmetricKeyType=asymmetricKeyType; }
  export(options = {}) {
    if (options.cipher !== undefined || options.passphrase !== undefined) throw new TypeError('Encrypted key export is not supported');
    if (options.format === 'jwk') return subtleCall('exportKey',['jwk',this.key]);
    const type = options.type ?? (this.type === 'public' ? 'spki' : 'pkcs8');
    if (type !== (this.type === 'public' ? 'spki' : 'pkcs8')) throw new TypeError('Unsupported key encoding: '+type);
    const bytes=Buffer.from(subtleCall('exportKey',[type,this.key]));
    if (options.format === 'der') return bytes;
    if (options.format !== 'pem') throw new TypeError('Expected a key format');
    const label=this.type === 'public' ? 'PUBLIC KEY' : 'PRIVATE KEY';
    const encoded=bytes.toString('base64'),lines=[];
    for(let offset=0;offset<encoded.length;offset+=64)lines.push(encoded.slice(offset,offset+64));
    return '-----BEGIN '+label+'-----\n'+lines.join('\n')+'\n-----END '+label+'-----\n';
  }
}
crypto.KeyObject=KeyObject;
crypto.generateKeyPairSync = (type,options={}) => {
  let algorithm,usages=['sign','verify'];
  if (type === 'ec') algorithm={name:'ECDSA',namedCurve:({prime256v1:'P-256',secp384r1:'P-384',secp521r1:'P-521'})[options.namedCurve] ?? options.namedCurve};
  else if (type === 'rsa' || type === 'rsa-pss') {
    const exponent=options.publicExponent ?? 65537;
    if (!Number.isSafeInteger(exponent) || exponent < 3 || exponent > 4294967295) throw new RangeError('Invalid public exponent');
    const bytes=[];for(let value=exponent;value>0;value=Math.floor(value/256))bytes.unshift(value%256);
    algorithm={name:type === 'rsa' ? 'RSASSA-PKCS1-v1_5' : 'RSA-PSS',modulusLength:options.modulusLength,publicExponent:Uint8Array.from(bytes),hash:options.hashAlgorithm ?? 'SHA-256'};
  } else if (type === 'ed25519') algorithm={name:'Ed25519'};
  else if (type === 'x25519') {algorithm={name:'X25519'};usages=['deriveBits'];}
  else throw new TypeError('Unsupported key type: '+type);
  const pair=subtleCall('generateKey',[algorithm,true,usages]);
  const privateKey=new KeyObject(pair.privateKey,type),publicKey=new KeyObject(pair.publicKey,type);
  return {privateKey:options.privateKeyEncoding ? privateKey.export(options.privateKeyEncoding) : privateKey,
    publicKey:options.publicKeyEncoding ? publicKey.export(options.publicKeyEncoding) : publicKey};
};
crypto.generateKeyPair = (type,options,callback) => {
  if (typeof callback !== 'function') throw new TypeError('Expected a key generation callback');
  setImmediate(()=>{
    let pair;try{pair=crypto.generateKeyPairSync(type,options);}catch(error){callback(error);return;}
    callback(null,pair.publicKey,pair.privateKey);
  });
};
`;

export const cryptoSigningSource = String.raw`
const cryptoBytes = value => typeof value === 'string' ? Buffer.from(value) : Buffer.from(value.buffer ?? value,value.byteOffset ?? 0,value.byteLength);
const ecdsaSignature = (bytes,decode,width) => {
  if (decode) {
    if(bytes[0]!==48)throw new Error('Invalid ECDSA signature');
    let offset=2,length=bytes[1];
    if(length===129){length=bytes[offset++];if(length<128)throw new Error('Invalid ECDSA signature');}
    else if(length>=128)throw new Error('Invalid ECDSA signature');
    if(offset+length!==bytes.length)throw new Error('Invalid ECDSA signature');
    const result=Buffer.alloc(width*2);
    for(let part=0;part<2;part++) {
      if(bytes[offset++] !== 2) throw new Error('Invalid ECDSA signature');
      const length=bytes[offset++];let integer=bytes.subarray(offset,offset+length);offset+=length;
      if(!length || integer.length!==length || integer[0]&128 || length>1 && integer[0]===0 && !(integer[1]&128))throw new Error('Invalid ECDSA signature');
      if(integer[0]===0 && integer.length>1)integer=integer.subarray(1);
      if(integer.length>width)throw new Error('Invalid ECDSA signature');
      result.set(integer,(part+1)*width-integer.length);
    }
    if(offset!==bytes.length)throw new Error('Invalid ECDSA signature');
    return result;
  }
  const integers=[];
  for(let offset=0;offset<bytes.length;offset+=bytes.length/2) {
    let integer=bytes.subarray(offset,offset+bytes.length/2);
    while(integer.length>1 && integer[0]===0)integer=integer.subarray(1);
    if(integer[0]&128)integer=Buffer.concat([Buffer.from([0]),integer]);
    integers.push(Buffer.concat([Buffer.from([2,integer.length]),integer]));
  }
  const body=Buffer.concat(integers);
  return Buffer.concat([Buffer.from(body.length<128 ? [48,body.length] : [48,129,body.length]),body]);
};
const signatureOperation = (verify,digest,data,key,signature) => {
  const options=key instanceof KeyObject ? {} : key;
  key=key instanceof KeyObject ? key : key.key;
  if(!(key instanceof KeyObject))throw new TypeError('Expected a generated KeyObject');
  let nativeKey=key.key;
  const name=nativeKey.algorithm.name;
  const hash=digest == null ? undefined : String(digest).toUpperCase().replace('RSA-','').replace('SHA','SHA-').replace('--','-');
  const algorithm={name};
  if(name==='ECDSA')algorithm.hash=hash;
  else if(name==='RSA-PSS' || name==='RSASSA-PKCS1-v1_5') {
    const format=key.type==='private'?'pkcs8':'spki';
    nativeKey=subtleCall('importKey',[format,subtleCall('exportKey',[format,nativeKey]),{name,hash},false,[verify?'verify':'sign']]);
    if(name==='RSA-PSS')algorithm.saltLength=options.saltLength ?? ({'SHA-1':20,'SHA-256':32,'SHA-384':48,'SHA-512':64})[hash];
  }
  if(verify) {
    if(name==='ECDSA' && options.dsaEncoding!=='ieee-p1363') {
      try{signature=ecdsaSignature(signature,true,({'P-256':32,'P-384':48,'P-521':66})[nativeKey.algorithm.namedCurve]);}catch{return false;}
    }
    return subtleCall('verify',[algorithm,nativeKey,signature,data]);
  }
  let result=Buffer.from(subtleCall('sign',[algorithm,nativeKey,data]));
  if(name==='ECDSA' && options.dsaEncoding!=='ieee-p1363')result=ecdsaSignature(result,false);
  return result;
};
crypto.sign = (algorithm,data,key,callback) => {
  const perform=()=>key instanceof KeyObject || key?.key instanceof KeyObject ? signatureOperation(false,algorithm,cryptoBytes(data),key) : crypto.createSign(algorithm).update(data).sign(key);
  if(callback===undefined)return perform();
  if(typeof callback!=='function')throw new TypeError('Expected a callback');
  setImmediate(()=>{let result;try{result=perform();}catch(error){callback(error);return;}callback(null,result);});
};
crypto.verify = (algorithm,data,key,signature,callback) => {
  const perform=()=>key instanceof KeyObject || key?.key instanceof KeyObject ? signatureOperation(true,algorithm,cryptoBytes(data),key,cryptoBytes(signature)) : crypto.createVerify(algorithm).update(data).verify(key,signature);
  if(callback===undefined)return perform();
  if(typeof callback!=='function')throw new TypeError('Expected a callback');
  setImmediate(()=>{let result;try{result=perform();}catch(error){callback(error);return;}callback(null,result);});
};
for(const [factory,method,Constructor] of [['createSign','sign','Sign'],['createVerify','verify','Verify']]) {
  crypto[factory]=algorithm=>{
    const chunks=[];let length=0,done=false;
    const signer=new builtins.stream.Writable({write(chunk,encoding,callback){try{signer.update(chunk,encoding);callback();}catch(error){callback(error);}}});
    signer.update=(data,encoding)=>{
      if(done)throw new Error('Not initialised');
      const bytes=typeof data==='string'?Buffer.from(data,encoding):Buffer.from(cryptoBytes(data));
      length+=bytes.length;call('cryptoBound',length);chunks.push(bytes);return signer;
    };
    signer[method]=(key,signature,encoding)=>{
      if(done)throw new Error('Not initialised');done=true;
      const data=Buffer.concat(chunks);chunks.length=0;
      if(key instanceof KeyObject || key?.key instanceof KeyObject) {
        if(method==='verify')return signatureOperation(true,algorithm,data,key,typeof signature==='string'?Buffer.from(signature,encoding):cryptoBytes(signature));
        const result=signatureOperation(false,algorithm,data,key);return signature?result.toString(signature):result;
      }
      const fallback=new crypto[Constructor](algorithm);fallback.update(data);return fallback[method](key,signature,encoding);
    };
    return signer;
  };
}
crypto.scrypt = (password,salt,length,options,callback) => {
  if(typeof options==='function'){callback=options;options=undefined;}
  if(typeof callback!=='function')throw new TypeError('Expected a callback');
  setImmediate(()=>{let result;try{result=crypto.scryptSync(password,salt,length,options);}catch(error){callback(error);return;}callback(null,result);});
};
crypto.hkdfSync = (digest,key,salt,info,length) => {
  const hash=String(digest).toUpperCase().replace('SHA','SHA-').replace('--','-');
  const secret=subtleCall('importKey',['raw',cryptoBytes(key),'HKDF',false,['deriveBits']]);
  return subtleCall('deriveBits',[{name:'HKDF',hash,salt:cryptoBytes(salt),info:cryptoBytes(info)},secret,length*8]);
};
crypto.hkdf = (digest,key,salt,info,length,callback) => {
  if(typeof callback!=='function')throw new TypeError('Expected a callback');
  setImmediate(()=>{let result;try{result=crypto.hkdfSync(digest,key,salt,info,length);}catch(error){callback(error);return;}callback(null,result);});
};
`;
