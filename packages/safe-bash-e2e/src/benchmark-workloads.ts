import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, createOverlayFuseFileSystem } from "@poe-code/safe-fs";
import { createRustWasmBash } from "@poe-code/safe-bash-rust";
import {
  BenchmarkRecorder,
  type BenchmarkRunRecord,
} from "./benchmark.js";
import {
  createConfigHierarchyFixture,
  createMonorepoFixture,
  createObservabilityLogsFixture,
  createRelationalCsvFixture,
} from "./fixtures.js";
import {
  SafeBashE2EHarness,
  seedFilesOnFs,
  type E2EFileInit,
  type E2EHarnessOptions,
} from "./harness.js";

export type OptimizationProfile =
  | "warm-memory-fastpath"
  | "overlay-cow-fs"
  | "strict-budgets-mount-dev";

export interface RunBenchmarkSuiteOptions {
  readonly runId?: string;
  readonly label?: string;
  readonly backend?: string;
  readonly profile?: OptimizationProfile;
  readonly warmup?: number;
  readonly iterations?: number;
  readonly gitCommit?: string;
}

interface BenchmarkShellHarness {
  exec(script: string): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  shell: {
    createSession(initialState?: unknown): {
      readonly state: unknown;
      exec(script: string): Promise<{ stdout: string; stderr: string; exitCode: number }>;
    };
  };
  dispose(): Promise<void> | void;
}

export async function createProfileHarness(
  profile: OptimizationProfile,
  baseFiles: Record<string, E2EFileInit>,
): Promise<SafeBashE2EHarness> {
  if (profile === "overlay-cow-fs") {
    const lower = createMemoryFuseFileSystem();
    await seedFilesOnFs(lower, baseFiles);
    const upper = createMemoryFuseFileSystem();
    const overlay = createOverlayFuseFileSystem({ lower, upper });
    return SafeBashE2EHarness.create({
      backend: "typescript",
      fs: overlay,
      cwd: "/workspace",
    }, [overlay, upper, lower]);
  }

  const opts: E2EHarnessOptions = {
    backend: "typescript",
    files: baseFiles,
    cwd: "/workspace",
    ...(profile === "strict-budgets-mount-dev"
      ? {
          mountDev: true,
          limits: {
            maxLoopIterations: 50_000,
            maxCommands: 10_000,
            maxOutputBytes: 4 * 1024 * 1024,
            maxFileSystemOperations: 50_000,
            maxPipelineStages: 16,
            maxSubstitutionDepth: 16,
            maxExpansionFields: 10_000,
            maxExpansionBytes: 1024 * 1024,
          },
        }
      : {}),
  };
  return SafeBashE2EHarness.create(opts);
}

export async function runStandardBenchmarkSuite(
  options: RunBenchmarkSuiteOptions = {},
): Promise<BenchmarkRunRecord> {
  const profile: OptimizationProfile = options.profile ?? "warm-memory-fastpath";
  const isRustBackend =
    options.backend === "rust-safe-bash" || options.backend === "rust-native-zero-dep";
  const warmup = options.warmup ?? 2;
  const iterations = options.iterations ?? 5;
  const recorder = new BenchmarkRecorder();

  const logsFixture = createObservabilityLogsFixture();
  const fixtureFiles: Record<string, E2EFileInit> = {
    ...createMonorepoFixture(),
    ...logsFixture,
    "/workspace/logs/events.jsonl": logsFixture["/workspace/logs/api.jsonl"]!,
    ...createRelationalCsvFixture(),
    "/workspace/data/sales.csv": [
      "order_id,region,amount",
      "o1001,us,1200",
      "o1002,eu,3400",
      "o1003,apac,5600",
      "",
    ].join("\n"),
    ...createConfigHierarchyFixture(),
    "/workspace/config/base.yaml": [
      "services:",
      "  api:",
      "    replicas: 2",
      "",
    ].join("\n"),
    "/workspace/config/prod.yaml": [
      "services:",
      "  api:",
      "    replicas: 6",
      "",
    ].join("\n"),
  };

  const h: BenchmarkShellHarness = isRustBackend
    ? createRustWasmBash({ files: fixtureFiles, cwd: "/workspace", profile })
    : await createProfileHarness(profile, fixtureFiles);

  try {
    // 1. Shell Grammar & Parameter Expansion
    await recorder.measureScenario(
      "shell-grammar-arithmetic-loops",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "sum=0",
            "for i in $(seq 1 100); do",
            "  sum=$((sum + i * 2))",
            "done",
            "tag='release-v2.4.0-rc1'",
            'echo "${tag#release-}|$sum"',
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, "v2.4.0-rc1|10100\n");
        return res.stdout.length;
      },
      { category: "shell-grammar", warmup, iterations },
    );

    // 2. Multi-stage Pipeline Throughput
    await recorder.measureScenario(
      "pipeline-6-stage-stream",
      async () => {
        const res = await h.exec(
          "set -euo pipefail\nseq 1 500 | tr '0-9' 'a-j' | sort | uniq -c | awk '{ sum += $1 } END { print sum }' | cat",
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, "500\n");
        return 2000;
      },
      { category: "pipelines", warmup, iterations },
    );

    // 3. Monorepo Search (rg + find + xargs)
    await recorder.measureScenario(
      "search-rg-find-monorepo",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "rg --no-heading --line-number 'export ' /workspace/packages | sort | wc -l",
            "find /workspace/packages -name '*.ts' | sort | xargs wc -l | tail -n 1",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.deepEqual(res.stdout.trim().split(/\s+/), ["9", "46", "total"]);
        return res.stdout.length;
      },
      { category: "search", warmup, iterations },
    );

    // 4. Text Processing (awk + sed log analytics over JSONL records)
    await recorder.measureScenario(
      "text-awk-sed-log-analytics",
      async () => {
        const res = await h.exec(
          "set -euo pipefail\nsed 's/\"//g' /workspace/logs/events.jsonl | awk -F',' '{ n++; bytes += length($0) } END { print n, bytes }'",
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, "10 1277\n");
        return res.stdout.length;
      },
      { category: "text-processing", warmup, iterations },
    );

    // 5. Structured Data (jq + yq transformation)
    await recorder.measureScenario(
      "structured-jq-yq-pipeline",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "jq -s 'map(.latency_ms) | {count: length, max: max, min: min}' /workspace/logs/events.jsonl",
            "yq -o=json '.services.api' /workspace/config/base.yaml | jq -c '.replicas'",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.deepEqual(JSON.parse(res.stdout.slice(0, res.stdout.lastIndexOf("}") + 1)), { count: 10, max: 520, min: 2 });
        assert.equal(res.stdout.slice(res.stdout.lastIndexOf("}") + 1).trim(), "2");
        return res.stdout.length;
      },
      { category: "structured-data", warmup, iterations },
    );

    // 6. SQLite3 Relational Analytics
    await recorder.measureScenario(
      "sqlite3-join-aggregation",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "sqlite3 :memory: \"CREATE TABLE u (id INT, tier TEXT); CREATE TABLE o (uid INT, amt INT); INSERT INTO u VALUES (1,'enterprise'),(2,'pro'),(3,'free'); INSERT INTO o VALUES (1,500),(1,300),(2,150),(3,25); SELECT u.tier, COUNT(*), SUM(o.amt) FROM u JOIN o ON u.id = o.uid GROUP BY u.tier ORDER BY u.tier;\"",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, "enterprise|2|800\nfree|1|25\npro|1|150\n");
        return res.stdout.length;
      },
      { category: "database", warmup, iterations },
    );

    // 7. Archive & Integrity (tar -czf + sha256sum + tar -xzf)
    await recorder.measureScenario(
      "archive-tar-gzip-sha256-roundtrip",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "tar -czf /tmp/bench_pkg.tar.gz -C /workspace packages",
            "sha256sum /tmp/bench_pkg.tar.gz > /tmp/bench_pkg.sha256",
            "sha256sum -c /tmp/bench_pkg.sha256",
            "rm -rf /tmp/bench_extract && mkdir -p /tmp/bench_extract",
            "tar -xzf /tmp/bench_pkg.tar.gz -C /tmp/bench_extract",
            "diff -r /workspace/packages /tmp/bench_extract/packages",
            "echo archive-ok",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, "/tmp/bench_pkg.tar.gz: OK\narchive-ok\n");
        return 8192;
      },
      { category: "archives", warmup, iterations },
    );

    // 8. Multi-codec Compression (zstd + xz stream round-trip)
    await recorder.measureScenario(
      "compression-zstd-xz-stream",
      async () => {
        const res = await h.exec(
          "set -euo pipefail\ncat /workspace/logs/events.jsonl | zstd -c | zstdcat | xz -c | xzcat > /tmp/logs_roundtrip.jsonl\ncmp /workspace/logs/events.jsonl /tmp/logs_roundtrip.jsonl\necho compression-ok",
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, "compression-ok\n");
        return 16384;
      },
      { category: "compression", warmup, iterations },
    );

    // 9. VFS Tree & Metadata Operations (cp -r + chmod -R + stat + rm -rf)
    await recorder.measureScenario(
      "vfs-tree-clone-chmod-stat",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "rm -rf /tmp/tree_clone",
            "cp -r /workspace/packages /tmp/tree_clone",
            "diff -r /workspace/packages /tmp/tree_clone",
            "chmod -R 755 /tmp/tree_clone",
            "stat -c '%a %s %n' /tmp/tree_clone/core/src/index.ts",
            "rm -rf /tmp/tree_clone",
            "test ! -e /tmp/tree_clone",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, `755 ${Buffer.byteLength(fixtureFiles["/workspace/packages/core/src/index.ts"] as string)} /tmp/tree_clone/core/src/index.ts\n`);
        return res.stdout.length;
      },
      { category: "vfs", warmup, iterations },
    );

    // 10. Math & System Utilities (seq + awk + bc + numfmt)
    await recorder.measureScenario(
      "math-awk-bc-numfmt-reduction",
      async () => {
        const res = await h.exec(
          "set -euo pipefail\nseq 1 100 | awk '{ s += $1 * 1024 } END { print s }' | numfmt --to=iec",
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout.trim(), "5.0M");
        return res.stdout.length;
      },
      { category: "math-utils", warmup, iterations },
    );

    // 11. Chaos & Adversarial Filenames (find -print0 | xargs -0)
    await recorder.measureScenario(
      "chaos-adversarial-find-xargs0",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "rm -rf /tmp/chaos_bench && mkdir -p /tmp/chaos_bench",
            "printf 'a\\n' > '/tmp/chaos_bench/space file.txt'",
            "printf 'b\\n' > '/tmp/chaos_bench/semi;file.txt'",
            "printf 'c\\n' > '/tmp/chaos_bench/glob*[x].txt'",
            "find /tmp/chaos_bench -type f -print0 | xargs -0 wc -c | tail -n 1",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout.trim(), "6 total");
        return res.stdout.length;
      },
      { category: "chaos", warmup, iterations },
    );

    // 12. Shell Cold-Start + First Exec Overhead
    await recorder.measureScenario(
      "shell-cold-start-and-exec",
      async () => {
        if (isRustBackend) {
          const cold = createRustWasmBash({ profile });
          try {
            const res = await cold.exec("set -euo pipefail\necho 'cold_start_ok' | tr 'a-z' 'A-Z'");
            assert.equal(res.exitCode, 0, res.stderr);
            assert.equal(res.stderr, "");
            assert.equal(res.stdout, "COLD_START_OK\n");
            return res.stdout.length;
          } finally {
            cold.dispose();
          }
        }
        const cold = await SafeBashE2EHarness.create({
          backend: "typescript",
          ...(profile === "strict-budgets-mount-dev"
            ? { includeExtendedCommands: false, shellExtensions: false }
            : {}),
        });
        try {
          const res = await cold.exec("set -euo pipefail\necho 'cold_start_ok' | tr 'a-z' 'A-Z'");
          assert.equal(res.exitCode, 0, res.stderr);
          assert.equal(res.stderr, "");
          assert.equal(res.stdout, "COLD_START_OK\n");
          return res.stdout.length;
        } finally {
          await cold.dispose();
        }
      },
      { category: "lifecycle", warmup, iterations },
    );

    // 13. Diff, Patch & 3-Way Merge (diff -u + patch + diff3 -m + comm)
    await recorder.measureScenario(
      "diff-patch-diff3-merge",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "mkdir -p /tmp/dp_bench",
            "printf 'a\\nb\\nc\\nd\\ne\\n' > /tmp/dp_bench/base.txt",
            "printf 'a\\nB_OURS\\nc\\nd\\ne\\n' > /tmp/dp_bench/ours.txt",
            "printf 'a\\nb\\nc\\nD_THEIRS\\ne\\n' > /tmp/dp_bench/theirs.txt",
            "diff -u /tmp/dp_bench/base.txt /tmp/dp_bench/ours.txt > /tmp/dp_bench/ours.patch || test $? -eq 1",
            "cp /tmp/dp_bench/base.txt /tmp/dp_bench/patched.txt",
            "patch /tmp/dp_bench/patched.txt < /tmp/dp_bench/ours.patch >/dev/null",
            "cmp /tmp/dp_bench/ours.txt /tmp/dp_bench/patched.txt",
            "diff3 -m /tmp/dp_bench/ours.txt /tmp/dp_bench/base.txt /tmp/dp_bench/theirs.txt",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, "a\nB_OURS\nc\nD_THEIRS\ne\n");
        return res.stdout.length;
      },
      { category: "diff-patch", warmup, iterations },
    );

    // 14. CSV Data Science (csvgrep + csvsort + csvcut + xan groupby)
    await recorder.measureScenario(
      "csvkit-xan-data-science",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "csvgrep -c status -m completed /workspace/data/orders.csv | csvsort -c quantity -r | csvcut -c order_id,customer_id,quantity",
            "xan slice -s 0 -l 4 /workspace/data/orders.csv | xan select order_id,status,quantity",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, "order_id,customer_id,quantity\no1003,c1,10\no1006,c3,5\no1005,c5,4\no1002,c2,3\no1001,c1,2\no1008,c2,1\norder_id,status,quantity\no1001,completed,2\no1002,completed,3\no1003,completed,10\no1004,refunded,1\n");
        return res.stdout.length;
      },
      { category: "csv-analytics", warmup, iterations },
    );

    // 15. HTML & XML Web Scraping (htmlq + html-to-markdown + xmllint)
    await recorder.measureScenario(
      "htmlq-xmllint-web-scraping",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "printf '<html><body><main><h1>Docs</h1><a href=\"/api\">API</a><p class=\"lead\">Fast shell</p></main></body></html>' > /tmp/page.html",
            "htmlq --text 'main p.lead' -f /tmp/page.html",
            "htmlq --attribute href 'a' -f /tmp/page.html",
            "html-to-markdown /tmp/page.html",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout.replace(/\s+/g, ""), "Fastshell/api#Docs[API](</api>)Fastshell");
        return res.stdout.length;
      },
      { category: "web-scraping", warmup, iterations },
    );

    // 16. Session State Persistence & JSON Snapshot Round-Trip
    await recorder.measureScenario(
      "session-state-json-roundtrip",
      async () => {
        const s1 = h.shell.createSession();
        const r1 = await s1.exec(
          "set -euo pipefail\nexport SERVICE=auth; declare -a PORTS=(8080 8443); greet() { echo \"$SERVICE:${PORTS[1]}\"; }; greet",
        );
        assert.equal(r1.exitCode, 0, r1.stderr);
        assert.equal(r1.stderr, "");
        assert.equal(r1.stdout, "auth:8443\n");
        const rawJson = JSON.stringify(s1.state);
        const s2 = h.shell.createSession(JSON.parse(rawJson));
        const r2 = await s2.exec("set -euo pipefail\ngreet");
        assert.equal(r2.exitCode, 0, r2.stderr);
        assert.equal(r2.stderr, "");
        assert.equal(r2.stdout, "auth:8443\n");
        return rawJson.length;
      },
      { category: "session-state", warmup, iterations },
    );

    // 17. Document & Diagram Rendering (mmdc Mermaid -> SVG + xmllint XPath)
    await recorder.measureScenario(
      "document-mermaid-svg-pipeline",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "printf 'graph LR\\n  Client --> Gateway\\n  Gateway --> Worker\\n' > /tmp/arch.mmd",
            "mmdc -i /tmp/arch.mmd -o - > /tmp/arch.svg",
            "xmllint --xpath 'local-name(/*)' /tmp/arch.svg",
            "rg -q Client /tmp/arch.svg && rg -q Gateway /tmp/arch.svg && rg -q Worker /tmp/arch.svg",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout.trim(), "svg");
        return res.stdout.length;
      },
      { category: "document-media", warmup, iterations },
    );

    // 18. End-to-End Agent Refactor & Release Pipeline
    await recorder.measureScenario(
      "agent-refactor-release-pipeline",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "rm -rf /tmp/agent_bench && cp -r /workspace/packages /tmp/agent_bench",
            "rg -l 'normalizeToken' /tmp/agent_bench | sort > /tmp/agent_bench/targets.txt",
            "while IFS= read -r f; do sed 's/normalizeToken/sanitizeToken/g' \"$f\" | sponge \"$f\"; done < /tmp/agent_bench/targets.txt",
            "diff -ru /workspace/packages /tmp/agent_bench > /tmp/agent_bench/changes.patch || test $? -eq 1",
            "tar -czf /tmp/agent_bench/bundle.tar.gz -C /tmp/agent_bench core cli",
            "test -s /tmp/agent_bench/changes.patch",
            "test $(wc -l < /tmp/agent_bench/targets.txt) -eq 4",
            "if rg -q normalizeToken /tmp/agent_bench/core /tmp/agent_bench/api /tmp/agent_bench/cli; then exit 1; fi",
            "rg -l sanitizeToken /tmp/agent_bench/core /tmp/agent_bench/api /tmp/agent_bench/cli | wc -l",
            "mkdir -p /tmp/agent_bench/extracted",
            "tar -xzf /tmp/agent_bench/bundle.tar.gz -C /tmp/agent_bench/extracted",
            "diff -r /tmp/agent_bench/core /tmp/agent_bench/extracted/core",
            "diff -r /tmp/agent_bench/cli /tmp/agent_bench/extracted/cli",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout.trim(), "4");
        return res.stdout.length;
      },
      { category: "agent-workflow", warmup, iterations },
    );

    // 19. High-Speed Tabular & Coreutils Formatting (xan + numfmt + truncate + stat)
    await recorder.measureScenario(
      "tabular-xan-numfmt-truncate-pipeline",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "xan select 'order_id,region,amount' /workspace/data/sales.csv | xan slice -s 0 -l 25 > /tmp/xan_slice.csv",
            "xan count /tmp/xan_slice.csv",
            "numfmt -d, --header=1 --field=3 --to=si < /tmp/xan_slice.csv | head -n 5",
            "install -D -m 640 /tmp/xan_slice.csv /tmp/staged/xan_slice.csv",
            "cmp /tmp/xan_slice.csv /tmp/staged/xan_slice.csv",
            "stat -c '%a:%s' /tmp/staged/xan_slice.csv",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, "3\norder_id,region,amount\no1001,us,1.2k\no1002,eu,3.4k\no1003,apac,5.6k\n640:67\n");
        return res.stdout.length;
      },
      { category: "tabular-coreutils", warmup, iterations },
    );

    // 20. Binary Stream Inspection & Cryptographic Verification (dd + xxd + od + sha256sum)
    await recorder.measureScenario(
      "binary-xxd-dd-od-sha256-pipeline",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "printf 'FWIMG_HEADER_0123456789ABCDEF\n' > /tmp/fw.bin",
            "dd if=/tmp/fw.bin bs=1 skip=6 count=10 conv=lcase status=none > /tmp/fw_slice.bin",
            "xxd -p /tmp/fw.bin | xxd -r -p > /tmp/fw_roundtrip.bin",
            "cmp /tmp/fw.bin /tmp/fw_roundtrip.bin",
            "test \"$(cat /tmp/fw_slice.bin)\" = header_012",
            "od -An -tx1 -N 8 /tmp/fw_roundtrip.bin",
            "sha256sum /tmp/fw.bin /tmp/fw_roundtrip.bin",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        const digest = createHash("sha256").update("FWIMG_HEADER_0123456789ABCDEF\n").digest("hex");
        assert.equal(res.stdout.trim(), `46 57 49 4d 47 5f 48 45\n${digest}  /tmp/fw.bin\n${digest}  /tmp/fw_roundtrip.bin`);
        return res.stdout.length;
      },
      { category: "binary-crypto", warmup, iterations },
    );

    // 21. Multi-Format Archive & Compression (tar --transform + xz + bzip2 + zip/unzip)
    await recorder.measureScenario(
      "archive-multi-format-tar-xz-bzip2-zip-pipeline",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "rm -rf /tmp/arch_bench && mkdir -p /tmp/arch_bench",
            "tar --sort=name --transform='s,^,release-v1/,' -cf /tmp/arch_bench/pkg.tar -C /workspace/packages core cli",
            "xz -c /tmp/arch_bench/pkg.tar > /tmp/arch_bench/pkg.tar.xz",
            "bzip2 -c /tmp/arch_bench/pkg.tar > /tmp/arch_bench/pkg.tar.bz2",
            "xzcat /tmp/arch_bench/pkg.tar.xz > /tmp/arch_bench/xz.tar",
            "bzcat /tmp/arch_bench/pkg.tar.bz2 > /tmp/arch_bench/bz.tar",
            "cmp /tmp/arch_bench/pkg.tar /tmp/arch_bench/xz.tar",
            "cmp /tmp/arch_bench/pkg.tar /tmp/arch_bench/bz.tar",
            "mkdir -p /tmp/arch_bench/extracted",
            "tar -xf /tmp/arch_bench/xz.tar -C /tmp/arch_bench/extracted",
            "diff -r /workspace/packages/core /tmp/arch_bench/extracted/release-v1/core",
            "diff -r /workspace/packages/cli /tmp/arch_bench/extracted/release-v1/cli",
            "zip -q -r /tmp/arch_bench/config.zip /workspace/config",
            "unzip -q /tmp/arch_bench/config.zip -d /tmp/arch_bench/extracted",
            "diff -r /workspace/config /tmp/arch_bench/extracted/workspace/config",
            "echo archives-ok",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, "archives-ok\n");
        return res.stdout.length;
      },
      { category: "archives-compression", warmup, iterations },
    );

    // 22. Advanced SQLite3 Recursive CTE + Window Functions + JSON Aggregation
    await recorder.measureScenario(
      "sqlite3-window-cte-analytics-pipeline",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "sqlite3 -json :memory: \"WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < 40), sales AS (SELECT n AS id, CASE n % 3 WHEN 0 THEN 'us' WHEN 1 THEN 'eu' ELSE 'apac' END AS region, (n * 17) % 100 + 50 AS revenue FROM seq), ranked AS (SELECT region, id, revenue, DENSE_RANK() OVER (PARTITION BY region ORDER BY revenue DESC) AS rnk, SUM(revenue) OVER (PARTITION BY region) AS region_total FROM sales) SELECT region, COUNT(*) AS top_n, MAX(region_total) AS total FROM ranked WHERE rnk <= 3 GROUP BY region ORDER BY total DESC;\" | jq -c 'map({region, total})'",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.deepEqual(JSON.parse(res.stdout), [{ region: "apac", total: 1470 }, { region: "eu", total: 1379 }, { region: "us", total: 1091 }]);
        return res.stdout.length;
      },
      { category: "database-sqlite3", warmup, iterations },
    );

    // 23. Media & Office Document Pipeline (ffmpeg lavfi -> ffprobe -> soffice HTML conversion)
    await recorder.measureScenario(
      "media-office-ffmpeg-soffice-pipeline",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "rm -rf /tmp/media_bench && mkdir -p /tmp/media_bench",
            "ffmpeg -y -f lavfi -i sine=frequency=440:sample_rate=8000:duration=0.1 -c:a pcm_s16le /tmp/media_bench/tone.wav >/dev/null 2>&1",
            "ffprobe -v quiet -print_format json -show_format -show_streams /tmp/media_bench/tone.wav | jq -r '.streams[0].codec_name'",
            "printf '# Quarterly Report\\n\\nRevenue increased by 18%%.\\n' > /tmp/media_bench/report.md",
            "soffice --headless --convert-to html --outdir /tmp/media_bench /tmp/media_bench/report.md >/dev/null",
            "htmlq --text h1 -f /tmp/media_bench/report.html",
            "htmlq --text p -f /tmp/media_bench/report.html",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, "pcm_s16le\nQuarterly Report\nRevenue increased by 18%.\n");
        return res.stdout.length;
      },
      { category: "document-media", warmup, iterations },
    );

    // 24. Polyglot Config & Schema Compiler (yq + jq + xmllint + envsubst)
    await recorder.measureScenario(
      "polyglot-yq-jq-xmllint-config-compiler",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "export DEPLOY_ENV=production DEPLOY_REGION=us-east-1",
            "yq -o=json '.' /workspace/config/base.yaml /workspace/config/prod.yaml | jq -s '.[0] * .[1] | {env: env.DEPLOY_ENV, region: env.DEPLOY_REGION, replicas: .services.api.replicas}' > /tmp/compiled_cfg.json",
            "printf '<cluster env=\"$DEPLOY_ENV\" region=\"$DEPLOY_REGION\"><service name=\"api\"/></cluster>\\n' | envsubst | xmllint --xpath 'string(/cluster/@region)' -",
            "jq -c '.' /tmp/compiled_cfg.json",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.ok(res.stdout.startsWith("us-east-1"));
        assert.deepEqual(JSON.parse(res.stdout.slice("us-east-1".length)), { env: "production", region: "us-east-1", replicas: 6 });
        return res.stdout.length;
      },
      { category: "structured-data", warmup, iterations },
    );

    // 25. PDF & ImageMagick Document Publishing Pipeline (wkhtmltopdf -> qpdf -> pdftotext + magick -> exiftool)
    await recorder.measureScenario(
      "pdf-imagemagick-wkhtmltopdf-publishing",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "rm -rf /tmp/pdf_bench && mkdir -p /tmp/pdf_bench",
            "printf '<h1>Release Report</h1><p>All 40 E2E suites verified.</p>' > /tmp/pdf_bench/page1.html",
            "printf '<h1>Metrics Appendix</h1><p>Zero external dependencies.</p>' > /tmp/pdf_bench/page2.html",
            "wkhtmltopdf /tmp/pdf_bench/page1.html /tmp/pdf_bench/page2.html /tmp/pdf_bench/full.pdf",
            "qpdf /tmp/pdf_bench/full.pdf --pages . z,1 -- /tmp/pdf_bench/reordered.pdf",
            "pdftotext /tmp/pdf_bench/reordered.pdf -",
            "magick -size 32x32 xc:steelblue /tmp/pdf_bench/badge.png",
            "exiftool -Artist=\"Safe-Bash Bench\" /tmp/pdf_bench/badge.png >/dev/null",
            "exiftool -s3 -Artist /tmp/pdf_bench/badge.png",
            "identify -format \"%m %wx%h\\n\" /tmp/pdf_bench/badge.png",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.deepEqual(res.stdout.trim().split(/\s+/), "Metrics Appendix Zero external dependencies. Release Report All 40 E2E suites verified. Safe-Bash Bench PNG 32x32".split(" "));
        return res.stdout.length;
      },
      { category: "document-media", warmup, iterations },
    );

    // 26. Shell Builtins, Parameter Transforms, Namerefs & Getopts Intensive Script
    await recorder.measureScenario(
      "shell-builtins-parameter-transforms-arrays",
      async () => {
        const res = await h.exec(
          [
            "set -euo pipefail",
            "declare -A assoc=([alpha]=\"hello_world\" [beta]=\"line1\\nline2\" [gamma]=\"mixed_Case\")",
            "declare -a sparse=([1]=\"one\" [4]=\"four\" [9]=\"nine\")",
            "declare -n ref=assoc",
            "parse_flags() { local OPTIND=1 opt; while getopts \":ab:\" opt \"$@\"; do case \"$opt\" in a) printf \"A:\";; b) printf \"B(%s):\" \"$OPTARG\";; esac; done; }",
            "parse_flags -a -b \"${ref[alpha]^^}\"",
            "printf \"%s|%s|%d\\n\" \"${assoc[beta]@E}\" \"${sparse[*]/#f/F}\" \"${#sparse[@]}\"",
          ].join("\n"),
        );
        assert.equal(res.exitCode, 0, res.stderr);
        assert.equal(res.stderr, "");
        assert.equal(res.stdout, "A:B(HELLO_WORLD):line1\nline2|one Four nine|3\n");
        return res.stdout.length;
      },
      { category: "shell-grammar", warmup, iterations },
    );
  } finally {
    await h.dispose();
  }

  return recorder.buildRunRecord({
    runId: options.runId ?? `ts-safe-bash-${profile}`,
    label: options.label ?? `TypeScript safe-bash (${profile})`,
    backend: options.backend ?? "ts-safe-bash",
    optimizationTag: profile,
    gitCommit: options.gitCommit,
  });
}
