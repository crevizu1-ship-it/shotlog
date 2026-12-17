import fs from "node:fs";
import { loadConfig } from "./config.js";
import { Hub } from "./hub.js";
import { createServer } from "./server.js";

// The viewer: one server for all projects. The folder on the command line is the one shown first.
const cfg = loadConfig();
if (!fs.existsSync(cfg.project)) {
  console.error(`[shotlog] project folder does not exist: ${cfg.project}`);
  process.exit(1);
}
const hub = new Hub(cfg.host, cfg.port);
hub.defaultKey = hub.add(cfg.project).key;
for (const extra of (process.env.SHOTLOG_ALSO ?? "").split("|").filter(Boolean)) {
  try {
    hub.add(extra);
  } catch {
    /* folder gone */
  }
}
hub.ctx(hub.defaultKey);
const server = createServer(hub);

server.listen(cfg.port, cfg.host, () => {
  console.log(`[shotlog] projects ${hub.projects().map((p) => p.name).join(", ")}`);
  console.log(`[shotlog] server   http://${cfg.host}:${cfg.port}`);
});

function shutdown() {
  hub.close();
  server.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
