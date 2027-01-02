import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import type { SceneNode } from "./scene.js";

test("builds repeated curved profiles within one shared work allowance", async () => {
  const source = `
    module profile() {
      difference() {
        hull() { circle(3, $fn=32); translate([8,5]) circle(2, $fn=32); }
        translate([3,2]) circle(1, $fn=24);
      }
    }
    for (i=[0:23]) translate([20*i,0]) linear_extrude(2) profile();
  `;
  const repeated = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: 300_000 });
  const single = await buildGeometry((await evaluateScad(source.replace("[0:23]", "[0:0]"))).scene);
  if (repeated?.dimension !== 3 || single?.dimension !== 3) throw new Error("Expected solids");
  expect(meshVolume(repeated)).toBeCloseTo(meshVolume(single) * 24, 6);
});

test.each([8, 32, 128])("builds %s simple repeated profiles within their existing work allowance", async count => {
  const { scene } = await evaluateScad(`linear_extrude(height=1)for(i=[0:${count - 1}])translate([0,20*i])polygon([[0,0],[3,0],[3,1],[1,1],[1,3],[0,3]]);`);
  const mesh = await buildGeometry(scene, { maxOperations: 1_000 * count });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded profiles");
  expect(meshVolume(mesh)).toBeCloseTo(5 * count, 9);
});

test("keeps repeated shapes with different tessellation separate", async () => {
  const scene = await evaluateScad("for(i=[0:3])translate([10*i,0,0])cylinder(r=2,h=3,$fn=i%2==0?4:8);");
  const mesh = await buildGeometry(scene.scene);
  if (mesh?.dimension !== 3) throw new Error("Expected cylinders");
  expect(meshVolume(mesh)).toBeCloseTo(2 * (24 + 48 * Math.sin(Math.PI / 4)), 8);
});

test.each([false, true])("keeps repeated profiles independent across hull and display builds (preview=%s)", async preview => {
  const { scene } = await evaluateScad(`
    module profile() { difference() { square(4); translate([1,1]) square(2); } }
    hull() { profile(); translate([8,0]) profile(); }
    translate([20,0]) profile();
    #translate([30,0]) profile();
  `);
  // Distinct locations disable structural reuse while preserving the scene.
  const separate = (node: SceneNode): SceneNode => ({ ...node, location: { ...node.location }, children: node.children.map(separate) });
  expect(await buildGeometry(scene, { preview })).toEqual(await buildGeometry(scene.map(separate), { preview }));
});

test("preserves diagnostics for each repeated expression", async () => {
  const scene = await evaluateScad('for(i=[0:3])translate("invalid")cube(1);');
  const messages: string[] = [];
  const mesh = await buildGeometry(scene.scene, { onDiagnostic: diagnostic => messages.push(diagnostic.message) });
  expect(messages).toHaveLength(4);
  for (const message of messages) expect(message).toContain("Unable to convert translate");
  if (mesh?.dimension !== 3) throw new Error("Expected a cube");
  expect(meshVolume(mesh)).toBeCloseTo(1, 12);
});

test("preserves cancellation triggered by the last repeated diagnostic", async () => {
  const scene = await evaluateScad('for(i=[0:3])translate("invalid")cube(0);');
  const controller = new AbortController(), reason = new Error("cancelled after the fourth warning");
  let warnings = 0;
  await expect(buildGeometry(scene.scene, { signal: controller.signal, onDiagnostic: () => {
    if (++warnings === 4) controller.abort(reason);
  } })).rejects.toBe(reason);
});
