import fs from "node:fs";
import { dataPaths, loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { backfillDurations, watchInbox } from "./ingest.js";
import { createServer } from "./server.js";

const cfg = loadConfig();
if (!fs.existsSync(cfg.project)) {
  console.error(`[shotlog] project folder does not exist: ${cfg.project}`);
  process.exit(1);
}
const paths = dataPaths(cfg);
for (const d of [paths.thumbs, paths.inbox, paths.processed, paths.failed]) fs.mkdirSync(d, { recursive: true });

const db = openDb(paths.db);
void backfillDurations(cfg, db);
const stopWatch = watchInbox(cfg, db);
const server = createServer(cfg, db);

server.listen(cfg.port, cfg.host, () => {
  console.log(`[shotlog] project ${cfg.project}`);
  console.log(`[shotlog] inbox   ${paths.inbox}`);
  console.log(`[shotlog] server  http://${cfg.host}:${cfg.port}`);
});

function shutdown() {
  stopWatch();
  server.close();
  db.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
