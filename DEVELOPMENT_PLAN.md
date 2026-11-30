# Mold Maker: Development Plan

A free, open-source browser app that turns a 3D model into printable mold parts for hobbyists. Its main mold type is a **multi-part silicone glove with a rigid printed shell** (also called a mother mold), split into **2 or 3 parts**.

---

## 1. Decisions

| Topic | Decision | Why |
|---|---|---|
| Platform | **Web app that runs entirely in the browser** (static site, no backend) | Easiest to build and ship, with no installers or code signing, and it works on every OS. With no server, files never leave the user's machine. That makes it private and free to host. You can wrap it as a desktop app later with Tauri without rewriting anything. |
| Audience | Hobbyists | A step-by-step wizard with a few settings and defaults that work. Advanced settings stay hidden behind an "Advanced" toggle. |
| Mold types in v1 | 1) Silicone box mold (stepping stone) 2) **Silicone glove + rigid shell in 2 or 3 parts** (main goal): glove and shell are split along the same parting surfaces | The box mold uses about 70% of the same code (import, base plate, keys, export) and gets a usable release out early. The multi-part glove needs the hard geometry (surface offset, an undercut fill for each part, parting dams). |
| Business | Free and open source (MIT), no accounts, no limits, no watermark | Hosted for free on GitHub Pages or Cloudflare Pages. |

## 2. Tech stack

- **Vite + React + TypeScript**
- **three.js + @react-three/fiber + drei**: viewer, orbit controls, transform gizmo
- **manifold-3d** (WebAssembly, Apache-2.0): Boolean operations, plane splits, volumes, a guaranteed watertight (manifold) result, and `levelSet` meshing
- **three-mesh-bvh**: fast raycasting for voxelizing and checking thickness
- **Web Worker + Comlink**: all geometry runs off the main thread
- **Zustand**: app state. **fflate**: ZIP export. **Vitest**: tests. **Playwright**: a few end-to-end tests
- Loaders: three.js STLLoader and OBJLoader, plus a 3MF loader. Exporters: STL (binary) and 3MF
- Optional PWA, so the app works offline

## 3. User flow (wizard)

1. **Import**: drag and drop STL, OBJ or 3MF, or pick an example model. The app guesses the units (if the model is under 5 units across, it asks "inches or meters?"), repairs the mesh, and shows a health report.
2. **Orient**: "click the face that should sit on the base" (lay flat), a rotate gizmo, and size in mm (uniform scale), with an optional shrink compensation of +x%.
3. **Choose mold**: two cards, *Box mold* and *Glove + Shell*, each with a picture and a one-line "best for…".
4. **Parts** (glove mold only): choose **2 or 3 parts**. The app suggests a parting layout, and you can adjust it in a top-down view by dragging the axis and the parting lines. Glove undercuts show up live as an amber heatmap.
5. **Tune**: about 5 sliders with good defaults, plus an "Advanced" section. The preview is quick (low resolution) and updates about 300 ms after you stop moving a slider.
6. **Preview**: an exploded view of the parts, a cross-section slider, warnings for thin areas, silicone volume **for each pour**, and plastic volume and cost.
7. **Download**: the ZIP holds the parts as STL or 3MF, a `README.txt` with print settings and step-by-step casting instructions, and `project.json` so you can reopen the design later.

Projects are autosaved to IndexedDB, so a page refresh loses nothing.

## 4. Architecture

```
UI (React) ──params──▶ Geometry Worker (manifold-3d wasm)
   ▲                         │
   └──── meshes + report ◀───┘
```

- **The pipeline is a pure function**: `(masterMesh, transform, moldType, params, quality) → { parts[], report }`. That makes it testable, cacheable and repeatable.
- **Results are cached by stage**: repaired master, transformed master, distance field, cavity and parts are each cached by a hash of their inputs. When you move a slider, only the stages after it run again (for example, changing the key size doesn't recompute the distance field).
- **Two quality levels**: *preview* (coarse voxels, roughly 1 s) and *export* (fine voxels, a few seconds, with a progress bar).
- Folder layout: `src/ui`, `src/viewer`, `src/geometry/{io,repair,sdf,molds,features,validate}`, `src/worker`, `test/models`.

## 5. Geometry pipeline

### 5.1 Shared steps (both mold types)
1. **Load and repair**: merge vertices that are closer than ε, remove degenerate and duplicate triangles, fix normals, then `Manifold.ofMesh`. If that fails, fall back to *voxel remeshing* (voxelize, then rebuild the surface with a level set). This always gives a closed mesh, at the cost of a little detail, and the user is told about it. Very large meshes (over 500k triangles) are simplified first.
2. **Transform**: rotate, scale and apply shrink compensation. Put the base at z = 0 and center the model in X and Y.
3. **Cast opening**: "open base" if the master has a flat bottom, otherwise a sprue with a pour cup, a runner if needed, and automatic cast vents. All of these are rods joined to the master (see 5.5).
4. **Base plate**: a flat plate with a socket (or a glue-down outline) that locates the master. It has a groove or tongue around the edge that the walls or shell slot into, and a lip for sealing with hot glue.
5. **Validate and report**: check that every part is watertight (manifold status), check thickness (see 5.4), and calculate volumes with `manifold.volume()`. Silicone volume = cavity volume − master volume. Then convert to grams and cost using density and price presets per material.
6. **Export**: one file per part, laid out ready to print (flat face down), zipped together with the README.

### 5.2 Mold type A: silicone box mold
- Housing = bounding box (or cylinder) of the master + silicone thickness `t` on each side, + `t_top` on top.
- Walls: four printed walls, or two L-shaped halves, with dovetail or pin keys and screw tabs or printed clips. They sit in the base plate's groove.
- Silicone volume = inner housing volume − master volume.
- Afterwards the user cuts the silicone block open with a scalpel (the README explains how to make a zig-zag cut).

### 5.3 Mold type B: multi-part silicone glove + rigid shell (the core)

**What you get.** A silicone glove of roughly even thickness (`t` ≈ 5–8 mm) that fits closely around the master and is split into **N = 2 or 3 separate silicone pieces**. A rigid printed shell, also split into **N pieces**, holds the glove pieces in place. Silicone piece *i* is poured inside shell piece *i*. Glove and shell use the **same parting surfaces**, so every shell piece holds exactly one glove piece. Everything stands on a shared base plate, and the open bottom of the glove is where you pour the cast later.

Why use several pieces: with separate glove pieces you don't have to cut the silicone, the glove comes off complex or fragile masters without being stretched, and the pieces always go back together in exactly the same place.

#### 5.3.1 Parting layout ("sectors")
- The parting surfaces are **vertical half-planes that all start from a vertical axis** through the master, seen from above like slices of a pie:
  - **2 parts**: one plane through the axis, giving two 180° sectors.
  - **3 parts**: three half-planes, 120° apart by default, giving three sectors.
- Each sector *i* has a **pull direction** `d_i` (its bisector, pointing outward). A sector must be **≤ 180°**. That guarantees each shell piece can slide out along `d_i` without catching on its neighbours.
- **Automatic layout**: the app tries rotations (every 10°), axis positions (a small grid around the centroid) and, for 3 parts, sector angles within ±20°. It scores each one on two things:
  - the extra silicone the shell undercut fill needs (5.3.3);
  - how much each glove piece would have to stretch to come off the master (5.3.4).

  It picks the layout with the lowest score.
- **Manual override**: in a top-down view, drag the axis point and the parting lines. The preview updates as you drag.
- Later: a horizontal "cap" part for models that need a top piece.

#### 5.3.2 Distance field and glove outer surface
Same as before. Voxelize the master (voxel size `h` = longest side / 160 for preview, / 320 for export, kept between 0.3 and 1.0 mm), fill the inside by casting a ray along each Z column, then run a Euclidean distance transform. `G = { p : dist(p) ≤ t }`, lightly smoothed.

#### 5.3.3 Shell undercut fill, per sector
The silicone pieces are flexible, but each **rigid shell piece** has to slide off its glove piece along `d_i`. A shell point *p* in sector *i* would hit the glove if there is any glove point further out along `d_i`. So the cavity of sector *i* is **G swept inward along −d_i, clipped to sector i**.

How it's done: for each sector, resample the grid in a frame turned so that `d_i` points along +X. In each row along X, mark as cavity every voxel from the sector boundary up to the farthest G voxel. Then resample back. One function, `directionalFill(grid, d, sectorMask)`, does this for 2 or 3 sectors alike. The fill also runs downward, so each piece lifts cleanly off the base plate.

The cavity of the whole mold, `C`, is the union of the sector cavities. Mesh it with `Manifold.levelSet` (fallback: marching cubes + `Manifold.ofMesh`).

#### 5.3.4 Glove pieces: check that they will come off
The parting surfaces cut the glove region `C − master` into N pieces. For each piece, measure how much of its master contact surface faces away from `d_i` (`dot(n, d_i) < 0`, weighted by area and depth). Show these undercuts in the viewer in amber, labelled "this piece will have to stretch here". If they're severe, suggest switching from 2 to 3 parts or moving the parting lines. Silicone tolerates moderate undercuts, so this is a warning, not an error.

#### 5.3.5 Shell pieces
- Shell body: either *contoured* (`offset(C, w)` through the distance field, with a flattened bottom) or *box*. Then `shell = outer − C`.
- Cut it with each sector's wedge (an intersection with a prism built from the two half-planes) → N shell pieces.
- **Flanges** along every parting half-plane. A 3-part shell has three flange pairs that meet at the central axis. They're fastened with printed clips or M3/M4 bolts with nut traps, every ~40 mm.
- **Shell keys** on the flanges: cones and sockets with 0.25 mm clearance.
- **Glove-to-shell registration bumps** on each sector's cavity wall, so each glove piece sits back in exactly the same place in its shell piece.
- **Tongue at the bottom of each piece** to fit the base plate groove.
- **Separately for each sector**: a pour funnel and shell vents (5.5.4). Each glove piece gets its own pour.
- All alignment features follow the rules in 5.5.5.

#### 5.3.6 Glove-to-glove keys and parting dams (how the pieces are poured one after another)
The glove pieces are poured **one at a time**, so each new piece forms against the one before it. To do that, the app generates **parting dams**: thin printed plates (about 2–3 mm) that seal off one sector's cavity on a parting surface while a neighbouring sector is being poured.

- **Dam shape**: the part of the parting half-plane that lies between the master surface and the cavity wall, made slightly thicker toward the sector that isn't being poured. Around the master the edge gets a 0.3 mm clearance, sealed with clay or hot glue. The dam's outer edge has a lip that clamps between the shell flanges, so no extra fasteners are needed.
- **Glove keys**: the dam face that touches the silicone has hemispherical bumps (Ø 5–6 mm, every ~20 mm). They leave sockets in the first piece. The next piece is poured straight against the first, so it fills those sockets and becomes the matching keys.
- **Pour sequence** (2 parts): assemble shell A + shell B + a dam on the A|B plane → pour A → cure → remove the dam and brush mold release on A's parting face → pour B.
- **Pour sequence** (3 parts): pour A with dams on A|B and A|C → then B with a dam on B|C (A's faces covered in release) → then C.
- **Alternative** if dams leak on difficult masters: a "filler" option prints the glove volume of the sectors not yet poured as solid blocks. This uses more plastic but seals better.

#### 5.3.7 Outputs and report
- Parts: N shell pieces, the dams (1 for 2 parts, 3 for 3 parts), the base plate, and printed clips if chosen.
- Report: **silicone volume and weight for each pour** (so the user mixes the right amount each time), the extra volume from the undercut fill, the glove-piece undercut warnings, and the plastic volume for each part.
- The README gives a numbered pour sequence with a picture of each step (rendered from the 3D scene at export time).

Workflow after printing: glue the master to the base plate → assemble the shell and dam(s), then seal → pour piece A → cure → remove dam, apply release → pour B (→ C) → take everything apart. To cast: put the glove pieces back in the shell, clamp, turn it over and pour through the open bottom.

### 5.4 Thickness check
Sample points on the inside of every part and cast a ray inward along −normal with BVH. Any distance under the threshold (shell < 1.6 mm, glove < 3 mm) colors those vertices amber in the viewer and adds a warning to the report.

### 5.5 Design features: channels and alignment

A glove mold is poured **twice**, and each pour needs its own way in for the liquid and its own way out for the air:

| Pour | Liquid | Into | Orientation | Way in | Air out |
|---|---|---|---|---|---|
| **1. Making the mold** | silicone | gap between shell and master | upright (base plate down) | **pour funnel** in the shell | **shell vents** |
| **2. Casting** | resin / wax / plaster / concrete | the glove's cavity | **turned over** (base opening up) | **sprue + runner + gate** through the glove | **cast vents** through the glove |

Coordinates: in mold orientation the master stands on the base plate at z = 0, with Z pointing up. In casting orientation everything is turned over, so "up" for the cast means **−Z** in mold coordinates.

#### 5.5.1 Key idea: cast channels are rods added to the master
The sprue, runner and cast vents are **solid rods joined to the master before the glove is generated** (`masterPlus = master ∪ rods`). The silicone then forms around them and leaves open channels in the glove, so no separate cutting step is needed. All the steps in 5.3 (distance field, sectors, undercut fill, dams) automatically work on `masterPlus`. Every rod ends on the base plate (z = 0), so every channel opens at the bottom of the glove. That bottom becomes the top when the mold is turned over for casting.

The rods are also cut out of the base plate as matching holes or sockets, so they print as part of the plate and line up exactly:
- **Option "printed rods"** (default): the rods are printed as part of the base plate, and the master is glued onto them.
- **Option "own rods"**: holes in the base plate for standard rods (Ø 3 mm skewers, Ø 6 mm dowels).

#### 5.5.2 Sprue, runner, gate (way in for the cast)
- **Mode "open base"** (default when the master has a flat bottom ≥ 15 × 15 mm): no sprue. The bottom face of the master *is* the opening, and you pour straight in.
- **Mode "sprue"** (default otherwise, or for small or round bottoms; for example a sphere or a figurine standing on its toes):
  - **Gate**: where the channel meets the master. It's placed automatically at the master's lowest point (lowest z), because in casting orientation that's the highest point, so the cavity fills from the top. You can move it by clicking on the master. Gate Ø = 0.6 × the sprue Ø, so the cast part snaps off cleanly and leaves a small mark.
  - **Sprue**: a vertical cylinder (Ø 8 mm by default) from the gate straight down to z = 0, ending in a **pour cup** (a cone: Ø 20 mm at z = 0, 10 mm high). The cup holds extra liquid that keeps feeding the cast as it shrinks while curing.
  - **Runner**: needed only when the straight vertical path from the gate is blocked by the master itself (a ray along −Z from the gate hits the master again). The runner then goes horizontally from the gate along the projection of the surface normal until it's clear of the master's footprint (+ 3 mm), and the sprue continues down from there. Slope: 5° downward toward the sprue, so it doesn't trap air. Hidden in "Advanced", the user can switch to a straight runner they draw themselves.
- Check: the sprue's cross-section is at least the gate's cross-section, and the gate is at least 4 mm in diameter for resin (8 mm for plaster or concrete, which get presets).

#### 5.5.3 Cast vents (air out of the cast)
Air gets trapped at every **local highest point of the cavity in casting orientation**, which means every **local lowest point of the master in mold orientation** that isn't the gate. Examples: the underside of a mushroom cap, a chin, outstretched arms.

Detection (on the master mesh, after it's been oriented):
1. A vertex is a candidate if no neighbor within a radius r (2 mm) has lower z, *and* the surface around it faces down (average normal · (−Z) > 0.5).
2. Group candidates within 5 mm of each other and keep the lowest vertex of each group.
3. Skip points the gate or runner already covers (within 3 mm), and points that lie on the base face in "open base" mode.

Each vent is a **rod Ø 2 mm** (1.5–3) from the vent point straight down to z = 0. If the master is in the way, it's routed like a runner (horizontal, then down). Too many vents? Merge the ones whose rods would be within 4 mm of each other. Vents appear in the viewer as blue rods, and you can **add one or remove one by clicking**.

Test: after the vents are added, simulate air trapping (a flood fill on the casting-orientation voxel grid from the openings). It should find **no air pocket larger than 1 mm³**. Report any that remain: "air may be trapped here", with the spot highlighted.

#### 5.5.4 Silicone pour funnel and shell vents (making the mold)
Each shell piece *i* (one per sector) gets its own funnel and vents, because each glove piece is poured on its own:
- **Funnel**: a cone through the shell wall at the highest point of the sector's cavity (Ø 15 mm at the top narrowing to 8 mm at the cavity, which is ≥ 10 mm above the cavity). If that point is on a flange or on the parting plane, the funnel moves 5 mm into the sector.
- **Shell vents**: Ø 3 mm holes through the shell at every local highest point of the sector's cavity `C_i` (the same method as 5.5.3, but looking for local maxima on the voxel surface of the cavity). They also go at the top of the dam edges, where air collects against the dam. Each vent ends in a short tube (5 mm high) so that the silicone rising in it shows the area has filled.
- The silicone is poured slowly into the funnel until it comes out of every vent (the README explains this).

#### 5.5.5 Alignment between the parts
Five interfaces each need their own way of lining up. All use the same **clearance setting** (default 0.25 mm per side, calibrated with a printable test piece):

| Interface | Feature | Shape and size | Placement rule |
|---|---|---|---|
| **Shell ↔ shell** (flanges) | Cone pin + matching socket | Cone with a 60° tip (centers itself, prints without supports when the flange face is up), Ø 6 mm base, 4 mm high; socket = cone + clearance, 0.5 mm deeper | Along the middle of each flange, ≥ 3 per flange pair (2 at the ends, 10 mm from the corners, plus 1 every 50 mm), kept ≥ 8 mm from bolt and clip holes. On a flange pair, pins all go on the piece with the lower index, so the parts are never confused |
| **Shell ↔ base plate** | Tongue + groove, plus one asymmetric notch | Tongue 3 mm wide × 3 mm high around the bottom edge of the shell. The notch (a wider tongue section) only fits one way | Continuous around the outline; the notch at the shell piece A's midpoint |
| **Glove ↔ glove** (silicone parting faces) | Hemispherical keys from the dam bumps (5.3.6) + a **seal ridge** | Keys Ø 5 mm. Ridge: a triangle 1.5 mm high and 2 mm wide, 3 mm from the master all the way round, to stop thin silicone films ("flash") from forming at the seam | Keys on the midline of the dam's ring, every 20 mm, ≥ 2 per face, ≥ 2 mm from both edges. If the ring is narrower than 8 mm, no keys, only the ridge; a warning says to make the silicone thicker |
| **Glove ↔ shell** | Registration bumps on the inside of the shell | Hemispheres Ø 6 mm (dimples in the outer surface of the glove) | 2–4 per sector, on the flattest parts of the cavity wall (lowest curvature), ≥ 10 mm from flanges and vents. Only on wall areas whose inward normal n satisfies n·d_i < −0.7 (the wall faces the pull direction), so each bump pulls straight out of its dimple when the shell piece slides off; bumps on side walls would lock the glove |
| **Master ↔ base plate** | Location socket (or the printed rods, 5.5.1) | Outline of the master's base face, 1 mm deep + clearance; or the rod sockets | Under the base face / at each rod |

**Box mold (5.2)**: walls ↔ walls use the same cone pins (on the overlapping tabs at the corners), and walls ↔ base use the same tongue and groove.

Test (automatic, for every mold): for each interface, put the mating parts together in their assembled position and check (a) there is no overlap, using a manifold intersection with a volume < 0.01 mm³, and (b) the gap is within clearance ± 0.05 mm, measured at the key centers.

## 6. Default settings (hobbyist presets)

| Setting | Default | Range (Advanced) |
|---|---|---|
| Number of parts | 2 (3 suggested automatically if 2 leaves severe glove undercuts) | 2 / 3 |
| Parting layout | Auto | auto / manual (axis + angles) |
| Glove-to-glove keys | Ø 5 mm every 20 mm | Ø 3–10, spacing 10–40 |
| Parting dam thickness | 2.5 mm | 1.6–5 |
| Dam clearance at master | 0.3 mm | 0.1–1.0 |
| Glove thickness `t` | 6 mm | 3–15 |
| Shell wall `w` | 3 mm | 1.6–8 |
| Flange width | 10 mm | 6–20 |
| Fasteners | Printed clips | clips / M3 bolts / M4 bolts / none |
| Key clearance | 0.25 mm | 0.1–0.6 |
| Silicone funnel Ø | 15 mm | 8–30 |
| Shell vents | Auto, Ø 3 mm | auto / off, Ø 2–5 |
| Cast opening | Auto (open base if flat bottom, otherwise sprue) | open base / sprue |
| Sprue Ø / pour cup Ø | 8 / 20 mm | 4–15 / 12–40 |
| Cast vents | Auto, Ø 2 mm, click to add or remove | Ø 1.5–3 |
| Rods | Printed on the base plate | printed / own rods (3 mm, 6 mm) |
| Seal ridge on glove seams | On | on / off |
| Shell style | Contoured | contoured / box |
| Shrink compensation | 0 % | 0–5 % (presets: wax 1.5 %, resin 0.5 %) |
| Box mold silicone thickness | 10 mm | 5–30 |

Material presets (density, price per kg, editable): platinum silicone, tin silicone, PLA, PETG.

## 7. Milestones

Times assume one developer working full time. Double them if you work part time.

| # | Milestone | Deliverables | Done when | Est. |
|---|---|---|---|---|
| M0 | Foundations | Repo, Vite/React/TS, CI (lint, test, build), auto-deploy to GitHub Pages, manifold-3d wasm loaded in a worker, a set of test models (cube, sphere, bunny, a figurine, a broken STL, a model with an undercut) | A cube is subtracted from a sphere inside the worker and shown in the viewer | 1 wk |
| M1 | Import, view, orient | Loaders, repair and health report, lay-flat by clicking a face, gizmo, scale and units, IndexedDB autosave | Every model in the test set loads, gets repaired and ends up manifold | 2 wk |
| M2 | **Box mold → release v0.1** | Box and cylinder housing, base plate, **cast channels (5.5.1–5.5.3: sprue, runner, gate, cast vents, air-trap check)**, alignment pins and tongue and groove (5.5.5), clips, volume calculator, ZIP export with README | A printed and cast test mold succeeds in real life | 2 wk |
| M3 | Glove geometry core | Voxelizer, EDT, level-set cavity, sector model (2/3 parts), `directionalFill` for each sector, glove-piece undercut analysis, automatic layout search, volume for each pour | Cavity is watertight for the whole test set with both 2 and 3 parts; preview < 2 s and export < 20 s for a 150 mm model on a mid-range laptop | 4 wk |
| M4 | Multi-part shell | Contoured and box shell, wedge split into N pieces, flanges meeting at the central axis, shell keys, clips or bolts, registration bumps, seal ridge, a silicone funnel and shell vents for each sector (5.5.4), shell-to-base interface, manual layout editor (top view) | All parts are manifold and assemble without collisions (automatic test: each part slides out along `d_i` without hitting anything) | 3 wk |
| M5a | **Parting dams and pour sequence → release v0.2** | Dam generation with glove-key bumps, flange-clamped lip, a "filler" alternative, numbered pour sequence with rendered pictures in the README | A real multi-pour cycle works with 2 parts on 2 models and with 3 parts on 1 model: print → pour A → pour B (→ C) → demold → cast | 2 wk |
| M5b | Usability polish | Thickness heatmap, cross-section view, exploded view, material presets, illustrated instructions per mold, error messages that say what to do, PWA offline, cutting the export to one slider click | 5 people who haven't used it before finish a mold without help | 2 wk |
| M6 | Launch v1.0 | Landing page, example gallery (CC0 models), docs, CONTRIBUTING, issue templates, privacy statement ("your files never leave your browser") | Public release | 1 wk |

**Total: about 17 weeks full time.** The riskiest part is M3 and M4. Build a throwaway prototype of the voxel → distance field → level-set pipeline in week 1 or 2, before polishing the interface.

## 8. Testing

- **Unit tests**: volume of known shapes (cube and sphere within 1 %), keys fit within the set clearance (5.5.5 test), no trapped air in casting orientation after vents are added (5.5.3), every shell vent sits at a local highest point, the undercut fill leaves no overhang (check each row of the grid), and every output part `isManifold`.
- **Golden tests**: run the whole pipeline on the test models and compare part counts, volumes (±2 %) and bounding boxes to stored snapshots.
- **Performance budget in CI**: fail the build if the time to generate a preview gets more than 30 % worse.
- **Real-world tests**: print and cast at least at M2 and M4. Tune default clearances against real printers, such as an FDM printer with a 0.4 mm nozzle.

## 9. Risks and how to reduce them

| Risk | How to reduce it |
|---|---|
| Distance fields take too much memory on big or detailed models | Set a cap on voxel count (about 20M), size voxels automatically, and later build only a thin band around the surface |
| Broken STLs that can't be repaired | Voxel-remeshing fallback, with a clear message and a link to a repair guide |
| `levelSet` is slow because the callback runs in JS | Fall back to our own marching cubes plus `Manifold.ofMesh` |
| Glove gets very thick where undercuts are filled | Show the extra volume, suggest a different layout, or suggest 3 parts instead of 2 |
| Parting dams leak silicone where they meet the master | 0.3 mm clearance plus clay or hot glue (explained in the README), and the "filler" option as a fallback |
| Too many layout combinations to search for 3 parts | Search only at preview resolution with a coarse-to-fine approach; cache the distance field, because only the cheap directional fill changes per layout |
| Clearances that fit one printer but not another | Expose a clearance setting, and include a small printable test piece for fit |

## 10. Later (after v1)
- Rigid two-part mold (for wax, soap or resin) and tray molds. Most of the parts can be reused.
- 4 or more parts, a horizontal "cap" part, and parting surfaces that follow the model's outline instead of flat half-planes
- Engraved text and logos on the shell
- Translations (EN, IT, …), and a Tauri desktop build
- Photo-to-3D, using the user's own API key so the app stays free
