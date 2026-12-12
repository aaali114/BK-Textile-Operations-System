// Backend unit tests: bundles test/*.test.ts with esbuild (the server's own build tool) and runs them with node --test.
// No database is used; DATABASE_URL only needs to be present because @workspace/db checks for it on import.
import { build } from "esbuild";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tests = readdirSync(here).filter((f) => f.endsWith(".test.ts"));
// next to the server's node_modules, so external packages (pdfkit, exceljs) resolve
const out = path.join(here, ".out");
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
try {
  await build({
    entryPoints: tests.map((t) => path.join(here, t)),
    outdir: out,
    bundle: true,
    platform: "node",
    format: "esm",
    outExtension: { ".js": ".mjs" },
    logLevel: "error",
    external: ["pdfkit", "exceljs", "node:test"],
    banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
  });
  const files = readdirSync(out).filter((f) => f.endsWith(".mjs")).map((f) => path.join(out, f));
  const r = spawnSync(process.execPath, ["--test", ...files], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? "postgres://unused@localhost:1/unused", NODE_ENV: "production" },
  });
  process.exitCode = r.status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
