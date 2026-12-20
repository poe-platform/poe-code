import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { createSoxiCommand } from "../src/commands/soxi/index.js";
import { encodeWav } from "../src/audio-ast.js";

// Recorded SoX 14.4.2 Asterisk signed linear output, 512 mono samples.
// The first 256 samples are the independently recorded smaller fixture.
const recording = Buffer.from(
  "90e8f1e952ebb3ec14ee75efd6f037f298f3f9f45af6bbf71cf97dfadefb3ffda0fe01006201c30224048505e6064708" +
  "a809090b6a0ccb0d2c0f8d10ee114f13b014111691e8f2e953ebb4ec15ee76efd7f038f299f3faf45bf6bcf71df97efa" +
  "dffb40fda1fe02006301c40225048605e7064808a9090a0b6b0ccc0d2d0f8e10ef115013b114121692e8f3e954ebb5ec" +
  "16ee77efd8f039f29af3fbf45cf6bdf71ef97ffae0fb41fda2fe03006401c50226048705e8064908aa090b0b6c0ccd0d" +
  "2e0f8f10f0115113b214131693e8f4e955ebb6ec17ee78efd9f03af29bf3fcf45df6bef71ff980fae1fb42fda3fe0400" +
  "6501c60227048805e9064a08ab090c0b6d0cce0d2f0f9010f1115213b314141694e8f5e956ebb7ec18ee79efdaf03bf2" +
  "9cf3fdf45ef6bff720f981fae2fb43fda4fe05006601c70228048905ea064b08ac090d0b6e0ccf0d300f9110f2115313" +
  "b414151695e8f6e957ebb8ec19ee7aefdbf03cf29df3fef45ff6c0f721f982fae3fb44fda5fe06006701c80229048a05" +
  "eb064c08ad090e0b6f0cd00d310f9210f3115413b514161696e8f7e958ebb9ec1aee7befdcf03df29ef3fff460f6c1f7" +
  "22f983fae4fb45fda6fe07006801c9022a048b05ec064d08ae090f0b700cd10d320f9310f4115513b614171697e8f8e9" +
  "59ebbaec1bee7cefddf03ef29ff300f561f6c2f723f984fae5fb46fda7fe08006901ca022b048c05ed064e08af09100b" +
  "710cd20d330f9410f5115613b714181698e8f9e95aebbbec1cee7defdef03ff2a0f301f562f6c3f724f985fae6fb47fd" +
  "a8fe09006a01cb022c048d05ee064f08b009110b720cd30d340f9510f6115713b814191699e8fae95bebbcec1dee7eef" +
  "dff040f2a1f302f563f6c4f725f986fae7fb48fda9fe0a006b01cc022d048e05ef065008b109120b730cd40d350f9610" +
  "f7115813b9141a169ae8fbe95cebbdec1eee7fefe0f041f2a2f303f564f6c5f726f987fae8fb49fdaafe0b006c01cd02" +
  "2e048f05f0065108b209130b740cd50d360f9710f8115913ba141b169be8fce95debbeec1fee80efe1f042f2a3f304f5" +
  "65f6c6f727f988fae9fb4afdabfe0c006d01ce022f049005f1065208b309140b750cd60d370f9810f9115a13bb141c16" +
  "9ce8fde95eebbfec20ee81efe2f043f2a4f305f566f6c7f728f989faeafb4bfdacfe0d006e01cf0230049105f2065308" +
  "b409150b760cd70d380f9910fa115b13bc141d169de8fee95febc0ec21ee82efe3f044f2a5f306f567f6c8f729f98afa" +
  "ebfb4cfdadfe0e006f01d00231049205f3065408b509160b770cd80d390f9a10fb115c13bd141e169ee8ffe960ebc1ec" +
  "22ee83efe4f045f2a6f307f568f6c9f72af98bfaecfb4dfdaefe0f007001d10232049305f4065508b609170b780cd90d" +
  "3a0f9b10fc115d13be141f169fe800ea", "hex");

for (const command of [createSoxiCommand(), createSoxCommand()]) {
  test(`bundled ${command.name} inspects Asterisk signed linear recordings without assumption warnings`, async () => {
    const fs = createMemoryFuseFileSystem();
    const wav = encodeWav({ sampleRate: 44100, channels: [new Float64Array(1)] });
    try {
      await writeFuseFile(fs, "/control.wav", wav);
      // Recognized headers take precedence over the headerless filename hint.
      await writeFuseFile(fs, "/control.sln", wav);
      for (const samples of [256, 512]) {
        const input = recording.subarray(0, samples * 2);
        await writeFuseFile(fs, "/clip.sln", input);
        for (const { args, expected } of [
          { args: ["-r", "clip.sln", "control.wav", "control.sln"], expected: "8000\n44100\n44100\n" },
          { args: ["clip.sln"], expected: "\nInput File     : 'clip.sln'\nChannels       : 1\nSample Rate    : 8000\nPrecision      : 16-bit\nSample Encoding: 16-bit Signed Integer PCM\n\n" }
        ]) {
          let stdout = "", stderr = "";
          const result = await command.execute({
            command: command.name, args: [...(command.name === "sox" ? ["--i"] : []), ...args],
            cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
            stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.deepEqual({ exitCode: result.exitCode, stdout, stderr },
            { exitCode: 0, stdout: expected, stderr: "" }, `${samples}: ${args.join(" ")}`);
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/clip.sln")), input);
      }
    } finally {
      await fs.destroy();
    }
  });
}
