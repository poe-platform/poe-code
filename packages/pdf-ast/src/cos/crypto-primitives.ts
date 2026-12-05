import { md5 } from "safe-bash-checksum-engine/md5";

export function md5Bytes(chunks: readonly Uint8Array[]): Uint8Array {
  const hash = md5.create();
  try {
    for (const chunk of chunks) hash.update(chunk);
    return hash.digest();
  } finally {
    hash.destroy();
  }
}

// --- AES-128 / AES-256 CBC (FIPS 197) ---
const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
const RCON = new Uint8Array([0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);
const GF2 = new Uint8Array(256);
const GF3 = new Uint8Array(256);
const GF9 = new Uint8Array(256);
const GF11 = new Uint8Array(256);
const GF13 = new Uint8Array(256);
const GF14 = new Uint8Array(256);
const AES_S = new Uint8Array(16);
const AES_TMP = new Uint8Array(16);

function gfMul(a: number, b: number): number {
  let p = 0;
  let aa = a & 0xff;
  let bb = b & 0xff;
  for (let i = 0; i < 8; i++) {
    if ((bb & 1) !== 0) p ^= aa;
    const hi = aa & 0x80;
    aa = (aa << 1) & 0xff;
    if (hi !== 0) aa ^= 0x1b;
    bb >>>= 1;
  }
  return p;
}

(function initAesTables() {
  let p = 1;
  let q = 1;
  do {
    p = p ^ (p << 1) ^ (p & 0x80 ? 0x11b : 0);
    p &= 0xff;
    q ^= q << 1;
    q ^= q << 2;
    q ^= q << 4;
    q ^= q & 0x80 ? 0x09 : 0;
    q &= 0xff;
    const xformed = (q ^ ((q << 1) | (q >>> 7)) ^ ((q << 2) | (q >>> 6)) ^ ((q << 3) | (q >>> 5)) ^ ((q << 4) | (q >>> 4)) ^ 0x63) & 0xff;
    SBOX[p] = xformed;
    INV_SBOX[xformed] = p;
  } while (p !== 1);
  SBOX[0] = 0x63;
  INV_SBOX[0x63] = 0;
  for (let i = 0; i < 256; i++) {
    GF2[i] = gfMul(i, 2);
    GF3[i] = gfMul(i, 3);
    GF9[i] = gfMul(i, 0x09);
    GF11[i] = gfMul(i, 0x0b);
    GF13[i] = gfMul(i, 0x0d);
    GF14[i] = gfMul(i, 0x0e);
  }
})();

function expandKey(key: Uint8Array): { roundKeys: Uint8Array; rounds: number } {
  const nk = key.length >>> 2; // 4 for AES-128, 8 for AES-256
  const nr = nk + 6; // 10 for AES-128, 14 for AES-256
  const totalWords = 4 * (nr + 1);
  const w = new Uint8Array(totalWords * 4);
  w.set(key, 0);

  const temp = new Uint8Array(4);
  for (let i = nk; i < totalWords; i++) {
    temp[0] = w[(i - 1) * 4]!;
    temp[1] = w[(i - 1) * 4 + 1]!;
    temp[2] = w[(i - 1) * 4 + 2]!;
    temp[3] = w[(i - 1) * 4 + 3]!;

    if (i % nk === 0) {
      const t = temp[0]!;
      temp[0] = SBOX[temp[1]!]! ^ RCON[i / nk]!;
      temp[1] = SBOX[temp[2]!]!;
      temp[2] = SBOX[temp[3]!]!;
      temp[3] = SBOX[t]!;
    } else if (nk > 6 && i % nk === 4) {
      temp[0] = SBOX[temp[0]!]!;
      temp[1] = SBOX[temp[1]!]!;
      temp[2] = SBOX[temp[2]!]!;
      temp[3] = SBOX[temp[3]!]!;
    }

    const prevBase = (i - nk) * 4;
    const dstBase = i * 4;
    w[dstBase] = w[prevBase]! ^ temp[0]!;
    w[dstBase + 1] = w[prevBase + 1]! ^ temp[1]!;
    w[dstBase + 2] = w[prevBase + 2]! ^ temp[2]!;
    w[dstBase + 3] = w[prevBase + 3]! ^ temp[3]!;
  }

  return { roundKeys: w, rounds: nr };
}

function aesEncryptBlock(block: Uint8Array, roundKeys: Uint8Array, rounds: number): Uint8Array {
  const s = AES_S;
  for (let i = 0; i < 16; i++) s[i] = block[i]! ^ roundKeys[i]!;

  const tmp = AES_TMP;
  for (let r = 1; r < rounds; r++) {
    // SubBytes + ShiftRows
    tmp[0] = SBOX[s[0]!]!;
    tmp[1] = SBOX[s[5]!]!;
    tmp[2] = SBOX[s[10]!]!;
    tmp[3] = SBOX[s[15]!]!;
    tmp[4] = SBOX[s[4]!]!;
    tmp[5] = SBOX[s[9]!]!;
    tmp[6] = SBOX[s[14]!]!;
    tmp[7] = SBOX[s[3]!]!;
    tmp[8] = SBOX[s[8]!]!;
    tmp[9] = SBOX[s[13]!]!;
    tmp[10] = SBOX[s[2]!]!;
    tmp[11] = SBOX[s[7]!]!;
    tmp[12] = SBOX[s[12]!]!;
    tmp[13] = SBOX[s[1]!]!;
    tmp[14] = SBOX[s[6]!]!;
    tmp[15] = SBOX[s[11]!]!;

    // MixColumns + AddRoundKey
    const rkOffset = r * 16;
    for (let c = 0; c < 4; c++) {
      const idx = c * 4;
      const a0 = tmp[idx]!;
      const a1 = tmp[idx + 1]!;
      const a2 = tmp[idx + 2]!;
      const a3 = tmp[idx + 3]!;
      s[idx] = GF2[a0]! ^ GF3[a1]! ^ a2 ^ a3 ^ roundKeys[rkOffset + idx]!;
      s[idx + 1] = a0 ^ GF2[a1]! ^ GF3[a2]! ^ a3 ^ roundKeys[rkOffset + idx + 1]!;
      s[idx + 2] = a0 ^ a1 ^ GF2[a2]! ^ GF3[a3]! ^ roundKeys[rkOffset + idx + 2]!;
      s[idx + 3] = GF3[a0]! ^ a1 ^ a2 ^ GF2[a3]! ^ roundKeys[rkOffset + idx + 3]!;
    }
  }

  // Final round: SubBytes + ShiftRows + AddRoundKey
  const rkFinal = rounds * 16;
  const out = new Uint8Array(16);
  out[0] = SBOX[s[0]!]! ^ roundKeys[rkFinal + 0]!;
  out[1] = SBOX[s[5]!]! ^ roundKeys[rkFinal + 1]!;
  out[2] = SBOX[s[10]!]! ^ roundKeys[rkFinal + 2]!;
  out[3] = SBOX[s[15]!]! ^ roundKeys[rkFinal + 3]!;
  out[4] = SBOX[s[4]!]! ^ roundKeys[rkFinal + 4]!;
  out[5] = SBOX[s[9]!]! ^ roundKeys[rkFinal + 5]!;
  out[6] = SBOX[s[14]!]! ^ roundKeys[rkFinal + 6]!;
  out[7] = SBOX[s[3]!]! ^ roundKeys[rkFinal + 7]!;
  out[8] = SBOX[s[8]!]! ^ roundKeys[rkFinal + 8]!;
  out[9] = SBOX[s[13]!]! ^ roundKeys[rkFinal + 9]!;
  out[10] = SBOX[s[2]!]! ^ roundKeys[rkFinal + 10]!;
  out[11] = SBOX[s[7]!]! ^ roundKeys[rkFinal + 11]!;
  out[12] = SBOX[s[12]!]! ^ roundKeys[rkFinal + 12]!;
  out[13] = SBOX[s[1]!]! ^ roundKeys[rkFinal + 13]!;
  out[14] = SBOX[s[6]!]! ^ roundKeys[rkFinal + 14]!;
  out[15] = SBOX[s[11]!]! ^ roundKeys[rkFinal + 15]!;
  return out;
}

function aesDecryptBlock(block: Uint8Array, roundKeys: Uint8Array, rounds: number): Uint8Array {
  const s = AES_S;
  const rkFinal = rounds * 16;
  for (let i = 0; i < 16; i++) s[i] = block[i]! ^ roundKeys[rkFinal + i]!;

  const tmp = AES_TMP;
  for (let r = rounds - 1; r >= 1; r--) {
    // InvShiftRows + InvSubBytes
    tmp[0] = INV_SBOX[s[0]!]!;
    tmp[1] = INV_SBOX[s[13]!]!;
    tmp[2] = INV_SBOX[s[10]!]!;
    tmp[3] = INV_SBOX[s[7]!]!;
    tmp[4] = INV_SBOX[s[4]!]!;
    tmp[5] = INV_SBOX[s[1]!]!;
    tmp[6] = INV_SBOX[s[14]!]!;
    tmp[7] = INV_SBOX[s[11]!]!;
    tmp[8] = INV_SBOX[s[8]!]!;
    tmp[9] = INV_SBOX[s[5]!]!;
    tmp[10] = INV_SBOX[s[2]!]!;
    tmp[11] = INV_SBOX[s[15]!]!;
    tmp[12] = INV_SBOX[s[12]!]!;
    tmp[13] = INV_SBOX[s[9]!]!;
    tmp[14] = INV_SBOX[s[6]!]!;
    tmp[15] = INV_SBOX[s[3]!]!;

    // AddRoundKey + InvMixColumns
    const rkOffset = r * 16;
    for (let c = 0; c < 4; c++) {
      const idx = c * 4;
      const a0 = tmp[idx]! ^ roundKeys[rkOffset + idx]!;
      const a1 = tmp[idx + 1]! ^ roundKeys[rkOffset + idx + 1]!;
      const a2 = tmp[idx + 2]! ^ roundKeys[rkOffset + idx + 2]!;
      const a3 = tmp[idx + 3]! ^ roundKeys[rkOffset + idx + 3]!;
      s[idx] = GF14[a0]! ^ GF11[a1]! ^ GF13[a2]! ^ GF9[a3]!;
      s[idx + 1] = GF9[a0]! ^ GF14[a1]! ^ GF11[a2]! ^ GF13[a3]!;
      s[idx + 2] = GF13[a0]! ^ GF9[a1]! ^ GF14[a2]! ^ GF11[a3]!;
      s[idx + 3] = GF11[a0]! ^ GF13[a1]! ^ GF9[a2]! ^ GF14[a3]!;
    }
  }

  // InvShiftRows + InvSubBytes + AddRoundKey(0)
  const out = new Uint8Array(16);
  out[0] = INV_SBOX[s[0]!]! ^ roundKeys[0]!;
  out[1] = INV_SBOX[s[13]!]! ^ roundKeys[1]!;
  out[2] = INV_SBOX[s[10]!]! ^ roundKeys[2]!;
  out[3] = INV_SBOX[s[7]!]! ^ roundKeys[3]!;
  out[4] = INV_SBOX[s[4]!]! ^ roundKeys[4]!;
  out[5] = INV_SBOX[s[1]!]! ^ roundKeys[5]!;
  out[6] = INV_SBOX[s[14]!]! ^ roundKeys[6]!;
  out[7] = INV_SBOX[s[11]!]! ^ roundKeys[7]!;
  out[8] = INV_SBOX[s[8]!]! ^ roundKeys[8]!;
  out[9] = INV_SBOX[s[5]!]! ^ roundKeys[9]!;
  out[10] = INV_SBOX[s[2]!]! ^ roundKeys[10]!;
  out[11] = INV_SBOX[s[15]!]! ^ roundKeys[11]!;
  out[12] = INV_SBOX[s[12]!]! ^ roundKeys[12]!;
  out[13] = INV_SBOX[s[9]!]! ^ roundKeys[13]!;
  out[14] = INV_SBOX[s[6]!]! ^ roundKeys[14]!;
  out[15] = INV_SBOX[s[3]!]! ^ roundKeys[15]!;
  return out;
}

export function aesCbcEncrypt(
  key: Uint8Array,
  iv: Uint8Array,
  plaintext: Uint8Array,
  autoPad = true
): Uint8Array {
  const { roundKeys, rounds } = expandKey(key);
  let input = plaintext;
  if (autoPad) {
    const padVal = 16 - (plaintext.length % 16);
    input = new Uint8Array(plaintext.length + padVal);
    input.set(plaintext, 0);
    input.fill(padVal, plaintext.length);
  }
  const out = new Uint8Array(input.length);
  let prev = iv;
  const xored = new Uint8Array(16);
  for (let offset = 0; offset < input.length; offset += 16) {
    for (let i = 0; i < 16; i++) {
      xored[i] = input[offset + i]! ^ prev[i]!;
    }
    const enc = aesEncryptBlock(xored, roundKeys, rounds);
    out.set(enc, offset);
    prev = enc;
  }
  return out;
}

export function aesCbcDecrypt(
  key: Uint8Array,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  autoPad = true
): Uint8Array {
  if (iv.length !== 16) {
    throw new RangeError(`Invalid IV length: ${iv.length}`);
  }
  if (ciphertext.length % 16 !== 0 || (autoPad && ciphertext.length === 0)) {
    throw new Error("Invalid ciphertext length for AES-CBC decryption");
  }
  const { roundKeys, rounds } = expandKey(key);
  const out = new Uint8Array(ciphertext.length);
  let prev = iv;
  for (let offset = 0; offset < ciphertext.length; offset += 16) {
    const block = ciphertext.subarray(offset, offset + 16);
    const dec = aesDecryptBlock(block, roundKeys, rounds);
    for (let i = 0; i < 16; i++) {
      out[offset + i] = dec[i]! ^ prev[i]!;
    }
    prev = block;
  }
  if (!autoPad) return out;
  const padVal = out[out.length - 1]!;
  if (padVal < 1 || padVal > 16 || padVal > out.length) {
    throw new Error("Invalid PKCS#7 padding");
  }
  for (let i = out.length - padVal; i < out.length; i++) {
    if (out[i] !== padVal) {
      throw new Error("Invalid PKCS#7 padding");
    }
  }
  return out.subarray(0, out.length - padVal);
}
