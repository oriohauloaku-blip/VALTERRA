// Canonical plan catalog.
//
// The browser mirrors this in window.VALTERRA_PLANS (public/js/main.js). The
// server keeps its own copy so a plan-migration request can never set a rate
// the platform does not actually offer — the client is not trusted for that.

export const PLAN_CATALOG = [
  { key: 'bronze', name: 'Bronze Plan (10% Daily)', rate: 0.10, min: 500, max: 1999 },
  { key: 'silver', name: 'Silver Plan (15% Daily)', rate: 0.15, min: 2000, max: 4999 },
  { key: 'gold', name: 'Gold Plan (18% Daily)', rate: 0.18, min: 5000, max: 9999 },
  { key: 'diamond', name: 'Diamond Plan (20% Daily)', rate: 0.20, min: 10000, max: 1000000 }
];

const norm = (v) => String(v || '').trim().toLowerCase();

/**
 * Resolve a plan from a name, tier label or key. Accepts the full label
 * ("Silver Plan (15% Daily)"), the short form ("Silver Plan") and the bare key
 * ("silver") so a migration request works whichever the client sends.
 * Returns null for anything the platform does not offer.
 */
export function resolvePlan(value) {
  const wanted = norm(value);
  if (!wanted) return null;
  return (
    PLAN_CATALOG.find((p) => norm(p.name) === wanted) ||
    PLAN_CATALOG.find((p) => norm(p.key) === wanted) ||
    PLAN_CATALOG.find((p) => norm(p.name).startsWith(wanted)) ||
    null
  );
}

/** True when two plan labels name the same plan. */
export function isSamePlan(a, b) {
  const pa = resolvePlan(a);
  const pb = resolvePlan(b);
  if (pa && pb) return pa.key === pb.key;
  return norm(a) === norm(b);
}
