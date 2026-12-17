import { useEffect, useState } from "react";
import { api, openProject, PROJECT, type ProjectEntry } from "../api";

/** Project name in the header; a menu lists every project the viewer knows and switches to it. */
export function ProjectPicker({ current }: { current: string }) {
  const [list, setList] = useState<ProjectEntry[]>([]);
  const [me, setMe] = useState<string | null>(PROJECT);
  useEffect(() => {
    api.projects().then(
      (r) => {
        setList(r.projects);
        const key = PROJECT && r.projects.some((p) => p.key === PROJECT) ? PROJECT : r.default;
        setMe(key);
        localStorage.setItem("shotlog.project", key);
      },
      () => setList([]),
    );
  }, []);
  if (list.length < 2) return <span className="project-name">{current}</span>;
  return (
    <label className="project-pick" title="프로젝트 바꾸기">
      <span className="sr-only">프로젝트</span>
      <select value={me ?? ""} onChange={(e) => openProject(e.target.value)}>
        {list.map((p) => (
          <option key={p.key} value={p.key} title={p.folder}>
            {p.name} — {p.folder}
          </option>
        ))}
      </select>
    </label>
  );
}
