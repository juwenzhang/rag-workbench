/**
 * Production build.
 *
 * `tsc` cannot emit ESM without writing `.js` onto every relative import, and
 * Node's ESM resolver refuses extensionless specifiers. Bundling removes the
 * question entirely: imports are resolved at build time, so the source stays
 * idiomatic (`./db/pool`) and the output is a self-contained module.
 *
 * Everything in `dependencies` stays external — those are shipped in
 * node_modules and must not be duplicated into the bundle. `@rag/contracts` is
 * the one exception: it is our own source, so it is inlined and its `.js`
 * suffixes disappear with it.
 */
import { readFileSync, rmSync } from "node:fs";
import { build } from "esbuild";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const external = Object.keys(pkg.dependencies).filter((name) => name !== "@rag/contracts");

// The previous build was one file per module; anything left behind would ship to
// the container and look loadable while being stale.
rmSync(new URL("../dist", import.meta.url), { recursive: true, force: true });

await build({
  // Both processes ship from the same build; `outbase` keeps dist/server.js and
  // dist/worker/main.js where the start scripts and the Dockerfile expect them.
  entryPoints: ["src/server.ts", "src/worker/main.ts"],
  outbase: "src",
  outdir: "dist",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  external,
  // Keeps `import.meta.url` intact, which the migration folder and
  // `createRequire` in the parsers depend on.
  logLevel: "info",
});
