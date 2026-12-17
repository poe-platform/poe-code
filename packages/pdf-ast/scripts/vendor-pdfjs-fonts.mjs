import { streamType1Conversion } from "./type1-conversion-stream.mjs";
import { streamCffRepairs } from "./cff-repair-stream.mjs";
import { streamCffOutlines } from "./cff-outline-stream.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const [checkout] = process.argv.slice(2);
if (!checkout) throw new Error("Usage: node vendor-pdfjs-fonts.mjs <PDF.js checkout at the revision in THIRD_PARTY_NOTICES.md>");
const reference = resolve(checkout);
const output = fileURLToPath(new URL("../src/vendor/pdfjs-fonts.mjs", import.meta.url));
const result = await build({
  absWorkingDir: reference,
  stdin: {
    contents: [
      'export { CMap } from "./src/core/cmap.js";',
      'export { CFFParser, CFFCompiler, CFFStrings } from "./src/core/cff_parser.js";',
      'export { Type2Compiled } from "./src/core/font_renderer.js";',
      'export { Type1Font } from "./src/core/type1_font.js";',
      'export { Type1Parser, StoredType1CharString } from "./src/core/type1_parser.js";',
      'export { MacStandardGlyphOrdering, recoverGlyphName } from "./src/core/fonts_utils.js";',
      'export { CipherTransformFactory, PDF17, PDF20 } from "./src/core/crypto.js";',
      'export { Dict, Name } from "./src/core/primitives.js";',
      'export { saslPrep } from "./src/core/sasl_prep.js";',
      'export { FlateStream } from "./src/core/flate_stream.js";',
      'export { Stream, StringStream } from "./src/core/stream.js";',
      'export { getGlyphsUnicode, getDingbatsGlyphsUnicode } from "./src/core/glyphlist.js";',
      'export { SymbolSetEncoding, ZapfDingbatsEncoding, WinAnsiEncoding, getEncoding } from "./src/core/encodings.js";',
      'export { getMetrics } from "./src/core/metrics.js";',
      'export { DrawOPS } from "./src/shared/util.js";',
      'export { PageViewport } from "./src/display/page_viewport.js";',
      'export { DeviceCmykCS, CalGrayCS, CalRGBCS, LabCS } from "./src/core/colorspace.js";',
      'export { buildPostScriptJsFunction } from "./src/core/postscript/js_evaluator.js";',
      'export { MeshShading } from "./src/core/pattern.js";',
      'export { encodeToXmlString } from "./src/core/core_utils.js";',
    ].join("\n"), resolveDir: reference, sourcefile: "pdf-ast-font-entry.js",
  },
  bundle: true, platform: "neutral", format: "esm", target: "es2022",
  outfile: output, write: false,
  banner: { js: "/* eslint-disable */\n/* Mozilla PDF.js, Apache-2.0. Generated from 91041fb94d6744bc2a5bccd9aad28d617faa8195; see THIRD_PARTY_NOTICES.md. */" },
  plugins: [{
    name: "expose-cff-path-compiler",
    setup(builder) {
      builder.onLoad({ filter: /pattern\.js$/ }, args => {
        const source = readFileSync(args.path, "utf8");
        const section = (start, end) => {
          const a = source.indexOf(start), b = source.indexOf(end, a);
          if (a < 0 || b <= a) throw new Error("PDF.js mesh source markers changed");
          return source.slice(a, b);
        };
        // Keep PDF.js's stream reader, patch decoding, tessellation and packing.
        // Supply already-resolved colors/functions from the local COS evaluator
        // instead of importing PDF.js's document and ICC/Wasm resource loaders.
        let mesh = section("class MeshStreamReader", "class DummyShading");
        const constructorStart = mesh.indexOf("  constructor(\n", mesh.indexOf("class MeshShading"));
        const decodeStart = mesh.indexOf("    let patchMesh = false;", constructorStart);
        if (constructorStart < 0 || decodeStart < constructorStart) throw new Error("PDF.js mesh constructor changed");
        mesh = mesh.slice(0, constructorStart) + [
          "  constructor(shadingType, stream, context, rowVertices) {",
          "    super();",
          "    this.shadingType = shadingType;",
          "    this.bbox = this.background = null;",
          "    this.coords = []; this.colors = []; this.figures = [];",
          "    const reader = new MeshStreamReader(stream, context);",
          "",
        ].join("\n") + mesh.slice(decodeStart);
        mesh = mesh.replace('dict.get("VerticesPerRow") | 0', "rowVertices | 0");
        // Equivalent cache operations for the package's ES2022/Node 22 target.
        mesh = mesh.replace("return (bCache ??= new Map()).getOrInsertComputed(count, () =>", "if (bCache?.has(count)) return bCache.get(count);\n  const values = (");
        const cacheEnd = mesh.indexOf("\n}\n\nfunction clearPatternCaches");
        if (cacheEnd < 0) throw new Error("PDF.js mesh cache source changed");
        mesh = mesh.slice(0, cacheEnd) + "\n  (bCache ??= new Map()).set(count, values);\n  return values;" + mesh.slice(cacheEnd);
        return { contents: [
          'import { assert, FormatError, MeshFigureType, unreachable } from "../shared/util.js";',
          'import { MathClamp } from "../shared/math_clamp.js";',
          section("const ShadingType =", "// Bound temporary buffers"),
          section("class BaseShading", "// Radial and axial shading"),
          section("function meshUpdateBounds", "// Type 1 shading"),
          mesh,
          "export { MeshShading };",
        ].join("\n"), loader: "js" };
      });
      // The standalone CMap class has no imports. Exclude its browser/network
      // factory rather than pulling PDF.js's renderer and scripting entrypoints.
      builder.onLoad({ filter: /cmap\.js$/ }, args => {
        const source = readFileSync(args.path, "utf8");
        const start = source.indexOf("const MAX_MAP_RANGE =");
        const end = source.indexOf("// A special case of CMap,");
        if (start < 0 || end <= start) throw new Error("PDF.js CMap source markers changed");
        let cmap = source.slice(start, end);
        const patches = [
          ["constructor(builtInCMap = false) {", "#onAllocation;\n  constructor(builtInCMap = false, onAllocation) {\n    this.#onAllocation = onAllocation;"],
          ["this.codespaceRanges[n - 1].push(low, high);", "this.#onAllocation?.(16);\n    this.codespaceRanges[n - 1].push(low, high);"],
          ["#consumeBudget(count, name) {", "#consumeBudget(count, name, bytesPerEntry = 64) {"],
          ["this.#mappedEntries += count;", "this.#onAllocation?.(count * bytesPerEntry);\n    this.#mappedEntries += count;"],
          ['this.#consumeBudget(high - low + 1, "mapBfRange");', 'this.#consumeBudget(high - low + 1, "mapBfRange", 64 + 4 * (dstLow.length + 2));'],
          ["mapOne(src, dst) {", 'mapOne(src, dst) {\n    this.#onAllocation?.(64 + (typeof dst === "string" ? dst.length * 2 : 0));'],
        ];
        for (const [before, after] of patches) {
          if (!cmap.includes(before)) throw new Error("PDF.js CMap allocation source marker changed: " + before);
          cmap = cmap.replace(before, after);
        }
        return { contents: cmap + "\nexport { CMap };\n", loader: "js" };
      });
      builder.onLoad({ filter: /crypto\.js$/ }, args => {
        let source = readFileSync(args.path, "utf8");
        // Node 22/ES2022 equivalents: summing sixteen bytes is exact.
        const sum = "Math.sumPrecise(e.slice(0, 16))";
        const cache = "return this.#cipherCache.getOrInsertComputed(key, () =>\n      this.resolveCipher(filterName)\n    );";
        if (!source.includes(sum) || !source.includes(cache)) throw new Error("PDF.js crypto source markers changed");
        source = source.replace(sum, "e.slice(0, 16).reduce((sum, byte) => sum + byte, 0)");
        source = source.replace(cache, "if (!this.#cipherCache.has(key)) this.#cipherCache.set(key, this.resolveCipher(filterName));\n    return this.#cipherCache.get(key);");
        return { contents: source, loader: "js" };
      });
      builder.onLoad({ filter: /type1_parser\.js$/ }, args => {
        let source = readFileSync(args.path, "utf8");
        const patches = [
          ["class Type1CharString {", "class Type1CharString {\n  constructor(onAllocation) { this.onAllocation = onAllocation; }"],
          ["  convert(encoded, subrs, seacAnalysisEnabled) {", "  convert(encoded, subrs, seacAnalysisEnabled) {\n    this.onAllocation?.(256 + encoded.length * 128);"],
          ["function decrypt(data, key, discardNumber) {", "function decrypt(data, key, discardNumber, onAllocation) {\n  onAllocation?.(64 + Math.max(0, data.length - discardNumber));"],
          ["function decryptAscii(data, key, discardNumber) {", "function decryptAscii(data, key, discardNumber, onAllocation) {\n  onAllocation?.(256 + data.length);"],
          ["constructor(stream, encrypted, seacAnalysisEnabled) {", "constructor(stream, encrypted, seacAnalysisEnabled, onAllocation) {\n    this.onAllocation = onAllocation;\n    onAllocation?.(2048);"],
          ["  readNumberArray() {", "  readNumberArray() {\n    this.onAllocation?.(64);"],
          ["array.push(parseFloat(token || 0));", "this.onAllocation?.(16);\n      array.push(parseFloat(token || 0));"],
          ["      return String.fromCharCode(ch);", "      this.onAllocation?.(64);\n      return String.fromCharCode(ch);"],
          ["token += String.fromCharCode(ch);", "this.onAllocation?.(64);\n      token += String.fromCharCode(ch);"],
          ["charstrings.push({\n              glyph,", "this.onAllocation?.(256);\n            charstrings.push({\n              glyph,"],
          ["subrs[index] = encoded;", "this.onAllocation?.(128);\n            subrs[index] = encoded;"],
          ["encoding[index] = glyph;", "this.onAllocation?.(64);\n              encoding[index] = glyph;"],
          ["decrypt(data, EEXEC_ENCRYPT_KEY, 4)", "decrypt(data, EEXEC_ENCRYPT_KEY, 4, onAllocation)"],
          ["decryptAscii(data, EEXEC_ENCRYPT_KEY, 4)", "decryptAscii(data, EEXEC_ENCRYPT_KEY, 4, onAllocation)"],
          ["return decrypt(bytes, CHAR_STRS_ENCRYPT_KEY, lenIV);", "return decrypt(bytes, CHAR_STRS_ENCRYPT_KEY, lenIV, this.onAllocation);"],
          ["new Type1CharString()", "new Type1CharString(this.onAllocation)"],
          ["const decoded = new Uint8Array(startDataLength);", "this.onAllocation?.(startDataLength);\n      const decoded = new Uint8Array(startDataLength);"],
          ["const subrOffsets = new Array(subrCount + 1);", "this.onAllocation?.(128 + (subrCount + 1) * 128);\n      const subrOffsets = new Array(subrCount + 1);"],
          ["const charstrings = [];", "this.onAllocation?.(256 + cidCount * 512);\n    const charstrings = [];"],
          ["const notDef = charstrings[0];", "const notDef = charstrings[0];\n        this.onAllocation?.(64 + (notDef?.charstring.length ?? 2) * 16);"],
        ];
        for (const [before, after] of patches) {
          if (!source.includes(before)) throw new Error("PDF.js Type1 parser allocation source marker changed: " + before);
          source = source.replaceAll(before, after);
        }
        return { contents: streamType1Conversion(source), loader: "js" };
      });
      builder.onLoad({ filter: /type1_font\.js$/ }, args => {
        let source = readFileSync(args.path, "utf8");
        const patches = [
          ["class Type1Font {", "class Type1Font {\n  #data;\n  get data() { return this.#data ??= new CFFCompiler(this.cff).compile(); }"],
          ["constructor(name, file, properties) {", "constructor(name, file, properties, onAllocation) {\n    this.onAllocation = onAllocation;\n    onAllocation?.(2048 + Math.min(file.end - file.pos, 2048) * 32);"],
          ["SEAC_ANALYSIS_ENABLED\n    );", "SEAC_ANALYSIS_ENABLED,\n      this.onAllocation\n    );"],
          ["new Type1Parser(file, false, SEAC_ANALYSIS_ENABLED)", "new Type1Parser(file, false, SEAC_ANALYSIS_ENABLED, this.onAllocation)"],
          ["this.data = this.wrap(", "this.cff = this.wrap("],
          ["  getCharset() {", "  getCharset() {\n    this.onAllocation?.(256 + this.charstrings.length * 16);"],
          ["  getGlyphMapping(properties) {", "  getGlyphMapping(properties) {\n    this.onAllocation?.(65536 + this.charstrings.length * 128);"],
          ["  getSeacs(charstrings) {", "  getSeacs(charstrings) {\n    this.onAllocation?.(256 + charstrings.length * 64);"],
          ["  getType2Charstrings(type1Charstrings) {", "  getType2Charstrings(type1Charstrings) {\n    this.onAllocation?.(256 + type1Charstrings.length * 16);"],
          ["const type2Subrs = [];", "this.onAllocation?.(256 + (count + bias) * 64);\n    const type2Subrs = [];"],
          ["  wrap(name, glyphs, charstrings, subrs, properties) {", "  wrap(name, glyphs, charstrings, subrs, properties) {\n    this.onAllocation?.(4096 + glyphs.length * 256 + subrs.length * 128);"],
          ["charStringsIndex.add([0x8b, 0x0e]);", "charStringsIndex.add(new Uint8Array([0x8b, 0x0e]));"],
          ["charStringsIndex.add(glyphs[i]);", "this.onAllocation?.(glyphs[i].length);\n      charStringsIndex.add(Uint8Array.from(glyphs[i]));"],
          ["subrIndex.add(subr);", "this.onAllocation?.(subr.length);\n      subrIndex.add(Uint8Array.from(subr));"],
          ["const compiler = new CFFCompiler(cff);\n    return compiler.compile();", "return cff;"],
        ];
        for (const [before, after] of patches) {
          if (!source.includes(before)) throw new Error("PDF.js Type1 font source marker changed: " + before);
          source = source.replaceAll(before, after);
        }
        return { contents: source, loader: "js" };
      });
      builder.onLoad({ filter: /cff_parser\.js$/ }, args => {
        const source = readFileSync(args.path, "utf8");
        const start = source.indexOf("class CFFParser {");
        const end = source.indexOf("\nclass CFF {", start);
        if (start < 0 || end <= start) throw new Error("PDF.js CFF parser source markers changed");
        let parser = source.slice(start, end);
        const patches = [
          ["constructor(file, properties, seacAnalysisEnabled) {", "constructor(file, properties, seacAnalysisEnabled, onAllocation) {\n    this.onAllocation = onAllocation;\n    onAllocation?.(2048);"],
          ["  parse() {", "  parse() {\n    this.onAllocation?.(2048);"],
          ["  parseDict(dict) {", "  parseDict(dict) {\n    this.onAllocation?.(1024 + dict.length * 128);"],
          ["const count = (bytes[pos++] << 8) | bytes[pos++];", "const count = (bytes[pos++] << 8) | bytes[pos++];\n    this.onAllocation?.(256 + count * 128);"],
          ["const name = index.get(i);", "const name = index.get(i);\n      this.onAllocation?.(64 + name.length * 32);"],
          ["const data = index.get(i);", "const data = index.get(i);\n      this.onAllocation?.(64 + data.length * 32);"],
          ["  createDict(Type, dict, strings) {", "  createDict(Type, dict, strings) {\n    this.onAllocation?.(2048 + dict.length * 128);"],
          ["const view = new DataView(data.buffer, data.byteOffset, data.bytesLength);", "this.onAllocation?.(256 + data.length * 16);\n    const view = new DataView(data.buffer, data.byteOffset, data.bytesLength);"],
          ["const count = charStrings.count;", "const count = charStrings.count;\n    this.onAllocation?.(count * 512);"],
          ["  parseCharsets(pos, length, strings, cid) {", "  parseCharsets(pos, length, strings, cid) {\n    this.onAllocation?.(256);"],
          ["for (i = 0; i < length; i++) {", "this.onAllocation?.(Math.max(0, length) * 16);\n        for (i = 0; i < length; i++) {"],
          ["while (charset.length <= length) {", "while (charset.length <= length) {\n          if (pos + (format === 1 ? 3 : 4) > bytes.length) throw new FormatError(\"Truncated CFF charset range\");"],
          ["for (i = 0; i <= count; i++) {", "this.onAllocation?.((count + 1) * 16);\n          for (i = 0; i <= count; i++) {"],
          ["  parseEncoding(pos, properties, strings, charset) {", "  parseEncoding(pos, properties, strings, charset) {\n    this.onAllocation?.(32768);"],
          ["  parseFDSelect(pos, length) {", "  parseFDSelect(pos, length) {\n    this.onAllocation?.(256);"],
          ["for (i = 0; i < length; ++i) {", "this.onAllocation?.(Math.max(0, length) * 16);\n        for (i = 0; i < length; ++i) {"],
          ["for (let j = first; j < next; ++j) {", "this.onAllocation?.(Math.max(0, next - first) * 16);\n          for (let j = first; j < next; ++j) {"],
        ];
        for (const [before, after] of patches) {
          if (!parser.includes(before)) throw new Error("PDF.js CFF allocation source marker changed: " + before);
          parser = parser.replaceAll(before, after);
        }
        return { contents: source.slice(0, start) + streamCffRepairs(parser) + source.slice(end), loader: "js" };
      });
      builder.onLoad({ filter: /font_renderer\.js$/ }, args => {
        let source = readFileSync(args.path, "utf8");
        // AST geometry must have the same precision on Node and Workers;
        // upstream's optional Float16Array path storage changes coordinates.
        source = source.replaceAll("new Float16Array(", "new Float32Array(");
        const patches = [
          ["class Commands {", "class Commands {\n  constructor(onAllocation) { this.onAllocation = onAllocation; }"],
          ["  add(cmd, args) {", "  add(cmd, args) {\n    this.onAllocation?.(64 + (args?.length ?? 0) * 16);"],
          ["  transform(transf) {", "  transform(transf) {\n    this.onAllocation?.(128);"],
          ["  save() {", "  save() {\n    this.onAllocation?.(128);"],
          ["  getPath() {", "  getPath() {\n    this.onAllocation?.(this.cmds.length * 4);"],
          ["  compileGlyph(code, glyphId) {", "  compileGlyph(code, glyphId, onAllocation) {\n    onAllocation?.(512);"],
          ["const cmds = new Commands();", "const cmds = new Commands(onAllocation);"],
          ["function compileCharString(charStringCode, cmds, font, glyphId) {", "function compileCharString(charStringCode, cmds, font, glyphId) {\n  cmds.onAllocation?.(512);"],
          ["  function parse(code) {", "  function parse(code) {\n    cmds.onAllocation?.(256 + code.length * 16);"],
        ];
        for (const [before, after] of patches) {
          if (!source.includes(before)) throw new Error("PDF.js outline allocation source marker changed: " + before);
          source = source.replace(before, after);
        }
        return { contents: streamCffOutlines(source) + "\nexport { Type2Compiled };\n", loader: "js" };
      });
    },
  }],
});

let bundled = result.outputFiles[0].text;
// Define an own property even when the inherited constructor is read-only.
const exceptionConstructor = "BaseException2.constructor = BaseException2;";
if (bundled.split(exceptionConstructor).length !== 2) throw new Error("PDF.js exception constructor source marker changed");
bundled = bundled.replace(exceptionConstructor, 'Object.defineProperty(BaseException2, "constructor", { value: BaseException2, writable: true, enumerable: true, configurable: true });');
// Keep the PDF algorithms and their byte-range interface while sharing Rust digests.
const hashesStart = bundled.indexOf("// src/core/calculate_sha_other.js\n");
const hashesEnd = bundled.indexOf("// src/core/decode_stream.js\n", hashesStart);
if (hashesStart < 0 || hashesEnd <= hashesStart) throw new Error("PDF.js digest source markers changed");
bundled = bundled.slice(0, hashesStart) + `// Shared Rust/WebAssembly digests for PDF password and object keys.
import { createHasher } from "safe-bash-checksum-engine/hash";
const pdfMd5 = createHasher("md5");
const pdfSha256 = createHasher("sha256");
const pdfSha384 = createHasher("sha384");
const pdfSha512 = createHasher("sha512");
function calculateMD5(data, offset, length) {
  const bytes = data.subarray(offset, offset + length);
  if (bytes.length === length) return pdfMd5(bytes);
  const padded = new Uint8Array(length);
  padded.set(bytes);
  try { return pdfMd5(padded); } finally { padded.fill(0); }
}
function calculateSHA256(data, offset, length) {
  return pdfSha256(data.subarray(offset, offset + length));
}
function calculateSHA384(data, offset, length) {
  return pdfSha384(data.subarray(offset, offset + length));
}
function calculateSHA512(data, offset, length) {
  return pdfSha512(data.subarray(offset, offset + length));
}

` + bundled.slice(hashesEnd);
const rc4Start = bundled.indexOf("var ARCFourCipher = class ");
const rc4End = bundled.indexOf("var NullCipher = class ", rc4Start);
if (rc4Start < 0 || rc4End <= rc4Start) throw new Error("PDF.js RC4 source markers changed");
bundled = bundled.slice(0, rc4Start) + `import { createRc4State, xorRc4 } from "safe-bash-checksum-engine/rc4";
var ARCFourCipher = class {
  constructor(key) { this.state = createRc4State(key); }
  encryptBlock(data) {
    const output = new Uint8Array(data);
    xorRc4(output, this.state);
    return output;
  }
  decryptBlock(data) {
    return this.encryptBlock(data);
  }
  encrypt(data) {
    return this.encryptBlock(data);
  }
};
` + bundled.slice(rc4End);
// PDF.js owns framing and its lenient padding recovery; Rust owns the cipher.
const aesStart = bundled.indexOf("var AESBaseCipher = class ");
const aesEnd = bundled.indexOf("var PDFBase = class ", aesStart);
if (aesStart < 0 || aesEnd <= aesStart) throw new Error("PDF.js AES source markers changed");
bundled = bundled.slice(0, aesStart) + `import { RustAes } from "safe-bash-checksum-engine/aes";
var AESBaseCipher = class {
  constructor(key, length) {
    // Preserve the original expanded-key buffer's rejection of oversized keys.
    if (key.length > (length === 16 ? 176 : 240)) throw new RangeError("offset is out of bounds");
    this.key = new Uint8Array(length);
    this.key.set(key.subarray(0, length));
    this.pending = new Uint8Array();
    this.iv = null;
  }
  decryptBlock(data, finalize, iv = null) {
    if (!this.iv) {
      if (iv) {
        this.iv = new Uint8Array(16);
        this.iv.set(iv.subarray(0, 16));
      } else {
        const count = Math.min(16 - this.pending.length, data.length);
        const prefix = new Uint8Array(this.pending.length + count);
        prefix.set(this.pending);
        prefix.set(data.subarray(0, count), this.pending.length);
        this.pending = prefix;
        if (prefix.length < 16) return new Uint8Array();
        this.iv = prefix;
        this.pending = new Uint8Array();
        data = data.subarray(count);
      }
    }
    if (this.pending.length) {
      const input = new Uint8Array(this.pending.length + data.length);
      input.set(this.pending);
      input.set(data, this.pending.length);
      data = input;
    }
    const length = data.length - data.length % 16;
    this.pending = new Uint8Array(data.subarray(length));
    if (!length) return new Uint8Array();
    const cipher = new RustAes(this.key);
    try {
      const plain = cipher.decryptCbc(data.subarray(0, length), this.iv, false);
      this.iv = new Uint8Array(data.subarray(length - 16, length));
      if (finalize) {
        const padding = plain[plain.length - 1];
        if (padding > 0 && padding <= 16 && plain.subarray(plain.length - padding).every(byte => byte === padding)) {
          plain.fill(0, plain.length - padding);
          return plain.subarray(0, plain.length - padding);
        }
      }
      return plain;
    } finally { cipher.destroy(); }
  }
  encrypt(data, iv) {
    const cipher = new RustAes(this.key);
    try { return cipher.encryptCbc(data.subarray(0, data.length - data.length % 16), iv ?? new Uint8Array(16), false); }
    finally { cipher.destroy(); }
  }
};
var AES128Cipher = class extends AESBaseCipher {
  constructor(key) { super(key, 16); }
};
var AES256Cipher = class extends AESBaseCipher {
  constructor(key) { super(key, 32); }
};
` + bundled.slice(aesEnd);
// Library calls must not send recoverable PDF.js repair messages to the host
// console. Command diagnostics are produced by our adapters, independently.
const defaultVerbosity = "var verbosity = VerbosityLevel.WARNINGS;";
if (!bundled.includes(defaultVerbosity)) throw new Error("PDF.js verbosity source marker changed");
bundled = bundled.replace(defaultVerbosity, "var verbosity = VerbosityLevel.ERRORS;");
// Preserve authentication details for encryption inspection without changing authentication.
const encryptionInspectionPatches = [
  [`  #fileId;
  static get _defaultPasswordBytes() {
`, `  #fileId;
  passwordType;
  userPasswordBytes;
  static get _defaultPasswordBytes() {
`],
  [`  }
  #createEncryptionKey20(revision, password, ownerPassword, ownerValidationSalt, ownerKeySalt, uBytes, userPassword, userValidationSalt, userKeySalt, ownerEncryption, userEncryption, perms) {
`, `  }
  matchesOwnerPassword() {
    if (this.passwordType === "owner") return true;
    if (this.passwordType !== "user") return false;
    const dict = this.dict, revision = dict.get("R");
    const owner = stringToBytes(dict.get("O"));
    const user = stringToBytes(dict.get("U"));
    const password = this.userPasswordBytes;
    if (revision >= 5) {
      const algorithm = revision === 6 ? new PDF20() : new PDF17();
      return algorithm.checkOwnerPassword(password, owner.subarray(32, 40), user.subarray(0, 48), owner.subarray(0, 32));
    }
    const keyLength = this.encryptionKey.length * 8;
    const decoded = this.#decodeUserPassword(password, owner, revision, keyLength);
    return !!this.#prepareKeyData(stringToBytes(this.#fileId), decoded, owner, user, dict.get("P"), revision, keyLength, this.encryptMetadata);
  }
  #createEncryptionKey20(revision, password, ownerPassword, ownerValidationSalt, ownerKeySalt, uBytes, userPassword, userValidationSalt, userKeySalt, ownerEncryption, userEncryption, perms) {
`],
  [`    if (pdfAlgorithm.checkUserPassword(password, userValidationSalt, userPassword)) {
      return pdfAlgorithm.getUserKey(password, userKeySalt, userEncryption);
`, `    if (pdfAlgorithm.checkUserPassword(password, userValidationSalt, userPassword)) {
      this.passwordType = "user";
      this.userPasswordBytes = Uint8Array.from(password);
      return pdfAlgorithm.getUserKey(password, userKeySalt, userEncryption);
`],
  [`    )) {
      return pdfAlgorithm.getOwnerKey(
`, `    )) {
      this.passwordType = "owner";
      return pdfAlgorithm.getOwnerKey(
`],
  [`        encryptMetadata
      );
    } else {
`, `        encryptMetadata
      );
      if (encryptionKey) {
        this.passwordType = "user";
        this.userPasswordBytes = passwordBytes ?? new Uint8Array();
      }
    } else {
`],
  [`        encryptMetadata
      );
    }
`, `        encryptMetadata
      );
      if (encryptionKey) {
        this.passwordType = "owner";
        this.userPasswordBytes = decodedPassword;
      }
    }
`],
];
for (const [before, after] of encryptionInspectionPatches) {
  if (!bundled.includes(before)) throw new Error("PDF.js encryption inspection source marker changed");
  bundled = bundled.replace(before, after);
}
// Accept explicit password bytes and file keys for qpdf-compatible callers.
const encryptionInputPatches = [
  [
    "constructor(dict, fileId, password) {",
    "constructor(dict, fileId, password, encryptionKeyOverride) {"
  ],
  [
    "    const fileIdBytes = stringToBytes(fileId);\n    let passwordBytes, rawPasswordBytes;",
    "    if (encryptionKeyOverride) {\n      if (encryptionKeyOverride.length * 8 !== keyLength) throw new FormatError(\"invalid encryption key length\");\n      this.encryptionKey = new Uint8Array(encryptionKeyOverride);\n      return;\n    }\n    const fileIdBytes = stringToBytes(fileId);\n    let passwordBytes, rawPasswordBytes;"
  ],
  [
    "    if (password) {\n      if (revision === 6) {",
    "    if (password instanceof Uint8Array) {\n      passwordBytes = password;\n    } else if (password) {\n      if (revision === 6) {"
  ]
];
for (const [before, after] of encryptionInputPatches) {
  if (!bundled.includes(before)) throw new Error("PDF.js encryption input source marker changed");
  bundled = bundled.replace(before, after);
}
writeFileSync(output, bundled.split("\n").filter(line => !line.trimStart().startsWith("// eslint-")).join("\n"));
