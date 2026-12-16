import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/shell.js';
import { nodeCommands } from '../../src/commands/node/index.js';

test('bundled Node exposes crypto and compression through the published command', async t => {
  const fs=createMemoryFuseFileSystem();
  const shell=new Shell({fs}).use(nodeCommands());
  t.after(async()=>{await shell.dispose();await fs.destroy();});
  const result=await shell.exec(`node --input-type=module -e '
    const c=require("crypto"),z=require("zlib"),a=require("assert/strict");
    const cipher=c.createCipheriv("aes-128-cbc",Buffer.alloc(16),Buffer.alloc(16));
    const encrypted=Buffer.concat([cipher.update("hello"),cipher.final()]);
    require("fs").writeFileSync("/encrypted",encrypted);
    a.equal(c.pbkdf2Sync("password","salt",1,20,"sha1").toString("hex"),"0c60c80f961f0e71f3a9b524af6012062fe037a6");
    a.equal(Buffer.from(await c.webcrypto.subtle.digest("SHA-256",new TextEncoder().encode("abc"))).toString("hex"),"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const pair=c.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
    a.equal(c.verify("sha256",encrypted,pair.publicKey,c.sign("sha256",encrypted,pair.privateKey)),true);
    const dictionary=Buffer.from("hello ");
    a.equal(z.inflateSync(z.deflateSync("hello hello",{dictionary,windowBits:9,strategy:z.constants.Z_RLE}),{dictionary}).toString(),"hello hello");
    a.equal(z.brotliDecompressSync(z.brotliCompressSync("hello")).toString(),"hello");
    a.equal(z.gunzipSync(z.gzipSync("neighbor")).toString(),"neighbor");
    console.log("verified");
  '`);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'verified\n');
  assert.equal(result.stderr,'');
  assert.equal(Buffer.from(await readFuseFile(fs,'/encrypted')).toString('hex'),'9834ed518cbc8fbe9af3c6ecb75eb8c0');
});
