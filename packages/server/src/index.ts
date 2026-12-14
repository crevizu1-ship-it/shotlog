import { createServer } from "node:http";

// Bind host is configurable so the viewer can be reached over Tailscale.
// Default stays on localhost; set SHOTLOG_HOST=0.0.0.0 (or a Tailscale IP) for remote access.
const host = process.env.SHOTLOG_HOST ?? "127.0.0.1";
const port = Number(process.env.SHOTLOG_PORT ?? 7420);

const server = createServer((req, res) => {
  if (req.url === "/api/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, name: "shotlog" }));
    return;
  }
  res.writeHead(404).end();
});

server.listen(port, host, () => {
  console.log(`shotlog server on http://${host}:${port}`);
});
