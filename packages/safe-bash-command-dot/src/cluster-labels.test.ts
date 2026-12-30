import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import cases from "./fixtures/cluster-labels.json" with { type: "json" };
import { createDotCommand } from "./index.js";

test.each(cases)("dot keeps cluster titles separate: $name", async fixture => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const format of ["json0", "json", "svg"]) {
      let stdout = "", stderr = "", live = 0;
      const result = await createDotCommand().execute({
        command: "dot", args: createCommandArguments([`-T${format}`]).args,
        cwd: "/", env: {}, fs, stdin: toByteSource(fixture.input),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: AbortSignal.timeout(5000),
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(live).toBe(0);
      const boxes: { left: number; right: number; top: number; bottom: number }[] = [];
      if (format === "svg") {
        for (const group of stdout.matchAll(/<g class="cluster">(.*?)<\/g>/g)) {
          for (const text of group[1]!.matchAll(/<text[^>]*>/g)) {
            const attribute = (name: string) => Number(text[0].match(new RegExp(` ${name}="([^"]+)"`))![1]);
            const x = attribute("x"), y = attribute("y"), size = attribute("font-size");
            const width = attribute("textLength");
            boxes.push({ left: x - width / 2, right: x + width / 2, top: y - size, bottom: y + size * 0.2 });
          }
        }
      } else {
        const graph = JSON.parse(stdout);
        for (const object of graph.objects.filter((object: { bb?: string; label?: string }) => object.bb && object.label)) {
          const [x, y] = object.lp.split(",").map(Number);
          const width = Number(object.lwidth) * 72, height = Number(object.lheight) * 72;
          boxes.push({ left: x - width / 2, right: x + width / 2, top: y - height / 2, bottom: y + height / 2 });
        }
      }
      const labels = [fixture.outer, fixture.inner].filter(Boolean);
      expect(boxes).toHaveLength(format === "svg"
        ? labels.flatMap(label => label.split("\\n")).length : labels.length);
      for (let i = 0; i < boxes.length; i++) for (const other of boxes.slice(i + 1)) {
        const box = boxes[i]!;
        expect(box.right <= other.left + 0.05 || other.right <= box.left + 0.05 ||
          box.bottom <= other.top + 0.05 || other.bottom <= box.top + 0.05,
        `${format}: titles overlap: ${JSON.stringify([box, other])}`).toBe(true);
      }
    }
  } finally {
    await fs.destroy();
  }
});
