import type { ManifoldToplevel } from 'manifold-3d/manifold';

/**
 * Scoped memory management for manifold-3d (WASM objects are not garbage
 * collected). Inside `withGc`, every Manifold/CrossSection returned by the
 * library is recorded and deleted when the scope ends. Convert results to
 * plain meshes before leaving the scope.
 */

const manifoldStatic = ['cube', 'cylinder', 'sphere', 'tetrahedron', 'extrude', 'revolve', 'compose', 'union', 'difference', 'intersection', 'levelSet', 'ofMesh', 'hull'];
const manifoldMember = ['add', 'subtract', 'intersect', 'decompose', 'warp', 'transform', 'translate', 'rotate', 'scale', 'mirror', 'simplify', 'trimByPlane', 'split', 'splitByPlane', 'slice', 'project', 'hull', 'minkowskiSum'];
const csStatic = ['square', 'circle', 'union', 'difference', 'intersection', 'compose', 'ofPolygons', 'hull'];
const csMember = ['add', 'subtract', 'intersect', 'rectClip', 'decompose', 'transform', 'translate', 'rotate', 'scale', 'mirror', 'simplify', 'offset', 'hull', 'extrude', 'revolve'];

let registry: { delete(): void }[] | null = null;
const patched = new WeakSet<object>();

function track(result: unknown) {
  if (!registry || !result) return;
  if (Array.isArray(result)) for (const r of result) track(r);
  else if (typeof (result as { delete?: unknown }).delete === 'function') registry.push(result as { delete(): void });
}

function wrap(target: Record<string, unknown>, names: string[]) {
  for (const n of names) {
    const fn = target[n];
    if (typeof fn !== 'function') continue;
    target[n] = function (this: unknown, ...args: unknown[]) {
      const r = (fn as (...a: unknown[]) => unknown).apply(this, args);
      track(r);
      return r;
    };
  }
}

function patch(wasm: ManifoldToplevel) {
  if (patched.has(wasm)) return;
  patched.add(wasm);
  const M = wasm.Manifold as unknown as Record<string, unknown> & { prototype: Record<string, unknown> };
  const C = wasm.CrossSection as unknown as Record<string, unknown> & { prototype: Record<string, unknown> };
  wrap(M, manifoldStatic);
  wrap(M.prototype, manifoldMember);
  wrap(C, csStatic);
  wrap(C.prototype, csMember);
}

export function withGc<T>(wasm: ManifoldToplevel, fn: () => T): T {
  patch(wasm);
  const outer = registry;
  const mine: { delete(): void }[] = [];
  registry = mine;
  try {
    return fn();
  } finally {
    registry = outer;
    for (const o of mine) {
      try { o.delete(); } catch { /* already deleted */ }
    }
  }
}
