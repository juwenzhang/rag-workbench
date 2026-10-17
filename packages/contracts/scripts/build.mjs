/**
 * Bundle the shared contracts into a single ESM file.
 *
 * Types still come from `tsc --emitDeclarationOnly`; this only produces the JS.
 * Bundling is what lets the source import `./models` without an extension while
 * the published `dist/index.js` stays loadable by Node itself (not just by a
 * bundler).
 */
import { build } from "esbuild";

await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  // zod is a real dependency of this package: ship the import, not a copy.
  external: ["zod"],
  logLevel: "info",
});
