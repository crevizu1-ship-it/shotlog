import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SERVER_DIR = path.resolve(import.meta.dirname, "..");

test("MCP is opt-in per project: unregistered calls write nothing, registered names work", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "shotlog-reg-"));
  const proj = path.join(base, "proj");
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, "a.png"), "x");
  fs.mkdirSync(path.join(base, "home", ".shotlog"), { recursive: true });
  const registry = path.join(base, "home", ".shotlog", "projects.json");
  const env = { ...(process.env as Record<string, string>), SHOTLOG_REGISTRY: registry };
  delete env.SHOTLOG_PROJECT;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--disable-warning=ExperimentalWarning", "--import", pathToFileURL(path.join(SERVER_DIR, "../../node_modules/tsx/dist/esm/index.mjs")).href, path.join(SERVER_DIR, "src/mcp.ts")],
    cwd: path.join(base, "home"), // only the registry's own .shotlog/: not activated
    env,
    stderr: "ignore",
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  type R = { content: { text: string }[]; isError?: boolean };
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as R;
  try {
    const desc = (await client.listTools()).tools.find((t) => t.name === "log_run")!.description!;
    assert.match(desc, /otherwise do not call/);

    const none = await call("list_cuts", {});
    assert.ok(!none.isError);
    assert.match(none.content[0].text, /not activated/);
    const named = await call("log_run", { provider: "manual", cut: "cut01", outputs: [{ path: "a.png" }], project: "nope" });
    assert.match(named.content[0].text, /not activated/);
    const byPath = await call("list_cuts", { project: proj });
    assert.match(byPath.content[0].text, /not activated/);
    assert.deepEqual(fs.readdirSync(path.join(base, "home", ".shotlog")), []);
    assert.equal(fs.existsSync(path.join(proj, ".shotlog")), false);

    const reg = JSON.parse((await call("register_project", { name: "my_video", folder: proj })).content[0].text);
    assert.equal(reg.name, "my_video");
    assert.ok(fs.existsSync(path.join(proj, ".shotlog")));
    const list = JSON.parse((await call("list_projects", {})).content[0].text);
    assert.deepEqual(Object.keys(list.projects), ["my_video"]);

    const logged = await call("log_run", { provider: "manual", cut: "cut01", outputs: [{ path: "a.png" }], project: "MY_VIDEO" });
    assert.ok(!logged.isError, logged.content[0].text);
    assert.deepEqual(JSON.parse(logged.content[0].text).takes, [1]);
    const cuts = JSON.parse((await call("list_cuts", { project: proj })).content[0].text);
    assert.equal(cuts.length, 1);
    const bad = await call("register_project", { name: "x", folder: path.join(base, "missing") });
    assert.equal(bad.isError, true);
  } finally {
    await client.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
