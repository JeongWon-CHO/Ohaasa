import { afterEach, expect, it, vi } from "vitest";
import { handler } from "./crawl-handler";
import { crawlAndSave } from "../main";
import { collectWich } from "../wich/pipeline";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../db/supabase", () => ({
  createAdminClient: () => ({
    from: () => ({ select: () => ({ eq: query }) }),
  }),
}));
vi.mock("../main", () => ({
  getTodayJST: () => "2026-12-20",
  isWeekendJST: () => true,
  crawlAndSave: vi.fn(),
}));
vi.mock("../wich/pipeline", () => ({ collectWich: vi.fn() }));
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});
it.each([
  ["05:30", "wich", "partial"],
  ["06:10", "wich", "saved"],
  ["05:30", "gogo", "saved"],
])(
  "at %s with %s ready, returns %s despite other source failure",
  async (time, source, status) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T" + time + ":00+09:00"));
    if (source === "gogo")
      vi.mocked(collectWich).mockRejectedValue(Error("offline"));
    else vi.mocked(crawlAndSave).mockRejectedValue(Error("offline"));
    query.mockResolvedValue({
      data: Array.from({ length: 12 }, (_, i) => ({
        source,
        zodiac_sign: String(i),
        advice_ko: "번역",
      })),
    });
    expect(await handler()).toMatchObject({ source, status, readyCount: 12 });
    expect(collectWich).toHaveBeenCalledOnce();
    expect(crawlAndSave).toHaveBeenCalledOnce();
  },
);
