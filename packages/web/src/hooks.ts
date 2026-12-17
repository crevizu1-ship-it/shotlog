import { useCallback, useEffect, useRef, useState } from "react";
import { PROJECT } from "./api";

// Each project keeps its own view settings (older settings without a project still load).
const own = (key: string) => (PROJECT ? `shotlog.${PROJECT}.${key}` : `shotlog.${key}`);

/** useState that survives reloads (view preferences). */
export function usePersisted<T>(key: string, fallback: T): [T, (v: T | ((p: T) => T)) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const s = localStorage.getItem(own(key)) ?? localStorage.getItem(`shotlog.${key}`);
      return s == null ? fallback : (JSON.parse(s) as T);
    } catch {
      return fallback;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(own(key), JSON.stringify(v));
    } catch {}
  }, [key, v]);
  return [v, setV];
}

/** Load data now, every `ms`, and on demand (returns reload). */
export function usePoll<T>(load: () => Promise<T>, deps: unknown[], ms = 4000): [T | null, string | null, () => void] {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(() => {
    loadRef
      .current()
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    reload();
    const t = setInterval(reload, ms);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return [data, error, reload];
}
