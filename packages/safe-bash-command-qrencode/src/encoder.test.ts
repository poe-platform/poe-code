import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { encodeQr, QrEncodingError, reedSolomon } from "./encoder.js";

// SHA-256 of exact stdout independently recorded from qrencode 4.1.1.
const microHashes: Record<string, string> = {
  "1-L-1": "b71f5b74b7755d6106488a2bc056d84562c091a0a5d527997dbdf166cc348071",
  "1-L-12345": "9e341cecaa7238ce3ded20d1ff635b248441cce9be04b1449e919f7793364eaf",
  "2-L-1": "99847fb2edbe75ac688456bf2a51e8648f0b897146245df88302fd66567cdf53",
  "2-L-12345": "aef12d0805bc00e0c08feb390e65693509cb581eeaef240d5640df1f1a4533f9",
  "2-M-1": "4b44cf9938616a72cee25299a65a3dad89b7cc26d743f5c1e3f09000cba8ecc7",
  "2-M-12345": "bb3252d4e8a7021ab8d44e295596480184d592e71234994ef94e99908409b2ba",
  "3-L-1": "0b1bd0fe6dfac7f7f5a52c18d792a75fe523ceaa6b2382bd8475c88e26348f01",
  "3-L-12345": "9c464d055cdfb219e34133f97eca8f1739ba1e1d9e5bcb9a710f3f0a3769edb9",
  "3-M-1": "75161e421e35239c703a6294bf209b39ab567d6ca6ce5598001a1600b5dfde53",
  "3-M-12345": "7951a94f130ab392eef72bfab6981068e21e589930208cddd6f06d6689177973",
  "4-L-1": "2a83c3dfd8f38499b1c9708f552cc77ea1e90f0b2775a0ccd0fb666b0a23ac48",
  "4-L-12345": "70ea20d637f0f1e1a23222e6f1990509563d70c3f63c90f771ca68f55d5010a2",
  "4-M-1": "cf83cb39f4c4c2e66488923766614f75e2aea13ad9a91e081c3259bf4b0f3ade",
  "4-M-12345": "35284cadcb7c1f5626d4ff1e44bc0e27425b8267859659f683211de731b88dc2",
  "4-Q-1": "afa52bb8952e143e274d86eccfeab4553edf48f742f32473c32c1a840d19caea",
  "4-Q-12345": "9b7705a8b4da5e65deff93c2d25fc1d47ef1a419aa3a4f745fe0a1f535e10ead"
};
const standardHashes: Record<string, string> = {
  "1-L": "d210ce9924e647e9e65bfb6743187c728f2b193861eea9bd1daff46b9b801e2a",
  "2-L": "8ac9b9b99ebe5be4cde51d0268096cf16153e992fb0bc9042843d31e29e76109",
  "5-L": "654432b2b296575cbf46bd9de649f6ba7741b6f72372a21c37f11bf6c51c24d0",
  "7-L": "7f0ad2177e7eb6885d65c61e9a5ebc0fca463ce74c6c3346985660b95f035393",
  "10-L": "d89e25c0fe47a219d37db8f4f041ba2ffa6e3b7e73f197944ecc8f44cf47fd54",
  "14-L": "5e4174453e765edee4542e15890e4a258e2e7a756fe8d6d2184e56de9c0ced2d",
  "21-L": "36b40e4db94152fa2e1c769d2460ecc33e2ed8b3302683828d605f3ff98e5db2",
  "27-L": "f29cbf31d8b7e394236171fcc335fcaeb3509962c3ced66f6e83a51031c3cb94",
  "32-L": "8d1c771ddf32051c18e9acc4eec1f2946831f25087197b0e206997e914d93018",
  "40-L": "b87b825a4af567ead9fb7dc3337785962199e8bc1365e55168d3975e42508bc3",
  "1-M": "ac3ea0dd3c04a3d7a0be195fea2fa80a6a26176abf1377d1b051d6d8c7fe474e",
  "2-M": "02e45bb1798d195481e5c6e058576dd54ae2fa7c8a23ef76e6be538d51166f8c",
  "5-M": "b44ee245797a1065042e722a79374b60180dcb9bd4f754a3e8f2668dd4b6177a",
  "7-M": "f37d254d5d79cbe6fdb64a8ad4955708b7ca0b63ee5b2745707648a4c4ed80ff",
  "10-M": "6efc13b230b8a83ea3d1249bcd0d5b931e1e74b672d111357f571cadc0118700",
  "14-M": "6a5bbb8b41a6b572fe2202da3e69fd578d4fa60424924201e8b009255be4a845",
  "21-M": "e2df779b0833a19127ca3e0bb5a777f753e50fc22fc3661dc3bdd3400cdcf0ec",
  "27-M": "44682083c16e2317dd7d8d53b2f1cad7750668e05eab16ee50366e248fa3f84b",
  "32-M": "033193255a3b0d1a6ae138bbedcb4d925ae55d764232d4d1c140c1e050f7d9a5",
  "40-M": "963760dbc3c36987e95975fb049a38ae7dab99d7da6716590a797f86b4765a31",
  "1-Q": "2618959fc04b070fe0c019830f5764a352dd841aedccd773711617d94ac674f2",
  "2-Q": "e70131d9767b46f4e35f7976dd64b9d12f6266803c53d4754459dee87c018b4d",
  "5-Q": "70884fdc28b3ba82057f1e37d8a4731dab68c3d7198cbdfe79d70da826a6e880",
  "7-Q": "61e1d1c19c9c764df0aabb7c2bee758bb949fe05c23bb31af941330ced123faa",
  "10-Q": "a93d00cf5af2e65c389846f0beccd0281f83ee2c58b29aee553c34498466ed5e",
  "14-Q": "6e9cc6fba341c209267f3a818fd8dedd4ef598f82072d61f7d58dd9980e133cd",
  "21-Q": "58364047c0a7d6c6af08945fc8b709b4652a3829b83d6cbbdbc533dad10c68ad",
  "27-Q": "ff872f848b401e8734b76894b73ca74d1e6a607a2d6eb03e8c5477245f55c7b0",
  "32-Q": "dc8881d3908b10fc2fe2dbab0021ed8f1a063de01eb0d105695ec2645cc02876",
  "40-Q": "5b74a176da1a807f841d8791e0ab94bc88fb213fd5529b8689e3b4f69d0731e2",
  "1-H": "0576a055009d78322b4df8f23f59f7e948985da4faaca28caaef9ffc09784b34",
  "2-H": "70dbbbd2c3e9d8750727a338298188ffce70dfd6969aecb63f7ed99462c36ea7",
  "5-H": "b86d1b515b7eb5c60bde676821e34551aea86bfcd94712bd1ccedeb66417007a",
  "7-H": "26168e66bcaf736bf3e00fe6e442ea9bce88468f63b684ce1e19883ee4543389",
  "10-H": "a13a0756c6473178c7786548ccd390191d4ec69e433fcfb22257d7cc2e0c4a48",
  "14-H": "349a7cc8b284b7c18c3c7ef658a38a03f07d93552f73eba0aa3146c79a680e6f",
  "21-H": "b7a6c834c2e9e19c604d6126c5fa26ac91d245ac76e3aa035e7ce164c08fdc92",
  "27-H": "ed5963d5f14a20fb1e375cea2cba3bdd631372fcd06bdda36d13e022468bc99d",
  "32-H": "390ec0fe42fbd04c2e7d864ddfcaf26e1a01f8f72dfe8972b9757e3e92011b42",
  "40-H": "2c109cec72e55ba31f1e2577396ee721c5b0cd727f72f3c015df07f7ff5f249b"
};
const mixedHashes: Record<string, string> = {
  "12345": "9e341cecaa7238ce3ded20d1ff635b248441cce9be04b1449e919f7793364eaf",
  "01234567": "9d8d84e723a86142992523a02c484303cebd57325f3b0d068e177e2704030930",
  "HELLO WORLD": "f427fc81b533f0d9dd3239104ca53bed3755de5193af290d1010f6dea3b6851e",
  "hello world": "b11ba7bf696073d32495e94bf438ebe58bdce348adfa7f02de0c30432d30a824",
  "https://example.org/π": "4178483790d6e598b5bb658750859d889c99ff4ed3c48289ebaf70de2d25d507",
  "HELLO": "742c78baadcb9238e5ebefbeef053ce289b730afc6089f9e07e1b6b90e9918af",
  "hello": "723a034e254307759521b2558bb1d6603d57f0c5cb2d28b8bed551595f78e957"
};
const bytesHashes: Record<string, string> = {
  "230": "7bc11491623527d52d84e2f2a072a1b90e837ec250d3c656c513c4172cb453b6",
  "231": "ae238b807e6d937f79513b22ea8d3f256644dd25a5703238f459972f12ba284c",
  "255": "1b0252583838c06113337323eb166126c55cc63435fb83d0567e1f789e7de5c9",
  "256": "c098072a88b9d36b4c3694e71ef2fa54a10297f0a9f6b80ce5f66ed1ed6e48e4",
  "2048": "a48fb72771613846819a6648d1f4d2199678496078150d644e3d5491c2be1245"
};

test("matrix fixtures cover standard, Byte and Micro encodings without native tools", () => {
  const fixtures = [
    [{}, "e3294515cb8ad8103e0388784a4764f76ef2be33dea6b5375ee71d8a48cf5ada"],
    [{ byte: true }, "b5cc1b3c949537266d8d468033f4a58967e2d9c47a7a66e12e53a16e6c320c43"],
    [
      { micro: true, version: 4, level: "Q" as const },
      "4f3160a0efc9d22dae97e195420a2e8e3bbae0daef0e2efe64203f3928345ab6"
    ]
  ] as const;
  for (const [options, hash] of fixtures) {
    const qr = encodeQr(new TextEncoder().encode("HELLO"), options);
    const ascii =
      qr.modules.map((row) => row.map((v) => (v ? "##" : "  ")).join("")).join("\n") + "\n";
    assert.equal(createHash("sha256").update(ascii).digest("hex"), hash);
  }
});

test("Micro QR padding and level combinations match recorded native output", () => {
  for (const version of [1, 2, 3, 4])
    for (const level of ["L", "M", "Q"] as const) {
      if ((version === 1 && level !== "L") || (version < 4 && level === "Q")) continue;
      for (const text of ["1", "12345"]) {
        const qr = encodeQr(new TextEncoder().encode(text), { micro: true, version, level });
        assert.equal(
          createHash("sha256").update(qr.modules.map((row) => row.map((v) => (v ? "##" : "  ")).join("")).join("\n") + "\n").digest("hex"),
          microHashes[`${version}-${level}-${text}`],
          `M${version}-${level}: ${text}`
        );
      }
    }
});

test("Reed Solomon matches the published version 1-M HELLO WORLD example", () => {
  assert.deepEqual(
    [
      ...reedSolomon(
        Uint8Array.from([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17]),
        10
      )
    ],
    [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]
  );
});

test(
  "representative versions and all correction levels match recorded native matrices",
  () => {
    for (const level of ["L", "M", "Q", "H"] as const)
      for (const version of [1, 2, 5, 7, 10, 14, 21, 27, 32, 40]) {
        const text = "TEST";
        const qr = encodeQr(new TextEncoder().encode(text), { version, level });
        assert.equal(
          createHash("sha256").update(qr.modules.map((row) => row.map((v) => (v ? "##" : "  ")).join("")).join("\n") + "\n").digest("hex"),
          standardHashes[`${version}-${level}`],
          `${version}-${level}`
        );
      }
  }
);

test("QR and Micro QR matrices match recorded native output", () => {
  const cases = [
    { text: "01234567", args: [] },
    { text: "HELLO WORLD", args: [] },
    { text: "hello world", args: ["-8"] },
    { text: "https://example.org/π", args: ["-8", "-l", "H"] },
    { text: "12345", args: ["--micro"] },
    { text: "HELLO", args: ["--micro", "-v", "2"] },
    { text: "hello", args: ["--micro", "-v", "3", "-8"] }
  ];
  for (const { text, args } of cases) {
    const versionIndex = args.indexOf("-v");
    const qr = encodeQr(new TextEncoder().encode(text), {
      micro: args.includes("--micro"),
      byte: args.includes("-8"),
      level: args.includes("H") ? "H" : "L",
      version: versionIndex < 0 ? 0 : Number(args[versionIndex + 1])
    });
    const actual =
      qr.modules.map((row) => row.map((dark) => (dark ? "##" : "  ")).join("")).join("\n") + "\n";
    assert.equal(createHash("sha256").update(actual).digest("hex"), mixedHashes[text], JSON.stringify({ text, args }));
  }
});

test("forced byte mode matches recorded native output across single-byte length and QR version boundaries", () => {
  for (const length of [230, 231, 255, 256, 2048]) {
    const data = Uint8Array.from({ length }, (_, i) => (i * 29 + 17) & 255);
    const qr = encodeQr(data, { byte: true });
    const rows = qr.modules.map(row => row.map(dark => dark ? "##" : "  ").join("") + "\n").join("");
    assert.equal(createHash("sha256").update(rows).digest("hex"), bytesHashes[length], String(length));
  }
});

// qrencode 4.1.1 treats version 0 as automatic, even with --strict-version.
test("strict automatic versions still find a fitting symbol", () => {
  const data = new TextEncoder().encode("x".repeat(30));
  for (const options of [{}, { version: 0 }]) {
    const qr = encodeQr(data, { byte: true, strict: true, ...options });
    assert.equal(qr.version, 2);
    assert.equal(qr.modules.length, 25);
  }
  assert.throws(() => encodeQr(data, { byte: true, strict: true, version: 1 }), QrEncodingError);
  assert.equal(encodeQr(data, { byte: true, strict: true, version: 2 }).version, 2);
});

for (const [version, level, fittingVersion] of [[1, "M", 2], [2, "Q", 4]] as const) {
  test(`strict Micro QR ${version}/${level} cannot advance past zero capacity`, () => {
    const data = new TextEncoder().encode("1");
    assert.throws(() => encodeQr(data, { micro: true, version, level, strict: true }), QrEncodingError);
    assert.equal(encodeQr(data, { micro: true, version, level }).version, fittingVersion);
    assert.equal(encodeQr(data, { micro: true, version: fittingVersion, level, strict: true }).version, fittingVersion);
  });
}
