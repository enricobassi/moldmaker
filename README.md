# MoldMaker

Free, open-source web app that turns a 3D model into printable mold parts:
a **multi-part (2–3) silicone glove with a rigid 3D-printed shell**, plus a simple silicone box mold.
Everything runs in your browser. Your files never leave your computer.

> Status: **M0 – foundations.** The geometry engine (manifold-3d, WebAssembly) runs in a Web Worker
> and the viewer shows its output. See [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md) for the roadmap.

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
src/geometry/   pure geometry code (no DOM): manifold loader, mesh conversion, STL, pipelines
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
