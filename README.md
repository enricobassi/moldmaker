# MoldMaker

Free, open-source web app that turns a 3D model into printable mold parts:
a **multi-part (2–3) silicone glove with a rigid 3D-printed shell**, plus a simple silicone box mold.
Everything runs in your browser. Your files never leave your computer.

> Status: **M2 box mold + M3 glove (in progress, not yet tested in a real print).** Load STL/OBJ/3MF, automatic
> repair, lay-flat on whole flat faces, then a box or cylinder silicone mold. Default is a **two-part
> mold**: the model is split at the parting line and each half is printed flat on a thin insert with
> half of the pour channel and vents. Glued back to back, the inserts stand upright in the box and both
> silicone halves are poured at once; a step on three sides lines them up.
> In step 2, "Find the best split" searches pull directions and parting heights for the fewest
> undercuts, turns the model so the parting plane is horizontal and shows any remaining undercuts in red.
> **Glove + shell** (M3, first version): the same split model on inserts, wrapped in a silicone glove of even
> thickness inside a two-part ribbed shell (prints on its flat back without supports), bolted through the
> flanges, with conical silicone funnels, vents, a step around the parting faces and T-pins that hold the
> glove in its shell; both glove halves are poured at once. In step 2 you can turn the model about the parting
> plane and move the plane, with a live undercut map.
> A one-piece (cut open) mold is also available. Includes an air-trap check, pins, tongue and groove,
> clips, silicone and plastic estimates, and a ZIP with STL files and step-by-step instructions.
> See [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md) for the roadmap.

## Develop

```sh
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (Vitest, Node)
npm run typecheck
npm run build      # static site in dist/
npm run models     # regenerate procedural test models in test/models/
```

## Layout

```
src/geometry/   pure geometry code: manifold loader, repair, placement, units, STL, io/ (file loaders)
src/store/      app state (zustand) and IndexedDB autosave
src/ui/         wizard panels
src/worker/     Web Worker exposing the geometry API via Comlink, and its client
src/viewer/     three.js / React Three Fiber viewer (Z up, millimetres)
test/           Vitest tests + test/models/ test meshes
.github/        CI (typecheck, test, build) and GitHub Pages deploy
```

## Deploy

Push to `main` on GitHub and enable **Settings → Pages → Source: GitHub Actions**.
The build uses a relative base path, so it works at `https://<user>.github.io/<repo>/`.

## License

MIT. Uses [manifold-3d](https://github.com/elalish/manifold) (Apache-2.0) and three.js (MIT).
