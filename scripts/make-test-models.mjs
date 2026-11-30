// Generates the procedural part of the test-model set into test/models/.
// Run: npm run models
// Real-world models (bunny, figurines) are added by hand: see test/models/README.md.
import Module from 'manifold-3d/manifold';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('../test/models/', import.meta.url));
const wasm = await Module();
wasm.setup();
const { Manifold, CrossSection } = wasm;

function stl(positions, indices) {
  const n = indices.length / 3;
  const buf = Buffer.alloc(84 + n * 50);
  buf.write('MoldMaker test model', 0, 'ascii');
  buf.writeUInt32LE(n, 80);
  let o = 84;
  for (let t = 0; t < n; t++) {
    o += 12; // zero normal: readers recompute it
    for (let k = 0; k < 3; k++) {
      const v = indices[t * 3 + k] * 3;
      buf.writeFloatLE(positions[v], o);
      buf.writeFloatLE(positions[v + 1], o + 4);
      buf.writeFloatLE(positions[v + 2], o + 8);
      o += 12;
    }
    o += 2;
  }
  return buf;
}

function save(name, m) {
  const mesh = m.getMesh();
  const pos = [];
  for (let i = 0; i < mesh.vertProperties.length; i += mesh.numProp) pos.push(...mesh.vertProperties.slice(i, i + 3));
  writeFileSync(out + name, stl(pos, Array.from(mesh.triVerts)));
  console.log(name, mesh.triVerts.length / 3, 'triangles', m.volume().toFixed(1), 'mm³');
  return { pos, tris: Array.from(mesh.triVerts) };
}


// 2. Sphere r = 25 mm.
save('sphere-r25.stl', Manifold.sphere(25, 64).translate([0, 0, 25]));
// 3. Mushroom: stem + wide cap -> strong undercut for any vertical pull.
const stem = Manifold.cylinder(30, 8, 8, 48);
const cap = Manifold.sphere(22, 64).scale([1, 1, 0.6]).translate([0, 0, 30]).intersect(Manifold.cube([60, 60, 30]).translate([-30, -30, 30]));
save('mushroom-undercut.stl', stem.add(cap));
// 4. Ring (torus): through-hole, undercuts on both sides of any planar split.
save('ring-torus.stl', CrossSection.circle(6, 32).translate([18, 0]).revolve(64).translate([0, 0, 6]));
// 1. 20 mm cube on z = 0, and 5. a broken copy: one triangle missing and one flipped.
const { pos, tris } = save('cube-20mm.stl', Manifold.cube([20, 20, 20]).translate([-10, -10, 0]));
const broken = tris.slice(3);
[broken[0], broken[1]] = [broken[1], broken[0]];
writeFileSync(out + 'broken-cube.stl', stl(pos, broken));
console.log('broken-cube.stl', broken.length / 3, 'triangles (1 missing, 1 flipped)');

// Copy the models used as in-app examples into public/examples/.
import { mkdirSync, copyFileSync } from 'node:fs';
const examples = fileURLToPath(new URL('../public/examples/', import.meta.url));
mkdirSync(examples, { recursive: true });
for (const f of ['mushroom-undercut.stl', 'sphere-r25.stl', 'ring-torus.stl', 'broken-cube.stl']) copyFileSync(out + f, examples + f);
console.log('copied examples to public/examples/');
