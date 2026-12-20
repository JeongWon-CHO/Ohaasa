import "dotenv/config";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "../db/supabase";
import { collectWich, storedWich } from "./pipeline";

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
  async function read(table: string, columns: string) {
    const { data, error } = await db
      .from(table)
      .select(columns)
      .eq("date", date);
    if (error) throw Error("Read failed: " + table);
    return data as unknown as Array<{
      source: string;
      rank: number;
      zodiac_sign: string;
      advice_ko: string;
    }>;
  }
  const v1 = "resolved_horoscopes",
    v2 = "resolved_horoscopes_v2";
  const columns = "source,rank,zodiac_sign,advice_ko";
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
  let stored = await storedWich(db, date);
  if (!stored) {
    const result = await collectWich(db, date, dry);
    if (result === "stale") throw Error("Target date not published");
    if (!dry) stored = await storedWich(db, date);
  }
  if (dry)
    return {
      date,
      active,
      result: stored ? "cached" : "parsed, translation required",
    };
  if (!stored) throw Error("Incomplete WICH rows");
  if (!active) {
    const { error } = await db
      .from("legacy_wich_dates")
      .upsert({ date }, { onConflict: "date", ignoreDuplicates: true });
    if (error) throw Error("Activation failed");
  }
  if (!(await read("legacy_wich_dates", "date")).length)
    throw Error("Activation missing");
  const current = await read(v2, columns);
  const legacyRows = await read(v1, columns);
  if (future && !current.length && !legacyRows.length)
    return { date, result: "scheduled", count: stored.length };
  if (
    current.length !== 12 ||
    legacyRows.length !== 12 ||
    current.some((row) => {
      const other = legacyRows.find((r) => r.zodiac_sign === row.zodiac_sign);
      const wich = row.source === "wich";
      const original = stored.find((r) => r.zodiac_sign === row.zodiac_sign);
      return (
        !other ||
        other.rank !== row.rank ||
        other.source !== (wich ? "gogo" : row.source) ||
        (wich &&
          (original?.rank !== row.rank ||
            original.advice_ko !== row.advice_ko)) ||
        other.advice_ko !==
          row.advice_ko +
            (wich ? "\n\n※ 오늘은 임시로 WICH 운세가 제공됩니다." : "")
      );
    })
  )
    throw Error("V1/V2 verification failed, check --status");
  return {
    date,
    result: "verified",
    source: current[0].source,
    count: current.length,
  };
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
