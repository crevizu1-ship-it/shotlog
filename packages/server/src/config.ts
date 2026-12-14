import path from "node:path";

export interface Config {
  /** Absolute path of the project folder being logged. */
  project: string;
  /** <project>/.shotlog */
  dataDir: string;
  host: string;
  port: number;
}

/** Project path: first non-flag CLI arg, then SHOTLOG_PROJECT, then cwd. */
export function loadConfig(argv: string[] = process.argv.slice(2)): Config {
  const arg = argv.find((a) => !a.startsWith("-"));
  const project = path.resolve(arg ?? process.env.SHOTLOG_PROJECT ?? process.cwd());
  return {
    project,
    dataDir: path.join(project, ".shotlog"),
    host: process.env.SHOTLOG_HOST ?? "127.0.0.1",
    port: Number(process.env.SHOTLOG_PORT ?? 7420),
  };
}

export function dataPaths(cfg: Pick<Config, "dataDir">) {
  const inbox = path.join(cfg.dataDir, "inbox");
  return {
    db: path.join(cfg.dataDir, "shotlog.db"),
    thumbs: path.join(cfg.dataDir, "thumbs"),
    inbox,
    processed: path.join(inbox, "processed"),
    failed: path.join(inbox, "failed"),
  };
}
