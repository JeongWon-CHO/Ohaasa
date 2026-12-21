import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

// 앱의 조회 코드를 실행하되 Supabase는 대체한다. 운영 DB/기기에는 접근하지 않는다.
function moduleAt(file: string, dependencies: Record<string, unknown> = {}) {
  const exports: Record<string, any> = {};
  const code = ts.transpileModule(
    readFileSync(
      resolve(__dirname, "../../../packages/shared/src", file),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  runInNewContext(code, {
    exports,
    Date,
    require: (name: string) => {
      if (!(name in dependencies))
        throw new Error(`Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  });
  return exports;
}
const zodiac = moduleAt("constants/zodiac.ts");
const service = moduleAt("lib/broadcastHoroscopes.ts", {
  "../constants/zodiac": zodiac,
  "./mezamashi": moduleAt("lib/mezamashi.ts"),
  "./gogo": moduleAt("lib/gogo.ts"),
});
const signs = Object.keys(zodiac.ZODIAC_MAP);
function rows(date = "2026-10-24", source = "gogo") {
  return signs.map((sign, index) => ({
    date,
    source,
    zodiac_sign: sign,
    rank: index + 1,
    advice: "원문",
    advice_ko: "번역",
  }));
}

describe("방송별 읽기 전용 운세 선택", () => {
  it("다른 방송 데이터와 섞지 않고 최신의 완전한 날짜를 고른다", () => {
    const result = service.latestCompleteBroadcast(
      [...rows("2026-10-25", "ohaasa"), ...rows(), ...rows("2026-10-23")],
      "gogo",
    );
    expect(result).toHaveLength(12);
    expect(
      result.every(
        (row: any) => row.date === "2026-10-24" && row.source === "gogo",
      ),
    ).toBe(true);
  });
  it.each([
    "missing",
    "duplicate-sign",
    "duplicate-rank",
    "blank",
    "invalid-sign",
    "invalid-rank",
  ])("불완전한 최신 데이터(%s)는 이전의 완전한 운세로 대체한다", (reason) => {
    const latest = rows("2026-10-25");
    if (reason === "missing") latest.pop();
    if (reason === "duplicate-sign")
      latest[1].zodiac_sign = latest[0].zodiac_sign;
    if (reason === "duplicate-rank") latest[1].rank = latest[0].rank;
    if (reason === "blank") latest[0].advice = "  ";
    if (reason === "invalid-sign") latest[0].zodiac_sign = "unknown";
    if (reason === "invalid-rank") latest[0].rank = 1.5;
    expect(
      service
        .latestCompleteBroadcast([...latest, ...rows()], "gogo")
        .map((row: any) => row.date),
    ).toEqual(Array(12).fill("2026-10-24"));
  });
  it("자료가 없는 방송은 빈 목록으로 반환한다", () => {
    expect(service.latestCompleteBroadcast(rows(), "mezamashi")).toEqual([]);
    expect(service.isBroadcastSource("unknown")).toBe(true);
    expect(service.isBroadcastSource(["gogo"])).toBe(false);
  });
  it("메자마시 필수 행운 항목이 비어 있으면 완전한 운세로 취급하지 않는다", () => {
    const incomplete = rows("2026-10-24", "mezamashi").map((row) => ({
      ...row,
      mezamashi: { lucky_point: "  ", lucky_color: "파란색" },
    }));
    expect(service.latestCompleteBroadcast(incomplete, "mezamashi")).toEqual(
      [],
    );
  });
  it.each(["gogo", "ohaasa", "mezamashi", "wich"])(
    "%s는 방송별 뷰에서 자기 데이터만 읽고 미래 날짜를 제외한다",
    async (source) => {
      const data = rows("2026-10-24", source).map((row) => ({
        ...row,
        mezamashi:
          source === "mezamashi"
            ? { lucky_point: "장소", lucky_color: "파랑" }
            : null,
      }));
      const query: Record<string, any> = {};
      for (const name of ["select", "lte", "eq", "order", "limit"])
        query[name] = vi.fn(() => query);
      query.abortSignal = vi.fn(async () => ({ data, error: null }));
      const from = vi.fn(() => query);
      const signal = new AbortController().signal;
      const result = await service.fetchBroadcastHoroscopes(
        { from },
        source,
        signal,
      );
      expect(from).toHaveBeenCalledWith("broadcast_horoscopes_v2");
      expect(query.eq).toHaveBeenCalledWith("source", source);
      expect(query.lte).toHaveBeenCalledWith(
        "date",
        new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10),
      );
      expect(query.abortSignal).toHaveBeenCalledWith(signal);
      expect(result).toHaveLength(12);
    },
  );
  it("조회 실패를 데이터 없음으로 숨기지 않는다", async () => {
    const failure = new Error("offline");
    const query: Record<string, any> = {};
    for (const name of ["select", "lte", "eq", "order", "limit"])
      query[name] = () => query;
    query.abortSignal = async () => ({ data: null, error: failure });
    await expect(
      service.fetchBroadcastHoroscopes(
        { from: () => query },
        "gogo",
        new AbortController().signal,
      ),
    ).rejects.toBe(failure);
  });
});

const { sourceLabel, standardInfo, usesMezamashi } = moduleAt(
  "lib/horoscopePresentation.ts",
);
it.each([5, 6, 7])(
  "applies a server-defined %i star scale even to a new source",
  (max) => {
    const row = {
      source: "future",
      lucky_color: "red",
      lucky_item: "book",
      source_config: {
        source_label: "신규",
        display_type: "future",
        show_scores: true,
        score_max: max,
        show_lucky_item: true,
        show_lucky_color: false,
      },
    };
    expect(sourceLabel(row.source_config)).toBe("신규");
    expect(standardInfo(row)).toEqual({
      scale: max,
      luckyItem: "book",
      luckyColor: null,
    });
    expect(usesMezamashi(row)).toBe(false);
  },
);
it("falls back safely for missing or malformed configuration", () => {
  expect(sourceLabel()).toBe("오늘의 운세");
  expect(
    standardInfo({ source_config: { show_scores: true, score_max: 9999 } })
      .scale,
  ).toBe(0);
  expect(usesMezamashi({ source_config: { display_type: "mezamashi" } })).toBe(
    false,
  );
});

it("validates new-source cache rows without a fixed source list", () => {
  const fresh = rows("2026-12-21", "new-provider");
  expect(service.completeBroadcast(fresh)).toBe(true);
  expect(
    service.completeBroadcast(
      fresh.map((r, i) => (i === 0 ? { ...r, rank: 2 } : r)),
    ),
  ).toBe(false);
  expect(
    service.completeBroadcast(
      fresh.map((r, i) => (i === 0 ? { ...r, advice_ko: "本文" } : r)),
    ),
  ).toBe(false);
  expect(
    service.completeBroadcast(
      fresh.map((r, i) => (i === 0 ? { ...r, source: "other" } : r)),
    ),
  ).toBe(false);
});

it.each(["ohaasa", "gogo", "mezamashi"])(
  "restores %s presentation only for a V1 offline cache",
  async (source) => {
    const presentation = moduleAt("lib/horoscopePresentation.ts");
    const { readLastBroadcast } = moduleAt("lib/lastBroadcast.ts", {
      "./broadcastHoroscopes": service,
    });
    const oldRows = rows("2026-12-20", source).map((row) => ({
      ...row,
      lucky_color: "파랑",
      lucky_item: "책",
      mezamashi: source === "mezamashi" ? {} : null,
    }));
    const read = vi.fn(async (key: string) =>
      key.endsWith(":v1") ? JSON.stringify(oldRows) : null,
    );
    const [first] = await readLastBroadcast(read);
    expect(presentation.sourceLabel(first.source_config)).toBe(
      source === "gogo"
        ? "고고별자리"
        : source === "ohaasa"
          ? "오하아사"
          : "메자마시",
    );
    expect(presentation.usesMezamashi(first)).toBe(source === "mezamashi");
    if (source !== "mezamashi")
      expect(presentation.standardInfo(first)).toEqual({
        luckyColor: source === "gogo" ? "파랑" : null,
        luckyItem: "책",
        scale: source === "gogo" ? 6 : 0,
      });
    const current = await readLastBroadcast(async () =>
      JSON.stringify(oldRows),
    );
    expect(current[0].source_config).toBeUndefined();
  },
);
