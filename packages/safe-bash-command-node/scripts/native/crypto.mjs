import { Crypto, CryptoKey, setCrypto } from "webcrypto-liner/build/index.es.js";
import { createSubtleBridge } from "../../src/subtle.ts";

setCrypto({ getRandomValues: (array) => globalThis.crypto.getRandomValues(array) });
const crypto = new Crypto();
const bridge = createSubtleBridge(
  globalThis.__serviceBound,
  crypto.subtle,
  (value) => value instanceof CryptoKey
);
globalThis.__services.subtle = (_operation, args) => bridge(...args);
