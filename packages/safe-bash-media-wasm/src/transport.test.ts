import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { receiveReply, sendReply } from './transport.js';

test('shared replies preserve binary bytes and metadata larger than one transfer', async () => {
  for (const value of [Uint8Array.from({ length: 180000 }, (_, index) => index % 251), { names: Array.from({ length: 12000 }, (_, index) => `entry-${index}`) }, undefined]) {
    const shared = new SharedArrayBuffer(16 + 65536);
    const control = new Int32Array(shared, 0, 4), payload = new Uint8Array(shared, 16);
    const worker = new Worker(`const {parentPort,workerData}=require('node:worker_threads');
      const control=new Int32Array(workerData,0,4),payload=new Uint8Array(workerData,16);
      const receiveReply=${receiveReply.toString()};
      parentPort.postMessage(receiveReply(control,payload).value);
    `, { eval: true, workerData: shared });
    try {
      const received = new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });
      await sendReply(control, payload, value);
      assert.deepEqual(await received, value);
    } finally { await worker.terminate(); }
  }
});

test('cancellation releases a sender waiting for the receiver', async () => {
  const shared = new SharedArrayBuffer(16 + 65536);
  const control = new Int32Array(shared, 0, 4), payload = new Uint8Array(shared, 16);
  const pending = sendReply(control, payload, new Uint8Array(100000));
  Atomics.store(control, 1, 1);
  Atomics.store(control, 0, -1);
  Atomics.notify(control, 0);
  await pending;
});
