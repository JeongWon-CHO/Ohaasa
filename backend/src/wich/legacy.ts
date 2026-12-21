import "dotenv/config";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "../db/supabase";
import { collectWich, storedWich, wichEnabled } from "./pipeline";

export function options(args: string[], now = Date.now()) {
  const index = args.indexOf("--date");
  const date = args[index + 1];
  const flags = args.filter((_, i) => i !== index && i !== index + 1);
  const kst = (days: number) =>
    new Date(now + (9 + 24 * days) * 3600000).toISOString().slice(0, 10);
  if (
    index < 0 ||
    flags.length > 1 ||
    flags.some((flag) => !["--dry-run", "--status"].includes(flag)) ||
    ![kst(0), kst(1)].includes(date)
  )
    throw Error(
      "Use --date YYYY-MM-DD (KST today or tomorrow) [--dry-run | --status]",
    );
  return {
    date,
    future: date !== kst(0),
    dry: flags.includes("--dry-run"),
    status: flags.includes("--status"),
  };
}

export async function legacy(
  db: SupabaseClient,
  opts: ReturnType<typeof options>,
) {
  const { date, future, dry, status } = opts;
  if (!status && !(await wichEnabled(db))) throw Error("WICH disabled");
  async function read(table: string, columns: string) {
    const { data, error } = await db
      .from(table)
      .select(columns)
      .eq("date", date);
    if (error) throw Error("Read failed: " + table);
    return data as unknown as Array<{
      source: string;
      rank: number;
      advice_ko: string | null;
    }>;
  }
  const v2 = "resolved_horoscopes_v2";
  const columns = "source,rank,advice_ko";
  const active = (await read("legacy_wich_dates", "date")).length > 0;
  const pinned = (await read("daily_horoscope_sources", "source"))[0]?.source;
  const selected = (await read(v2, columns))[0]?.source;
  if (status)
    return {
      date,
      active,
      pinned,
      selected,
      ready: !!(await storedWich(db, date)),
    };
  if ((pinned && pinned !== "wich") || (selected && selected !== "wich"))
    return { date, active, result: "normal source available" };
  if (future) {
    const primary = [0, 6].includes(new Date(date).getUTCDay())
      ? "gogo"
      : "ohaasa";
    const rows = await read("horoscopes", columns);
    if (
      rows.length === 12 &&
      rows.every((r) => r.source === primary && r.advice_ko?.trim()) &&
      new Set(rows.map((r) => r.rank)).size === 12
    )
      return { date, active, result: "primary already stored" };
  }
  const stored = await storedWich(db, date);
  if (!stored && (await collectWich(db, date, dry)) === "stale")
    throw Error("Target date not published");
  if (dry)
    return {
      date,
      active,
      result: stored ? "cached" : "parsed, translation required",
    };
  const { data, error } = await db.rpc("activate_legacy_wich", {
    p_date: date,
  });
  if (error || !data) throw Error("Activation not confirmed, check --status");
  return { date, ...data };
}

if (require.main === module) {
  const opts = options(process.argv.slice(2));
  legacy(createAdminClient(), opts)
    .then(console.log)
    .catch((error: unknown) => {
      console.error(
        "[wich:legacy]",
        error instanceof Error ? error.message : "failed",
      );
      process.exitCode = 1;
    });
}
