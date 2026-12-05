import { RustAes } from "safe-bash-checksum-engine/aes";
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

export function aesCbcEncrypt(
  key: Uint8Array,
  iv: Uint8Array,
  plaintext: Uint8Array,
  autoPad = true
): Uint8Array {
  const aes = new RustAes(key);
  try {
    return aes.encryptCbc(plaintext, iv, autoPad);
  } finally {
    aes.destroy();
  }
}

export function aesCbcDecrypt(
  key: Uint8Array,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  autoPad = true
): Uint8Array {
  const aes = new RustAes(key);
  try {
    return aes.decryptCbc(ciphertext, iv, autoPad);
  } finally {
    aes.destroy();
  }
}
