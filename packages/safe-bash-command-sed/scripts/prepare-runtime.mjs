import fs from "node:fs";
import { normalizeSharedRuntimes } from "../../safe-bash/scripts/pack-dependencies.mjs";

const packages = new Map(fs.readdirSync("packages")
  .filter(directory => fs.existsSync(`packages/${directory}/package.json`))
  .map(directory => {
    const manifest = JSON.parse(fs.readFileSync(`packages/${directory}/package.json`, "utf8"));
    return [manifest.name, { directory, manifest }];
  }));
await normalizeSharedRuntimes("safe-bash-command-sed", packages);
