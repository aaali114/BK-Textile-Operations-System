// Every API route must have an access rule (lib/access.ts RULES). A route without one is refused by the
// guard (default deny), so this catches routes that would silently never work, and rules nobody meant to add.
import test from "node:test";
import assert from "node:assert/strict";
import { createApiRouter } from "../src/routes/index";
import { ruleFor } from "../src/lib/access";

// realistic values for parameters whose rule restricts them (e.g. a document file is xlsx or pdf)
const SAMPLE: Record<string, string> = { format: "pdf", kind: "order" };
const sample = (path: string) => path.replace(/:([A-Za-z]+)/g, (_m, name: string) => SAMPLE[name] ?? "x1");

type Layer = { route?: { path: string | string[]; methods: Record<string, boolean> }; handle?: { stack?: Layer[] } };

function routes(stack: Layer[], out: { method: string; path: string }[] = []) {
  for (const layer of stack) {
    if (layer.route) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      for (const p of paths) for (const m of Object.keys(layer.route.methods)) out.push({ method: m.toUpperCase(), path: p });
    } else if (layer.handle?.stack) {
      routes(layer.handle.stack, out);
    }
  }
  return out;
}

test("every API route has an access rule", () => {
  const router = createApiRouter() as unknown as { stack: Layer[] };
  const all = routes(router.stack);
  assert.ok(all.length > 50, `expected the full API, found ${all.length} routes`);
  const missing = all.filter((r) => !ruleFor(r.method, sample(r.path)));
  assert.deepEqual(missing, [], `routes without an access rule: ${missing.map((r) => `${r.method} ${r.path}`).join(", ")}`);
});

test("the only public route is the health check", () => {
  const router = createApiRouter() as unknown as { stack: Layer[] };
  const pub = routes(router.stack).filter((r) => {
    const rule = ruleFor(r.method, sample(r.path));
    return rule && "public" in rule;
  });
  assert.deepEqual(pub.map((r) => r.path), ["/healthz"]);
});
