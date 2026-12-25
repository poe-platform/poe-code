import { readRawPdfDictionaryEntries } from "../content/stored-dictionary.js";
import { appendStoredRecord, readStoredItems } from "../content/stored-record.js";
import { readBytes } from "@poe-code/safe-fs/contracts";
import { createRc4State, xorRc4 } from "safe-bash-checksum-engine/rc4";
import { decodePdfStreamChunks, pdfImageCodec, type PdfStreamDecodeOptions, type PdfStreamInput } from "./filter-stream.js";
import { drainWork, drainWorkAsync } from "../work.js";
import { CipherTransformFactory, Dict, Name, Stream, PDF17, PDF20, saslPrep } from "../vendor/pdfjs-fonts.mjs";
import { bytesToString, stringToBytes } from "../bytes.js";
import {
  aesCbcDecrypt,
  aesCbcEncrypt,
  md5Bytes,
} from "./crypto-primitives.js";
import {
  cosArray,
  cosBool,
  cosDict,
  cosHexString,
  cosName,
  cosString,
  cosNumber,
  cosRef,
  dictGet,
  dictDelete,
  dictSet,
  type PdfCosDict,
  type PdfCosNode,
  type PdfCosStream,
  type PdfEncryptionState,
  type PdfIndirectObject,
  type PdfPermissions,
} from "../ast.js";
import { PdfError } from "../errors.js";
import type { ParsedCosDocument } from "./parser.js";
import type { PdfMemoryArena } from "../memory-budget.js";
import { decodeStreamObject } from "./filters.js";
import { assertDecodedByteBudget } from "./limits.js";
import { serializeCosDocumentSteps, type SerializeCosOptions } from "./writer.js";

const PADDING_32 = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41,
  0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80,
  0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

export function rc4Transform(key: Uint8Array, data: Uint8Array, state?: { s?: Uint8Array; x?: number; y?: number }): Uint8Array {
  const cipher = {s: state?.s ?? createRc4State(key).s, x: state?.x ?? 0, y: state?.y ?? 0};
  const out = new Uint8Array(data);
  try {
    xorRc4(out, cipher);
    if (state) { state.s = cipher.s; state.x = cipher.x; state.y = cipher.y; }
    return out;
  } finally { if (!state) cipher.s.fill(0); }
}

function padPassword32(password: string | Uint8Array): Uint8Array {
  const bytes = typeof password === "string" ? stringToBytes(password) : password;
  const out = new Uint8Array(32);
  const copyLen = Math.min(32, bytes.length);
  out.set(bytes.subarray(0, copyLen), 0);
  if (copyLen < 32) {
    out.set(PADDING_32.subarray(0, 32 - copyLen), copyLen);
  }
  return out;
}

export function decodePermissionsMask(p: number): PdfPermissions {
  return {
    print: (p & (1 << 2)) !== 0,
    modify: (p & (1 << 3)) !== 0,
    copy: (p & (1 << 4)) !== 0,
    addNotes: (p & (1 << 5)) !== 0,
    fillForms: (p & (1 << 8)) !== 0,
    extractAccessibility: (p & (1 << 9)) !== 0,
    assemble: (p & (1 << 10)) !== 0,
    printHighRes: (p & (1 << 11)) !== 0,
  };
}

export function encodePermissionsMask(perms: Partial<PdfPermissions>): number {
  // Set reserved high bits per PDF specification (-4 base mask)
  let p = ~0x0fff | 0;
  p |= 0b11000000; // bits 7 and 8 reserved = 1
  if (perms.print ?? true) p |= 1 << 2;
  if (perms.modify ?? false) p |= 1 << 3;
  if (perms.copy ?? false) p |= 1 << 4;
  if (perms.addNotes ?? true) p |= 1 << 5;
  if (perms.fillForms ?? true) p |= 1 << 8;
  if (perms.extractAccessibility ?? true) p |= 1 << 9;
  if (perms.assemble ?? false) p |= 1 << 10;
  if (perms.printHighRes ?? true) p |= 1 << 11;
  return p;
}

/** PDF.js ISO 32000-2 Algorithm 2.B, with the public byte-oriented API retained. */
export function computeR5R6Hash(
  passwordBytes: Uint8Array,
  salt: Uint8Array,
  userKey: Uint8Array,
  revision: 5 | 6
): Uint8Array {
  const password = passwordBytes.subarray(0, 127);
  const input = new Uint8Array(password.length + salt.length + userKey.length);
  input.set(password);
  input.set(salt, password.length);
  input.set(userKey, password.length + salt.length);
  return (revision === 6 ? new PDF20() : new PDF17())._hash(password, input, userKey);
}

const securityHandlers = new WeakMap<PdfEncryptionState, {
  factory: CipherTransformFactory;
  plaintextObjects: Set<number>;
  documentId: Uint8Array;
}>();

/** Authentication failed; only the public encryption dictionary is available. */
export class PdfPasswordError extends PdfError {
  readonly revision: number;
  readonly version: number;
  readonly permissions: PdfPermissions;

  constructor(readonly dict: Dict) {
    super("E_CAPABILITY", "Invalid PDF password");
    this.revision = dict.get("R") as number;
    this.version = dict.get("V") as number;
    this.permissions = decodePermissionsMask(dict.get("P") as number);
  }
}

export function derivePdfEncryptionKey(
  encryptDict: PdfCosDict,
  documentId0: Uint8Array,
  password: string | Uint8Array = "",
  options: {
    encryptionKey?: Uint8Array | undefined;
    resolve?: (node: PdfCosNode) => PdfCosNode | undefined;
    maxRecursionDepth?: number | undefined;
  } = {}
): PdfEncryptionState {
  const plaintextObjects = new Set<number>();
  const converted = new Map<PdfCosNode, unknown>();
  const convert = (node: PdfCosNode, depth = 0): unknown => {
    if (converted.has(node)) return converted.get(node);
    if (depth > (options.maxRecursionDepth ?? Infinity)) throw new PdfError("E_LIMIT", "PDF encryption dictionary recursion limit exceeded");
    switch (node.kind) {
      case "ref": {
        plaintextObjects.add(node.objectNumber);
        const resolved = options.resolve?.(node);
        if (!resolved || resolved === node) throw new PdfError("E_PARSE", "Unresolved encryption dictionary reference");
        // Record references before descending so cyclic dictionaries remain bounded.
        converted.set(node, null);
        const value = convert(resolved, depth + 1);
        converted.set(node, value);
        return value;
      }
      case "dict": {
        const dict = new Dict();
        converted.set(node, dict);
        for (const entry of node.entries) dict.set(entry.key.decoded, convert(entry.value, depth + 1));
        return dict;
      }
      case "array": {
        const items: unknown[] = [];
        converted.set(node, items);
        for (const item of node.items) items.push(convert(item, depth + 1));
        return items;
      }
      case "name": return Name.get(node.decoded);
      case "string": return bytesToString(node.bytes);
      case "number": case "boolean": return node.value;
      case "null": return null;
      default: throw new PdfError("E_PARSE", "Invalid encryption dictionary value");
    }
  };
  const dict = convert(encryptDict) as Dict;
  try {
    // An absent crypt-filter dictionary denotes the default Identity filters.
    if (!dict.get("CF")) dict.set("CF", new Dict());
    // V4 uses a 128-bit file key, even when /Length declares a shorter key.
    // Match qpdf rather than PDF.js's tolerance for nonstandard short V4 keys.
    if (dict.get("V") === 4) dict.set("Length", 128);
    const revision = dict.get("R");
    if (typeof password === "string" && typeof revision === "number" && revision < 5) {
      const encoded = cosString(password).bytes;
      if (encoded.length === password.length) password = encoded;
    }
    let factory: CipherTransformFactory;
    try {
      factory = new CipherTransformFactory(dict, bytesToString(documentId0), password, options.encryptionKey);
    } catch (error) {
      // pypdf applies SASLprep to R5 too. Keep raw UTF-8 compatibility first,
      // then try the standard prepared candidate when authentication fails.
      const prepared = revision === 5 && typeof password === "string" ? saslPrep(password) : password;
      if (!(error instanceof Error) || error.name !== "PasswordException" || prepared === password) throw error;
      factory = new CipherTransformFactory(dict, bytesToString(documentId0), prepared);
    }
    const permissions = dict.get("P");
    if (typeof revision !== "number") throw new PdfError("E_CAPABILITY", "Invalid PDF encryption revision");
    const fileKey = factory.encryptionKey ?? new Uint8Array(0);
    const state: PdfEncryptionState = {
      filter: "Standard", version: factory.algorithm, revision,
      keyLengthBits: fileKey.length * 8,
      encryptMetadata: factory.algorithm < 4 || factory.encryptMetadata,
      permissions: decodePermissionsMask(typeof permissions === "number" ? permissions : -4), fileKey,
    };
    securityHandlers.set(state, { factory, plaintextObjects, documentId: documentId0 });
    return state;
  } catch (error) {
    if (error instanceof PdfError) throw error;
    if (error instanceof Error && error.name === "PasswordException") throw new PdfPasswordError(dict);
    throw new PdfError("E_CAPABILITY", `PDF security handler: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Public encryption metadata, with password details only after authentication. */
export function getPdfEncryptionInfo(state: PdfEncryptionState | PdfPasswordError) {
  const handler = state instanceof PdfPasswordError ? undefined : securityHandlers.get(state);
  if (!handler && !(state instanceof PdfPasswordError)) throw new PdfError("E_CAPABILITY", "Encryption inspection requires authenticated PDF security state");
  const factory = handler?.factory;
  const dict = state instanceof PdfPasswordError ? state.dict : factory!.dict;
  let userBytes = factory?.userPasswordBytes ?? new Uint8Array();
  if (state.revision < 5) {
    for (let length = 0; length < userBytes.length; length++) {
      if (userBytes.subarray(length).every((byte, index) => byte === PADDING_32[index])) {
        userBytes = userBytes.subarray(0, length);
        break;
      }
    }
  }
  const method = (filter: unknown) => {
    if (state.version < 4) return "RC4";
    if (!(filter instanceof Name) || filter.name === "Identity") return "none";
    const cf = dict.get("CF");
    const entry = cf instanceof Dict ? cf.get(filter.name) : undefined;
    const cipher = entry instanceof Dict ? entry.get("CFM") : undefined;
    const name = cipher instanceof Name ? cipher.name : undefined;
    return name === "V2" ? "RC4" : name === "AESV2" ? "AESv2" : name === "AESV3" ? "AESv3" : "none";
  };
  return {
    permissionsMask: dict.get("P") as number,
    ownerPasswordMatched: factory?.matchesOwnerPassword() ?? false,
    userPasswordMatched: factory?.passwordType === "user",
    userPassword: state.revision >= 5 ? new TextDecoder().decode(userBytes) : bytesToString(userBytes),
    streamMethod: method(dict.get("StmF")), stringMethod: method(dict.get("StrF")), fileMethod: method(dict.get("EFF") ?? dict.get("StmF")),
  };
}

export function decryptPdfBuffer(
  state: PdfEncryptionState,
  objectNumber: number,
  generationNumber: number,
  data: Uint8Array
): Uint8Array {
  if (data.length === 0) return data;
  const handler = securityHandlers.get(state);
  if (handler) return stringToBytes(handler.factory.createCipherTransform(objectNumber, generationNumber).decryptString(bytesToString(data)));

  if (state.revision === 5 || state.revision === 6) {
    if (data.length < 16 || data.length % 16 !== 0) {
      return data;
    }
    const iv = data.subarray(0, 16);
    const ciphertext = data.subarray(16);
    if (ciphertext.length === 0) return new Uint8Array(0);
    return aesCbcDecrypt(state.fileKey, iv, ciphertext, true);
  }

  // Object key for R2–R4
  const useAes128 = state.version === 4;
  const suffix = new Uint8Array(useAes128 ? 9 : 5);
  suffix[0] = objectNumber & 0xff;
  suffix[1] = (objectNumber >>> 8) & 0xff;
  suffix[2] = (objectNumber >>> 16) & 0xff;
  suffix[3] = generationNumber & 0xff;
  suffix[4] = (generationNumber >>> 8) & 0xff;
  if (useAes128) {
    // "sAlT"
    suffix[5] = 0x73;
    suffix[6] = 0x41;
    suffix[7] = 0x6c;
    suffix[8] = 0x54;
  }
  const objKey = md5Bytes([state.fileKey, suffix]).subarray(0, Math.min(16, state.fileKey.length + 5));
  if (useAes128) {
    if (data.length < 16 || data.length % 16 !== 0) return data;
    const iv = data.subarray(0, 16);
    const ciphertext = data.subarray(16);
    if (ciphertext.length === 0) return new Uint8Array(0);
    return aesCbcDecrypt(objKey.subarray(0, 16), iv, ciphertext, true);
  }
  return rc4Transform(objKey, data);
}

/** Decrypt strings in one retained object's direct COS value. Stream bytes
 * remain external; signature contents and security references stay plaintext. */
export async function decryptPdfObjectStrings(
  state: PdfEncryptionState, objectNumber: number, generationNumber: number, value: PdfCosNode,
  options: { streamType?: string; signal?: AbortSignal } = {},
): Promise<PdfCosNode> {
  options.signal?.throwIfAborted();
  if (securityHandlers.get(state)?.plaintextObjects.has(objectNumber) || options.streamType === "XRef" ||
      (options.streamType === "Metadata" && !state.encryptMetadata)) return value;
  if (value.kind === "stream") throw new PdfError("E_CAPABILITY", "Retained string decryption requires a stream dictionary, not buffered stream bytes");
  let turns = 0;
  async function transform(node: PdfCosNode): Promise<PdfCosNode> {
    options.signal?.throwIfAborted();
    if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    if (node.kind === "string" && node.storedBytes) {
      const handler = securityHandlers.get(state);
      if (!handler) throw new PdfError("E_CAPABILITY", "Stored string decryption requires authenticated PDF security state");
      const transform = handler.factory.createCipherTransform(objectNumber, generationNumber);
      const Cipher = transform.resolveCipher(transform.stringFilterName), cipher = new Cipher();
      const { storage, position, byteLength } = node.storedBytes;
      const output = storage.allocate(byteLength);
      if (!Number.isSafeInteger(output) || output < 0 || !Number.isSafeInteger(output + byteLength)) throw new RangeError("Invalid stored PDF string allocation");
      let written = 0;
      for (let at = 0; at < byteLength; at += 512) {
        options.signal?.throwIfAborted();
        const length = Math.min(512, byteLength - at);
        const bytes = await storage.read(position + at, length, options.signal ? { signal: options.signal } : undefined);
        options.signal?.throwIfAborted();
        if (bytes.length !== length) throw new PdfError("E_PARSE", "Incomplete stored encrypted PDF string");
        // Own the input before either the cipher or the next storage operation
        // can reuse it. Match DecryptStream's aligned block scheduling.
        const plain = cipher.decryptBlock(bytes.slice(), at + length === byteLength);
        if (plain.length > byteLength - written) throw new PdfError("E_PARSE", "Invalid stored decrypted PDF string length");
        await storage.write(output + written, plain.slice(), options.signal ? { signal: options.signal } : undefined);
        written += plain.length;
        if ((at / 512 + 1) % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      options.signal?.throwIfAborted();
      return { ...node, bytes: new Uint8Array(), storedBytes: { storage, position: output, byteLength: written } };
    }
    if (node.kind === "array") {
      if (node.storedItems) {
        let position = -1, tail = -1;
        for await (const item of readStoredItems<PdfCosNode>(node.storedItems, options.signal)) {
          tail = await appendStoredRecord(node.storedItems.storage, await transform(item), tail, options.signal);
          if (position === -1) position = tail;
        }
        return {...node, storedItems: {...node.storedItems, position}};
      }
      const items: PdfCosNode[] = [];
      for (const item of node.items) items.push(await transform(item));
      return {...node, items};
    }
    if (node.kind === "dict") {
      const entries: PdfCosDict["entries"] = [];
      let signatureDict = node;
      if (node.storedEntries) {
        signatureDict = {kind: "dict", entries: []};
        for await (const entry of readRawPdfDictionaryEntries(node, options.signal)) {
          if (["Type", "FT", "ByteRange", "Filter"].includes(entry.key.decoded)) dictSet(signatureDict, entry.key.decoded, entry.value);
        }
      }
      const signature = isSignatureDictionary(signatureDict);
      let position = -1, tail = -1;
      for await (const entry of readRawPdfDictionaryEntries(node, options.signal)) {
        const transformed = {key:entry.key, value:signature && entry.key.decoded === "Contents" ? entry.value : await transform(entry.value)};
        if (node.storedEntries) {
          tail = await appendStoredRecord(node.storedEntries.storage, transformed, tail, options.signal);
          if (position === -1) position = tail;
        } else entries.push(transformed);
      }
      return {...node, entries, ...(node.storedEntries ? {storedEntries: {...node.storedEntries, position}} : {})};
    }
    return drainWorkAsync(transformNodeStringsAndStreamsSteps(node, bytes => decryptPdfBuffer(state, objectNumber, generationNumber, bytes)), options.signal);
  }
  return transform(value);
}

/** Describe the encoded payload left after retained decryption, matching the
 * buffered stream dictionary without materializing that payload. */
export async function decryptedPdfStreamDictionary(
  state: PdfEncryptionState, objectNumber: number, dict: PdfCosDict, length: number,
  resolve: (node: PdfCosNode | undefined) => Promise<PdfCosNode | undefined>,
): Promise<PdfCosDict> {
  const type = await resolve(dictGet(dict, "Type"));
  if (securityHandlers.get(state)?.plaintextObjects.has(objectNumber) ||
      (type?.kind === "name" && (type.decoded === "XRef" || (type.decoded === "Metadata" && !state.encryptMetadata)))) return dict;
  const output: PdfCosDict = { ...dict, entries: dict.entries.map(entry => entry.key.decoded === "Length" ? { ...entry, value: cosNumber(length) } : entry) };
  const filter = await resolve(dictGet(dict, "Filter") ?? dictGet(dict, "F")), filters = [];
  for (const node of filter?.kind === "array" ? filter.items : filter ? [filter] : []) filters.push(await resolve(node));
  let lastCrypt = -1;
  for (let i = 0; i < filters.length; i++) { const node = filters[i]; if (node?.kind === "name" && node.decoded === "Crypt") lastCrypt = i; }
  if (lastCrypt < 0) return output;
  const params = await resolve(dictGet(dict, "DecodeParms") ?? dictGet(dict, "DP"));
  for (const key of ["Filter", "F", "DecodeParms", "DP"]) dictDelete(output, key);
  const remaining = filters.slice(lastCrypt + 1);
  if (remaining.length) {
    if (remaining.some(node => node?.kind !== "name")) throw new PdfError("E_PARSE", "Invalid encrypted stream filter");
    dictSet(output, "Filter", cosArray(remaining as PdfCosNode[]));
    if (params?.kind === "array") dictSet(output, "DecodeParms", cosArray(params.items.slice(lastCrypt + 1)));
    else if (params?.kind === "dict") dictSet(output, "DecodeParms", params);
  }
  return output;
}

export interface PdfStreamDecryptOptions extends PdfStreamDecodeOptions {
  /** Resolved /Type, for the embedded-file crypt filter. */
  readonly type?: string;
  /** Explicit /Crypt filter name; absence selects the default stream filter. */
  readonly cryptFilter?: string;
}

/** Decrypt with the authenticated stream cipher, independent of the string
 * cipher. Retain one aligned cipher block, input chunk and admitted output
 * batch. Output chunks are owned; final AES padding is processed exactly once. */
export async function* decryptPdfStreamChunks(
  state: PdfEncryptionState, objectNumber: number, generationNumber: number,
  input: AsyncIterable<Uint8Array>, options: PdfStreamDecryptOptions = {},
): AsyncGenerator<Uint8Array, void, void> {
  const chunkBytes = options.chunkBytes ?? 65536;
  const maximum = options.maxDecodedBytes ?? Infinity;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes <= 0) throw new RangeError("Invalid chunkBytes");
  if (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0)) throw new RangeError("Invalid maxDecodedBytes");
  options.signal?.throwIfAborted();
  const handler = securityHandlers.get(state);
  if (!handler) throw new PdfError("E_CAPABILITY", "Streaming decryption requires authenticated PDF security state");
  const source = new Stream(new Uint8Array(0));
  source.dict = new Dict();
  if (options.type) source.dict.set("Type", Name.get(options.type));
  // Use the vendored DecryptStream's stateful cipher callback directly, never
  // its growing DecodeStream buffer or getBytes(). Aligned blocks also avoid
  // splitting the initial AES IV in the vendor's synchronous input contract.
  const decrypt = handler.factory.createCipherTransform(objectNumber, generationNumber)
    .createStream(source, null, options.cryptFilter === undefined ? null : Name.get(options.cryptFilter)).decrypt;
  // Match DecryptStream block scheduling, including its damaged-final-block
  // recovery. This fixed intrinsic state is independent of output chunkBytes.
  const block = new Uint8Array(512);
  const capacity = Math.min(chunkBytes, 65536, maximum);
  let used = 0, total = 0, written = 0, work = 0;
  let batch: Uint8Array | undefined, release: (() => void) | undefined;
  function* output(final: boolean): Generator<Uint8Array, void, void> {
    options.signal?.throwIfAborted();
    const plain = decrypt(block.subarray(0, used), final);
    if (plain.length > Math.min(maximum, Number.MAX_SAFE_INTEGER) - total) throw new PdfError("E_LIMIT", "PDF decrypted byte limit exceeded");
    total += plain.length;
    for (let at = 0; at < plain.length;) {
      options.signal?.throwIfAborted();
      if (!batch) {
        release ??= options.memoryBudget?.reserve(capacity);
        batch = new Uint8Array(capacity);
      }
      const length = Math.min(capacity - written, plain.length - at);
      batch.set(plain.subarray(at, at + length), written);
      written += length; at += length;
      if (written === capacity) {
        yield batch;
        batch = undefined; written = 0;
      }
    }
    used = 0;
  }
  try {
    for await (const bytes of readBytes(input, options.signal)) {
      let at = 0;
      do {
        if (used === block.length && at < bytes.length) for (const chunk of output(false)) yield chunk;
        const length = Math.min(block.length - used, bytes.length - at);
        block.set(bytes.subarray(at, at + length), used);
        used += length; at += length;
        // Bound cipher work independently of output size and clocks, including
        // empty input turns. Preserve the last block until finality is known.
        work += Math.max(1, length);
        if (work >= 262144) {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          options.signal?.throwIfAborted(); work = 0;
        }
      } while (at < bytes.length);
    }
    if (used) for (const chunk of output(true)) yield chunk;
    options.signal?.throwIfAborted();
    if (written) yield batch!.subarray(0, written);
  } finally { release?.(); }
}

/** Decode resolved direct filter parameters, decrypting at each explicit Crypt
 * position or before the filter chain when using the default stream cipher.
 * Factories replay retained ciphertext for codecs requiring fallback. */
export async function* decodePdfEncryptedStreamChunks(
  state: PdfEncryptionState, objectNumber: number, generationNumber: number,
  dict: PdfCosDict, input: PdfStreamInput, options: PdfStreamDecodeOptions = {},
): AsyncGenerator<Uint8Array, void, void> {
  const type = dictGet(dict, "Type");
  const typeName = type?.kind === "name" ? type.decoded : undefined;
  if (typeName === "XRef" || (typeName === "Metadata" && !state.encryptMetadata)) {
    yield* decodePdfStreamChunks(dict, input, options);
    return;
  }
  const filter = dictGet(dict, "Filter") ?? dictGet(dict, "F");
  const filters = filter?.kind === "array" ? filter.items : filter ? [filter] : [];
  const parameters = dictGet(dict, "DecodeParms") ?? dictGet(dict, "DP");
  let lastCrypt = -1;
  for (let i = 0; i < filters.length; i++) {
    const node = filters[i];
    if (node?.kind === "name" && node.decoded === "Crypt") lastCrypt = i;
  }
  const decryptOptions = { ...options, ...(typeName ? { type: typeName } : {}) };
  if (lastCrypt < 0) {
    // Preserve whether input is replayable: a one-shot input must still be
    // rejected by CCITT rather than silently replayed as an exhausted iterator.
    const decoded: PdfStreamInput = typeof input === "function"
      ? () => decryptPdfStreamChunks(state, objectNumber, generationNumber, input(), decryptOptions)
      : decryptPdfStreamChunks(state, objectNumber, generationNumber, input, decryptOptions);
    yield* decodePdfStreamChunks(dict, decoded, options);
    return;
  }
  let current: PdfStreamInput = input;
  for (let index = 0; index < (options.raw ? lastCrypt + 1 : filters.length); index++) {
    const filter = filters[index]!;
    if (filter.kind !== "name") throw new PdfError("E_PARSE", "Invalid encrypted stream filter");
    if (!options.raw && options.stopBeforeImageCodec && pdfImageCodec(filter.decoded)) break;
    const parameter = parameters?.kind === "array" ? parameters.items[index] : parameters;
    const upstream = current;
    let apply: (chunks: AsyncIterable<Uint8Array>) => AsyncIterable<Uint8Array>;
    if (filter.decoded === "Crypt") {
      const name = parameter?.kind === "dict" ? dictGet(parameter, "Name") : undefined;
      const cryptFilter = name?.kind === "name" ? name.decoded : "Identity";
      apply = chunks => decryptPdfStreamChunks(state, objectNumber, generationNumber, chunks, { ...decryptOptions, cryptFilter });
      current = typeof upstream === "function" ? () => apply(upstream()) : apply(upstream);
    } else {
      const single = cosDict({ Filter: filter, DecodeParms: parameter });
      const filterOptions = { ...options, raw: false, stopBeforeImageCodec: !options.raw && (options.stopBeforeImageCodec ?? false) };
      current = typeof upstream === "function" ? () => decodePdfStreamChunks(single, upstream, filterOptions) : decodePdfStreamChunks(single, upstream, filterOptions);
    }
  }
  yield* decodePdfStreamChunks(cosDict({}), current, options);
}

/** Select the object key and cipher for a string or stream payload. */
export function pdfEncryptionCipher(state: PdfEncryptionState, objectNumber: number, generationNumber: number, streamDict?: PdfCosDict) {
  const type = streamDict && dictGet(streamDict, "Type");
  if (type?.kind === "name" && (type.decoded === "XRef" || (type.decoded === "Metadata" && !state.encryptMetadata))) return undefined;
  const info = securityHandlers.has(state) ? getPdfEncryptionInfo(state) : undefined;
  const method = info
    ? streamDict ? type?.kind === "name" && type.decoded === "EmbeddedFile" ? info.fileMethod : info.streamMethod : info.stringMethod
    : state.revision >= 5 ? "AESv3" : state.revision === 4 ? "AESv2" : "RC4";
  if (method === "none") return undefined;
  const suffix = Uint8Array.of(objectNumber & 255, (objectNumber >>> 8) & 255, (objectNumber >>> 16) & 255, generationNumber & 255, (generationNumber >>> 8) & 255);
  const key = method === "AESv3" ? state.fileKey : md5Bytes([
    state.fileKey, suffix, ...(method === "AESv2" ? [Uint8Array.of(0x73, 0x41, 0x6c, 0x54)] : [])
  ]).subarray(0, Math.min(16, state.fileKey.length + 5));
  return { key, aes: method !== "RC4" };
}

export function encryptPdfBuffer(
  state: PdfEncryptionState,
  objectNumber: number,
  generationNumber: number,
  plaintext: Uint8Array,
  streamDict?: PdfCosDict
): Uint8Array {
  const cipher = pdfEncryptionCipher(state, objectNumber, generationNumber, streamDict);
  if (!cipher) return plaintext;
  if (!cipher.aes) return rc4Transform(cipher.key, plaintext);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const enc = aesCbcEncrypt(cipher.key, iv, plaintext, true);
  const out = new Uint8Array(16 + enc.length);
  out.set(iv, 0);
  out.set(enc, 16);
  return out;
}

function isSignatureDictionary(node: PdfCosDict): boolean {
  const type = dictGet(node, "Type"), fieldType = dictGet(node, "FT"), byteRange = dictGet(node, "ByteRange");
  return (type?.kind === "name" && type.decoded === "Sig") || (fieldType?.kind === "name" && fieldType.decoded === "Sig") || (byteRange?.kind === "array" && dictGet(node, "Filter")?.kind === "name");
}

export function* transformNodeStringsAndStreamsSteps(
  node: PdfCosNode,
  transform: (bytes: Uint8Array) => Uint8Array,
  transformStream?: (stream: PdfCosStream) => PdfCosStream,
  memory?: PdfMemoryArena
): Generator<void, PdfCosNode, void> {
  yield;
  memory?.retain(256 + (node.kind === "string" ? node.bytes.length * 8 + 1024 : node.kind === "stream" ? node.rawBytes.length * 8 + 1024 : 0));
  switch (node.kind) {
    case "string": return { kind: "string", format: "hex", bytes: transform(node.bytes) };
    case "array": {
      const items: PdfCosNode[] = [];
      for (const item of node.items) items.push(yield* transformNodeStringsAndStreamsSteps(item, transform, transformStream, memory));
      return { kind: "array", items };
    }
    case "dict": {
      const signature = isSignatureDictionary(node);
      const entries: PdfCosDict["entries"] = [];
      for (const e of node.entries) entries.push({ key: e.key, value: signature && e.key.decoded === "Contents" ? e.value : yield* transformNodeStringsAndStreamsSteps(e.value, transform, transformStream, memory) });
      return { kind: "dict", entries };
    }
    case "stream": {
      const type = dictGet(node.dict, "Type");
      if (type?.kind === "name" && type.decoded === "XRef") return node;
      const stream = transformStream ? transformStream(node) : { ...node, rawBytes: transform(node.rawBytes) };
      const entries: PdfCosDict["entries"] = [];
      for (const e of stream.dict.entries) entries.push({ key: e.key, value: e.key.decoded === "Length" ? cosNumber(stream.rawBytes.length) : yield* transformNodeStringsAndStreamsSteps(e.value, transform, transformStream, memory) });
      return { kind: "stream", dict: { kind: "dict", entries }, rawBytes: stream.rawBytes };
    }
    default: return node;
  }
}

export interface EncryptPdfOptions {
  /** Reuse authenticated input passwords, permissions, crypt filters and file key. */
  readonly encryption?: PdfEncryptionState | undefined;
  readonly userPassword?: string | Uint8Array | undefined;
  readonly ownerPassword?: string | Uint8Array | undefined;
  readonly revision?: 2 | 3 | 4 | 6 | undefined;
  readonly encryptMetadata?: boolean | undefined;
  readonly permissions?: Partial<PdfPermissions> | undefined;
}

// Algorithms 2–5 and 3.8–3.10 follow pypdf 6.19.0 _encryption.py.
// See THIRD_PARTY_NOTICES.md for provenance and modifications.
function createLegacyEncryption(userPassword: string | Uint8Array, ownerPassword: string | Uint8Array, pMask: number, id: Uint8Array, revision: 2 | 3 | 4) {
  const length = revision === 2 ? 5 : 16;
  const rounds = revision === 2 ? 1 : 20;
  let ownerKey = md5Bytes([padPassword32(ownerPassword)]);
  if (revision >= 3) for (let i = 0; i < 50; i++) ownerKey = md5Bytes([ownerKey]);
  ownerKey = ownerKey.subarray(0, length);
  let owner = padPassword32(userPassword);
  for (let i = 0; i < rounds; i++) owner = rc4Transform(ownerKey.map(byte => byte ^ i), owner);

  const pBytes = new Uint8Array(4);
  new DataView(pBytes.buffer).setInt32(0, pMask, true);
  let fileKey = md5Bytes([padPassword32(userPassword), owner, pBytes, id]);
  if (revision >= 3) for (let i = 0; i < 50; i++) fileKey = md5Bytes([fileKey]);
  fileKey = fileKey.subarray(0, length);
  let user = revision === 2 ? PADDING_32 : md5Bytes([PADDING_32, id]);
  for (let i = 0; i < rounds; i++) user = rc4Transform(fileKey.map(byte => byte ^ i), user);
  const uFull = new Uint8Array(32);
  uFull.set(user);
  if (revision >= 3) uFull.set(PADDING_32.subarray(0, 16), 16);
  return { fileKey, dict: cosDict({
    Filter: cosName("Standard"), V: cosNumber(revision === 4 ? 4 : revision - 1), R: cosNumber(revision),
    Length: cosNumber(length * 8), P: cosNumber(pMask),
    U: cosHexString(uFull), O: cosHexString(owner),
    ...(revision === 4 ? {
      CF: cosDict({ StdCF: cosDict({ CFM: cosName("AESV2"), AuthEvent: cosName("DocOpen"), Length: cosNumber(16) }) }),
      StmF: cosName("StdCF"), StrF: cosName("StdCF"),
    } : {}),
  }) };
}

function createR6Encryption(userPassword: string | Uint8Array, ownerPassword: string | Uint8Array, pMask: number, encryptMetadata: boolean) {
  const fileKey = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const userSalt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const ownerSalt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const userBytes = (typeof userPassword === "string" ? new TextEncoder().encode(saslPrep(userPassword)) : userPassword).subarray(0, 127);
  const ownerBytes = (typeof ownerPassword === "string" ? new TextEncoder().encode(saslPrep(ownerPassword)) : ownerPassword).subarray(0, 127);
  const uFull = new Uint8Array(48);
  uFull.set(computeR5R6Hash(userBytes, userSalt.subarray(0, 8), new Uint8Array(0), 6));
  uFull.set(userSalt, 32);
  const userKey = computeR5R6Hash(userBytes, userSalt.subarray(8), new Uint8Array(0), 6);
  const ue = aesCbcEncrypt(userKey, new Uint8Array(16), fileKey, false);
  const oFull = new Uint8Array(48);
  oFull.set(computeR5R6Hash(ownerBytes, ownerSalt.subarray(0, 8), uFull, 6));
  oFull.set(ownerSalt, 32);
  const ownerKey = computeR5R6Hash(ownerBytes, ownerSalt.subarray(8), uFull, 6);
  const oe = aesCbcEncrypt(ownerKey, new Uint8Array(16), fileKey, false);

  const permissions = new Uint8Array(16);
  new DataView(permissions.buffer).setInt32(0, pMask, true);
  permissions.fill(255, 4, 8);
  permissions.set([encryptMetadata ? 84 : 70, 97, 100, 98], 8); // EncryptMetadata, followed by "adb".
  permissions.set(globalThis.crypto.getRandomValues(new Uint8Array(4)), 12);
  // A single CBC block with a zero IV is the required AES-ECB block.
  const perms = aesCbcEncrypt(fileKey, new Uint8Array(16), permissions, false);
  return { fileKey, dict: cosDict({
    Filter: cosName("Standard"), V: cosNumber(5), R: cosNumber(6),
    Length: cosNumber(256), P: cosNumber(pMask), EncryptMetadata: cosBool(encryptMetadata),
    U: cosHexString(uFull), O: cosHexString(oFull), UE: cosHexString(ue), OE: cosHexString(oe),
    Perms: cosHexString(perms),
    CF: cosDict({ StdCF: cosDict({ CFM: cosName("AESV3"), AuthEvent: cosName("DocOpen"), Length: cosNumber(32) }) }),
    StmF: cosName("StdCF"), StrF: cosName("StdCF"),
  }) };
}

export function createPdfEncryption(options: EncryptPdfOptions = {}) {
  if (options.encryption) {
    const state = options.encryption, handler = securityHandlers.get(state);
    if (!handler) throw new PdfError("E_CAPABILITY", "Preserving encryption requires authenticated PDF security state");
    const active = new Set<unknown>();
    function convert(value: unknown): PdfCosNode {
      if (active.has(value)) throw new PdfError("E_CAPABILITY", "Cyclic PDF encryption dictionary");
      active.add(value);
      try {
        if (value instanceof Dict) return cosDict(Object.fromEntries(value.getKeys().map(key => [key, convert(value.get(key))])));
        if (value instanceof Name) return cosName(value.name);
        if (Array.isArray(value)) return cosArray(value.map(convert));
        if (typeof value === "string") return cosHexString(stringToBytes(value));
        if (typeof value === "number") return cosNumber(value);
        if (typeof value === "boolean") return cosBool(value);
        if (value === null || value === undefined) return { kind: "null" };
        throw new PdfError("E_CAPABILITY", "Invalid PDF encryption dictionary value");
      } finally { active.delete(value); }
    }
    return { state, encryptDict: convert(handler.factory.dict) as PdfCosDict, idBytes: handler.documentId, revision: state.revision };
  }
  const userPassword = options.userPassword ?? "";
  const ownerPassword = options.ownerPassword ?? userPassword;
  const revision = options.revision ?? 6;
  if (revision !== 2 && revision !== 3 && revision !== 4 && revision !== 6) throw new PdfError("E_CAPABILITY", `Unsupported encryption revision: ${revision}`);
  const encryptMetadata = revision === 6 ? options.encryptMetadata ?? true : true;
  const pMask = encodePermissionsMask(options.permissions ?? {}) | (revision === 2 ? 0xf00 : 0);
  const idBytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const { fileKey, dict: encryptDict } = revision === 6
    ? createR6Encryption(userPassword, ownerPassword, pMask, encryptMetadata)
    : createLegacyEncryption(userPassword, ownerPassword, pMask, idBytes, revision);
  const state: PdfEncryptionState = {
    filter: "Standard", version: revision === 6 ? 5 : revision === 4 ? 4 : revision - 1, revision,
    keyLengthBits: fileKey.length * 8, encryptMetadata,
    permissions: decodePermissionsMask(pMask), fileKey,
  };
  return { state, encryptDict, idBytes, revision };
}

export function* prepareEncryptedCosDocumentSteps(doc: ParsedCosDocument, options: EncryptPdfOptions = {}): Generator<void, SerializeCosOptions, void> {
  yield;

  doc.memory?.retain(1024 * 1024 + doc.objects.size * 256); // Password hashing, cipher scratch and output object table.
  const { state, encryptDict, idBytes, revision } = createPdfEncryption(options);
  let maxObjNum = 0;
  for (const obj of doc.objects.values()) maxObjNum = Math.max(maxObjNum, obj.objectNumber);
  const encryptObjNum = maxObjNum + 1;
  const encryptedObjects: PdfIndirectObject[] = [];
  for (const obj of doc.objects.values()) {
    yield;

    const transformed = (yield* transformNodeStringsAndStreamsSteps(obj.value, plain =>
      encryptPdfBuffer(state, obj.objectNumber, obj.generationNumber, plain),
      stream => {
        const type = dictGet(stream.dict, "Type");
        if (!state.encryptMetadata && type?.kind === "name" && type.decoded === "Metadata") {
          const dict = { ...stream.dict, entries: [...stream.dict.entries] };
          const rawBytes = doc.decodeStream(stream);
          for (const key of ["Filter", "F", "DecodeParms", "DP"]) dictDelete(dict, key);
          return { ...stream, dict, rawBytes };
        }
        return { ...stream, rawBytes: encryptPdfBuffer(state, obj.objectNumber, obj.generationNumber, stream.rawBytes, stream.dict) };
      }, doc.memory
    ));
    encryptedObjects.push({ objectNumber: obj.objectNumber, generationNumber: obj.generationNumber, value: transformed });
  }
  encryptedObjects.push({ objectNumber: encryptObjNum, generationNumber: 0, value: encryptDict });
  const catalog = doc.resolveDict(doc.rootRef);
  const extensions = doc.resolveDict(catalog && dictGet(catalog, "Extensions"));
  const adobe = doc.resolveDict(extensions && dictGet(extensions, "ADBE"));
  const level = adobe && dictGet(adobe, "ExtensionLevel");
  // R6 is also supported by PDF 1.7 Adobe extension level 8.
  const minimumVersion = revision === 6 ? (level?.kind === "number" && level.value >= 8 ? 1.7 : 2) : revision === 4 ? 1.6 : revision === 2 ? 1.1 : 1.4;
  return {
    memory: doc.memory, trailer: doc.trailer, objects: encryptedObjects, rootRef: doc.rootRef, infoRef: doc.infoRef,
    encryptRef: cosRef(encryptObjNum), encryption: state,
    idArray: cosArray([cosHexString(idBytes), cosHexString(idBytes)]),
    version: options.encryption ? doc.version : Number(doc.version) < minimumVersion ? minimumVersion.toFixed(1) : doc.version,
  };
}
export function* encryptCosDocumentSteps(doc: ParsedCosDocument, options: EncryptPdfOptions = {}): Generator<void, Uint8Array, void> {
  const prepared = yield* prepareEncryptedCosDocumentSteps(doc, options);
  return yield* serializeCosDocumentSteps(prepared);
}

export function encryptCosDocument(doc: ParsedCosDocument, options: EncryptPdfOptions = {}): Uint8Array { return drainWork(encryptCosDocumentSteps(doc, options)); }


// PDF.js Parser.makeStream/filter: explicit Crypt suppresses StmF and is
// evaluated at its declared position. Preserve all remaining encoded filters.
function decryptStream(
  doc: ParsedCosDocument,
  stream: PdfCosStream,
  transform: ReturnType<CipherTransformFactory["createCipherTransform"]>
): PdfCosStream {
  const type = doc.resolve(dictGet(stream.dict, "Type"));
  const decrypt = (bytes: Uint8Array, cryptName?: Name) => {
    doc.memory?.retain(bytes.length * 8 + 1024);
    const input = new Stream(bytes);
    input.dict = new Dict();
    if (type?.kind === "name") input.dict.set("Type", Name.get(type.decoded));
    return transform.createStream(input, bytes.length, cryptName).getBytes();
  };
  const filter = doc.resolve(dictGet(stream.dict, "Filter") ?? dictGet(stream.dict, "F"));
  const filters = filter?.kind === "array" ? filter.items.map(node => doc.resolve(node)) : [filter];
  let lastCrypt = -1;
  for (let i = 0; i < filters.length; i++) {
    const node = filters[i];
    if (node?.kind === "name" && node.decoded === "Crypt") lastCrypt = i;
  }
  if (lastCrypt < 0) return { ...stream, rawBytes: decrypt(stream.rawBytes) };

  const params = doc.resolve(dictGet(stream.dict, "DecodeParms") ?? dictGet(stream.dict, "DP"));
  let bytes = stream.rawBytes;
  for (let i = 0; i <= lastCrypt; i++) {
    const filter = filters[i];
    if (filter?.kind !== "name") throw new PdfError("E_PARSE", "Invalid encrypted stream filter");
    const parameter = doc.resolve(params?.kind === "array" ? params.items[i] : params);
    if (filter.decoded === "Crypt") {
      const name = parameter?.kind === "dict" ? doc.resolve(dictGet(parameter, "Name")) : undefined;
      bytes = decrypt(bytes, Name.get(name?.kind === "name" ? name.decoded : "Identity"));
    } else {
      bytes = decodeStreamObject({ kind: "stream", rawBytes: bytes, dict: cosDict({ Filter: filter, DecodeParms: parameter }) }, doc.maxDecompressedBytes, node => doc.resolve(node), false, doc.memory);
    }
    assertDecodedByteBudget(bytes.length, doc.maxDecompressedBytes);
  }
  const dict: PdfCosDict = { kind: "dict", entries: [...stream.dict.entries] };
  for (const key of ["Filter", "F", "DecodeParms", "DP"]) dictDelete(dict, key);
  const remaining = filters.slice(lastCrypt + 1);
  if (remaining.length) {
    if (remaining.some(node => node?.kind !== "name")) throw new PdfError("E_PARSE", "Invalid encrypted stream filter");
    dictSet(dict, "Filter", cosArray(remaining as PdfCosNode[]));
    if (params?.kind === "array") dictSet(dict, "DecodeParms", cosArray(params.items.slice(lastCrypt + 1)));
    else if (params?.kind === "dict") dictSet(dict, "DecodeParms", params);
  }
  return { kind: "stream", dict, rawBytes: bytes };
}

export function* decryptCosDocumentSteps(doc: ParsedCosDocument, state: PdfEncryptionState): Generator<void, void, void> {
  yield;

  const encryptObjNum = doc.encryptRef?.objectNumber;
  const handler = securityHandlers.get(state);
  for (const [num, obj] of doc.objects.entries()) {
    yield;

    if (num === encryptObjNum || handler?.plaintextObjects.has(num)) continue;
    if (obj.value.kind === "stream") {
      const type = doc.resolve(dictGet(obj.value.dict, "Type"));
      if (type?.kind === "name" && (type.decoded === "XRef" || (type.decoded === "Metadata" && !state.encryptMetadata))) continue;
    }
    const transform = handler?.factory.createCipherTransform(obj.objectNumber, obj.generationNumber);
    const decrypted = (yield* transformNodeStringsAndStreamsSteps(obj.value,
      cipher => decryptPdfBuffer(state, obj.objectNumber, obj.generationNumber, cipher),
      transform ? stream => decryptStream(doc, stream, transform) : undefined, doc.memory
    ));
    doc.objects.set(num, { objectNumber: obj.objectNumber, generationNumber: obj.generationNumber, value: decrypted, span: obj.span });
  }
}
export function decryptCosDocument(doc: ParsedCosDocument, state: PdfEncryptionState): void { return drainWork(decryptCosDocumentSteps(doc, state)); }


export const authenticateStandardEncryption = derivePdfEncryptionKey;
