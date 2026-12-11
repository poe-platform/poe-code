import { expect, it } from "vitest";
import * as csvkit from "safe-bash-command-csvkit";
import * as op from "safe-bash-command-op";
import * as pandoc from "safe-bash-command-pandoc";
import * as ssconvert from "safe-bash-command-ssconvert";
import * as xmllint from "safe-bash-command-xmllint";
import * as xz from "safe-bash-command-xz";
import * as csvcut from "safe-bash-command-csvcut";
import * as csvgrep from "safe-bash-command-csvgrep";
import * as diff3 from "safe-bash-command-diff3";
import * as exiftool from "safe-bash-command-exiftool";
import * as fold from "safe-bash-command-fold";
import * as htmlq from "safe-bash-command-htmlq";
import * as mmdc from "safe-bash-command-mmdc";
import * as fmt from "safe-bash-command-fmt";
import * as imagemagick from "safe-bash-command-imagemagick";

const families = { csvkit, op, pandoc, ssconvert, xmllint, xz, csvcut, csvgrep, diff3, exiftool, fold, htmlq, mmdc, fmt, imagemagick };
it.each(Object.entries(families))("%s exposes usable standard command factories", (name, api) => {
  const title = name[0]!.toUpperCase() + name.slice(1);
  const command = Reflect.get(api, `create${title}Command`)();
  const commands = Reflect.get(api, `create${title}Commands`)();
  const plugin = Reflect.get(api, `${name}Commands`)();
  expect(typeof command.execute).toBe("function");
  expect(commands.length).toBeGreaterThan(0);
  expect(commands.map((entry: { name: string }) => entry.name)).toContain(command.name);
  expect(typeof plugin.setup).toBe("function");
});

