import "dotenv/config";
import { logRuntimeVersions } from "./runtime";

import { crawlAndSave, getTodayJST, isWeekendJST } from "../main";
import { collectWich } from "../wich/pipeline";
import { createAdminClient } from "../db/supabase";

export interface CrawlLambdaEvent {
  force?: boolean;
  dryRun?: boolean;
}

export interface CrawlLambdaResult {
  status: "saved" | "stale" | "partial";
  date: string;
  source: "ohaasa" | "gogo" | "mezamashi" | "wich";
  readyCount?: number;
}

/** Lambda에서는 process.exit를 사용하지 않고 상태 머신이 판별할 결과를 반환한다. */
export async function handler(
  event: CrawlLambdaEvent = {},
): Promise<CrawlLambdaResult> {
  logRuntimeVersions();
  const date = getTodayJST();
  const source = isWeekendJST(date) ? "gogo" : "ohaasa";
  const supabase = createAdminClient();
  const dryRun = event.dryRun === true;
  const [main, wich] = await Promise.allSettled([
    crawlAndSave(supabase, dryRun, event.force === true),
    collectWich(supabase, date, dryRun),
  ]);
  if (main.status === "rejected") console.warn("[crawl] main failed");
  console.info("[wich]", wich.status === "fulfilled" ? wich.value : "failed");
  // CloudWatch Embedded Metric Format, separate from the workflow result.
  if (!dryRun && (wich.status === "rejected" || wich.value === "stale")) {
    console.log(JSON.stringify({
      _aws: {
        Timestamp: Date.now(),
        CloudWatchMetrics: [{
          Namespace: "Ohaasa/Crawler",
          Dimensions: [["FunctionName"]],
          Metrics: [{ Name: "WichCollectionFailure", Unit: "Count" }],
        }],
      },
      FunctionName: process.env.AWS_LAMBDA_FUNCTION_NAME ?? "local",
      WichCollectionFailure: 1,
      reason: wich.status === "rejected" ? "failed" : "stale",
    }));
  }
  if (dryRun) {
    const primary = main.status === "fulfilled" && main.value;
    const fallback = wich.status === "fulfilled" && wich.value === "dry_run";
    return {
      status: primary || fallback ? "saved" : "stale",
      date,
      source: !primary && fallback ? "wich" : source,
    };
  }

  const { data, error } = await supabase
    .from("resolved_horoscopes_v2")
    .select("zodiac_sign, advice_ko, source")
    .eq("date", date);
  if (error)
    throw new Error(`[lambda] Failed to verify saved rows: ${error.message}`);

  const rows = (data ?? []) as Array<{
    zodiac_sign: string;
    advice_ko: string | null;
    source: CrawlLambdaResult["source"];
  }>;
  if (!rows.length) return { status: "stale", date, source };
  const uniqueSigns = new Set(rows.map((row) => row.zodiac_sign));
  const readyCount = rows.filter((row) =>
    Boolean(row.advice_ko?.trim()),
  ).length;
  const ready =
    rows.length === 12 && uniqueSigns.size === 12 && readyCount === 12;

  // Keep the existing 05:50 primary retry even when the fallback is ready.
  // The independent 06:00 dispatcher can already select it.
  const beforeSix = new Date(Date.now() + 9 * 3600000).getUTCHours() < 6;
  const retryPrimary = beforeSix && rows[0].source !== source;
  return {
    status: ready && !retryPrimary ? "saved" : "partial",
    date,
    source: rows[0]?.source ?? source,
    readyCount,
  };
}
