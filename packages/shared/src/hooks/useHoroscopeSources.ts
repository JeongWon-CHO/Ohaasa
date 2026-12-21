import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { isBroadcastSource } from "../lib/broadcastHoroscopes";
import { sourceLabel } from "../lib/horoscopePresentation";

type Source = { source: string; source_label: string; show_in_picker: boolean };
let cached: Source[] = [];
let loadedAt = 0;
let pending: Promise<Source[]> | undefined;

async function load() {
  const { data, error } = await supabase
    .from("horoscope_sources")
    .select("source,source_label,show_in_picker")
    .eq("enabled", true)
    .order("sort_order");
  if (error) throw error;
  cached = (data ?? []).filter((row) => isBroadcastSource(row.source));
  loadedAt = Date.now();
  return cached;
}

export function useHoroscopeSources(enabled: boolean) {
  const [sources, setSources] = useState(cached);
  const [loaded, setLoaded] = useState(loadedAt > 0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const request =
      Date.now() - loadedAt < 60_000
        ? Promise.resolve(cached)
        : (pending ??= load().finally(() => {
            pending = undefined;
          }));
    request
      .then((rows) => {
        if (active) {
          setLoaded(true);
          setSources(rows);
          setFailed(false);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [enabled]);
  return {
    sources: sources.filter((row) => row.show_in_picker),
    labelFor: (id: string) =>
      sourceLabel(sources.find((row) => row.source === id)),
    failed,
    loaded,
  };
}
