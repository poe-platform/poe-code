import assert from "node:assert/strict";

export function planTestShards(files, weights, count, unknownWeightMs) {
  assert.ok(count === 1 || count === 4, "Bash supports one cohort or four shards");
  assert.ok(Array.isArray(files) && files.every(file => typeof file === "string" && file.length > 0), "Invalid discovered test paths");
  assert.equal(new Set(files).size, files.length, "Duplicate discovered test path");
  assert.ok(weights && typeof weights === "object" && !Array.isArray(weights), "Invalid duration weights");
  assert.ok(Number.isFinite(unknownWeightMs) && unknownWeightMs > 0, "Invalid unknown-file weight");
  for (const weight of Object.values(weights)) assert.ok(Number.isFinite(weight) && weight > 0, "Invalid duration weight");
  const weighted = files.map(file => ({ file, weight: Object.hasOwn(weights, file) ? weights[file] : unknownWeightMs }));
  weighted.sort((left, right) => right.weight - left.weight || (left.file < right.file ? -1 : left.file > right.file ? 1 : 0));
  const shards = Array.from({ length: count }, () => ({ files: [], estimatedMs: 0 }));
  for (const entry of weighted) {
    let selected = shards[0];
    for (const shard of shards) if (shard.estimatedMs < selected.estimatedMs) selected = shard;
    selected.files.push(entry.file);
    selected.estimatedMs += entry.weight;
    assert.ok(Number.isFinite(selected.estimatedMs), "Duration estimate overflow");
  }
  for (const shard of shards) shard.files.sort();
  return shards;
}

export function validateShardArguments(args) {
  const valued = ["--test-name-pattern", "--test-skip-pattern", "--test-reporter"];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (valued.some(flag => argument.startsWith(`${flag}=`))) continue;
    assert.ok(valued.includes(argument), `Unsupported argument with Bash scheduling: ${argument}`);
    index++;
    assert.ok(index < args.length && !args[index].startsWith("--"), `Missing value for ${argument}`);
  }
}
