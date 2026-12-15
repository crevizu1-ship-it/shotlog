// Bundle the MCP server and viewer into plugin/ so the installed plugin runs
// with no npm install: plugin/mcp.mjs, plugin/server.mjs, plugin/web/.
// Needs Node >= 22.5 (node:sqlite). sharp stays optional (no thumbnails
// without it); ffmpeg is used if it is on PATH.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "plugin");
const web = path.join(root, "packages/web/dist");
if (!fs.existsSync(path.join(web, "index.html"))) {
  console.error("build the web viewer first: npm run build -w @shotlog/web");
  process.exit(1);
}
fs.rmSync(out, { recursive: true, force: true });
const common = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["sharp"],
  legalComments: "none",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: "warning",
};
await build({ ...common, entryPoints: [path.join(root, "packages/server/src/mcp.ts")], outfile: path.join(out, "mcp.mjs") });
await build({ ...common, entryPoints: [path.join(root, "packages/server/src/index.ts")], outfile: path.join(out, "server.mjs") });
fs.cpSync(web, path.join(out, "web"), { recursive: true });
const size = (f) => `${(fs.statSync(path.join(out, f)).size / 1024).toFixed(0)} KB`;
console.log(`plugin/ bundled: mcp.mjs ${size("mcp.mjs")}, server.mjs ${size("server.mjs")}, web/`);
