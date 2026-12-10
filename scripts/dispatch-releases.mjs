import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const message = execFileSync("git", ["log", "-1", "--format=%B"], { encoding: "utf8" });
const trailers = execFileSync("git", ["interpret-trailers", "--parse"], { input: message, encoding: "utf8" });
const workflows = [...new Set(trailers.split("\n")
  .filter(line => line.startsWith("Release: "))
  .map(line => line.slice("Release: ".length).trim()))];
const publishers = fs.readdirSync(".github/workflows").filter(name =>
  name === "release.yml" || name.startsWith("release-") && name.endsWith(".yml") && name !== "release-validation.yml");

const majorWorkflows = ["release-safe.yml", "release-toolcraft.yml", "release-terminal-pilot.yml"];

const majors = [...new Set(trailers.split("\n")
  .filter(line => line.startsWith("Release-Major: "))
  .map(line => line.slice("Release-Major: ".length).trim()))];
assert.ok(majors.length <= 1, "Conflicting Release-Major trailers");
const major = majors[0];
if (major !== undefined) {
  assert.ok(workflows.some(workflow => majorWorkflows.includes(workflow)), "Release-Major requires a supported release workflow");
  assert.ok(Number.isSafeInteger(Number(major)) && Number(major) >= 0 && String(Number(major)) === major, `Invalid Release-Major: ${major}`);
}

// Validate every request before dispatching any publisher.
for (const workflow of workflows) assert.ok(publishers.includes(workflow), `Unknown release workflow: ${workflow}`);
for (const workflow of workflows) {
  const args = ["workflow", "run", workflow, "--ref", "main", "--repo", process.env.GITHUB_REPOSITORY];
  if (majorWorkflows.includes(workflow) && major !== undefined) args.push("--field", `major=${major}`);
  execFileSync("gh", args, { stdio: "inherit" });
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Dispatched ${workflow} on main.\n`);
}
