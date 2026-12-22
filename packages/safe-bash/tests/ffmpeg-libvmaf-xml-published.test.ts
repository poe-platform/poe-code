import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/libvmaf-xml.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 / libvmaf 2.3.0 results for four 128×128 YUV420P frames.
// The bundled libvmaf 3.0.0 retains these scores within 0.0001.
test("bundled libvmaf XML and JSON retain native frame and pooled metrics", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const [name, bytes] of Object.entries(fixture.files)) {
    await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
  }
  const reports = [];
  for (const format of ["json", "xml"]) {
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-y", ...fixture.args.map(arg => arg.replace("log_fmt=xml", "log_fmt=" + format))],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(fixture.files.in, "base64")));
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
    const text = new TextDecoder().decode(await readFuseFile(fs, "/stats"));
    if (format === "json") {
      const log = JSON.parse(text) as {
        version: string;
        frames: { frameNum: number; metrics: Record<string, number> }[];
        pooled_metrics: Record<string, Record<string, number>>;
      };
      reports.push({ version: log.version, frames: log.frames, pooled_metrics: log.pooled_metrics });
    } else {
      const root = parseXml(text);
      assert.equal(root.localName, "VMAF");
      assert.deepEqual(root.children.map(child => child.localName), ["params", "fyi", "frames", "pooled_metrics", "aggregate_metrics"]);
      assert.deepEqual(Object.fromEntries(root.children[0]!.attributes.map(attr => [attr.localName, attr.value])),
        { qualityWidth: "128", qualityHeight: "128" });
      reports.push({
        version: root.attributes.find(attr => attr.localName === "version")?.value,
        frames: root.children[2]!.children.map(frame => {
          assert.equal(frame.localName, "frame");
          const { frameNum, ...metrics } = Object.fromEntries(frame.attributes.map(attr => [attr.localName, Number(attr.value)]));
          return { frameNum, metrics };
        }),
        pooled_metrics: Object.fromEntries(root.children[3]!.children.map(metric => {
          assert.equal(metric.localName, "metric");
          const name = metric.attributes.find(attr => attr.localName === "name")?.value;
          assert.ok(name);
          return [name, Object.fromEntries(metric.attributes.filter(attr => attr.localName !== "name")
            .map(attr => [attr.localName, Number(attr.value)]))];
        }))
      });
    }
  }
  assert.equal(reports[0]!.version, "3.0.0");
  assert.deepEqual(reports[1], reports[0]); // Timing/fps metadata is observational.
  const report = reports[0]!;
  assert.deepEqual(report.frames.map(frame => frame.frameNum), [0, 1, 2, 3]);
  for (const [index, expected] of fixture.frames.entries()) {
    const actual = report.frames[index]!.metrics;
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected.metrics).sort());
    for (const [metric, score] of Object.entries(expected.metrics)) {
      assert.ok(Math.abs(actual[metric]! - score) < 0.0001, `frame ${index}: ${metric}`);
    }
  }
  assert.deepEqual(Object.keys(report.pooled_metrics).sort(), Object.keys(fixture.pooled_metrics).sort());
  for (const [metric, expected] of Object.entries(fixture.pooled_metrics)) {
    const actual = report.pooled_metrics[metric]!;
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
    for (const [pool, score] of Object.entries(expected)) {
      assert.ok(Math.abs(actual[pool]! - score) < 0.0001, `${metric}: ${pool}`);
    }
  }
  for (const [name, bytes] of Object.entries(fixture.files)) {
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), inflateSync(Buffer.from(bytes, "base64")));
  }
});

test("bundled libvmaf bounds XML side output and releases memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const [name, bytes] of Object.entries(fixture.files)) {
    await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
  }
  let stderr = "";
  let reserved = 0;
  const result = await createFfmpegCommand({ limits: { maxFileBytes: 100 } }).execute({
    // Video goes to stdout, so only the XML log exercises the file limit.
    command: "ffmpeg", args: fixture.args.map(arg => arg === "/out" ? "pipe:1" : arg),
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("file write limit exceeded"), stderr);
  assert.ok((await readFuseFile(fs, "/stats")).length <= 100);
  assert.equal(reserved, 0);
});

test("bundled libvmaf XML processing preserves cancellation", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const [name, bytes] of Object.entries(fixture.files)) {
    await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
  }
  const controller = new AbortController();
  const reason = new Error("stop XML scoring");
  let reserved = 0;
  let writes = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args.flatMap(arg => arg === "-i" ? ["-stream_loop", "-1", arg] : [arg])
      .map(arg => arg === "/out" ? "pipe:1" : arg),
    fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) {
      assert.ok(bytes.length > 0);
      assert.ok(reserved > 0);
      writes++;
      controller.abort(reason);
    } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  })), error => error === reason);
  assert.equal(writes, 1);
  assert.equal(reserved, 0);
});
