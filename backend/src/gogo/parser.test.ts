import { describe, it, expect } from "vitest";
import * as cheerio from "cheerio";
import { parse } from "./parser";
import type { GogoEntry } from "./parser";

// 순위 목록과 본문 순서를 다르게 만들어 data-label과 id가 올바르게 연결되는지 확인한다.
const FIXTURE_RANK_ORDER = [
  "futago",
  "sisi",
  "otome",
  "ousi",
  "tenbin",
  "sasori",
  "ohitsuji",
  "ite",
  "yagi",
  "mizugame",
  "uo",
  "kani",
];

const FIXTURE_SIGNS = [
  ["ohitsuji", "ゴールド", "コスメ", [4, 2, 4, 3], "朝は散歩に出かけよう。"],
  ["ousi", "グレー", "写真", [5, 4, 3, 4], "机の上を片づけてみよう。"],
  ["futago", "黒", "アイピロー", [5, 5, 5, 4]],
  ["kani", "紫", "ノート", [2, 1, 3, 2]],
  ["sisi", "赤", "時計", [3, 4, 2, 5]],
  ["otome", "白", "ハンカチ", [4, 5, 3, 2]],
  ["tenbin", "青", "傘", [2, 3, 4, 5]],
  ["sasori", "緑", "手帳", [1, 2, 3, 4]],
  ["ite", "黄色", "ペン", [2, 4, 3, 5]],
  ["yagi", "茶色", "マグカップ", [3, 2, 5, 4]],
  ["mizugame", "銀", "文庫本", [5, 3, 4, 2]],
  ["uo", "ピンク", "靴下", [4, 3, 2, 1]],
] as const;

const SCORE_CATEGORIES = ["money", "love", "work", "health"];
const FIXTURE_HTML = `
  <section class="rank-area">
    <h2 class="ttl-area">5月15日(Fri)の占い</h2>
    <ol class="rank-box">
      ${FIXTURE_RANK_ORDER.map(
        (id, i) => `
        <li><a data-label="${id}" href="#${id}"><img class="rank" src="./rank-${i + 1}.png"></a></li>
      `,
      ).join("")}
    </ol>
  </section>
  ${FIXTURE_SIGNS.map(
    ([id, color, item, scores, advice = "休憩を取りながら進めよう。"]) => `
    <section id="${id}">
      <div class="read-area">
        <p class="read"> ${advice} </p>
        <p><span class="lucky-color-txt">ラッキーカラー</span>: ${color}</p>
        <p><span class="key-txt">ラッキーアイテム</span>: ${item}</p>
      </div>
      <div class="number-one-box">
        ${SCORE_CATEGORIES.map(
          (category, i) => `
          <div class="lucky-${category}">
            <div class="lucky-box">${`<img class="icon-${category}" src="./${category}.png">`.repeat(scores[i])}</div>
          </div>
        `,
        ).join("")}
      </div>
    </section>
  `,
  ).join("")}
`;

const SAMPLE_EXPECTED: Record<string, Partial<GogoEntry>> = {
  aries: {
    rank: 7,
    lucky_color: "ゴールド",
    lucky_item: "コスメ",
    money_score: 4,
    love_score: 2,
    work_score: 4,
    health_score: 3,
  },
  taurus: {
    rank: 4,
    lucky_color: "グレー",
    lucky_item: "写真",
    money_score: 5,
    love_score: 4,
    work_score: 3,
    health_score: 4,
  },
  gemini: {
    rank: 1,
    lucky_color: "黒",
    lucky_item: "アイピロー",
    money_score: 5,
    love_score: 5,
    work_score: 5,
    health_score: 4,
  },
  cancer: {
    rank: 12,
    lucky_color: "紫",
    lucky_item: "ノート",
    money_score: 2,
    love_score: 1,
    work_score: 3,
    health_score: 2,
  },
};

const SAMPLE_ADVICE: Record<string, string> = {
  aries: "朝は散歩に出かけよう。",
  taurus: "机の上を片づけてみよう。",
};

function bySign(entries: GogoEntry[], sign: string): GogoEntry {
  const found = entries.find((e) => e.zodiac_sign === sign);
  if (!found) throw new Error(`zodiac_sign "${sign}" not found`);
  return found;
}

// ============================================================
// Tests
// ============================================================

describe("gogo parse()", () => {
  // ----------------------------------------------------------
  // 1. 결과 구조
  // ----------------------------------------------------------
  describe("result structure", () => {
    it("date를 YYYY-MM-DD 형식으로 반환한다", () => {
      const { date } = parse(FIXTURE_HTML, 2026);
      expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it("샘플의 날짜는 2026-05-15다", () => {
      const { date } = parse(FIXTURE_HTML, 2026);
      expect(date).toBe("2026-05-15");
    });

    it("12개 GogoEntry를 반환한다", () => {
      const { entries } = parse(FIXTURE_HTML, 2026);
      expect(entries).toHaveLength(12);
    });

    it("각 entry에 9개 필드가 모두 있다", () => {
      const { entries } = parse(FIXTURE_HTML, 2026);
      for (const e of entries) {
        expect(e).toHaveProperty("zodiac_sign");
        expect(e).toHaveProperty("rank");
        expect(e).toHaveProperty("advice");
        expect(e).toHaveProperty("lucky_color");
        expect(e).toHaveProperty("lucky_item");
        expect(e).toHaveProperty("money_score");
        expect(e).toHaveProperty("love_score");
        expect(e).toHaveProperty("work_score");
        expect(e).toHaveProperty("health_score");
      }
    });
  });

  // ----------------------------------------------------------
  // 2. 별자리 커버리지
  // ----------------------------------------------------------
  describe("zodiac coverage", () => {
    it("12개 별자리 sign이 모두 포함된다", () => {
      const { entries } = parse(FIXTURE_HTML, 2026);
      const signs = entries.map((e) => e.zodiac_sign).sort();
      expect(signs).toEqual([
        "aquarius",
        "aries",
        "cancer",
        "capricorn",
        "gemini",
        "leo",
        "libra",
        "pisces",
        "sagittarius",
        "scorpio",
        "taurus",
        "virgo",
      ]);
    });

    it("모든 zodiac_sign이 고유하다", () => {
      const { entries } = parse(FIXTURE_HTML, 2026);
      expect(new Set(entries.map((e) => e.zodiac_sign)).size).toBe(12);
    });
  });

  // ----------------------------------------------------------
  // 3. 스코어 범위
  // ----------------------------------------------------------
  describe("score ranges", () => {
    it("모든 score가 1-6 범위 내에 있다", () => {
      const { entries } = parse(FIXTURE_HTML, 2026);
      for (const e of entries) {
        expect(
          e.money_score,
          `${e.zodiac_sign}.money_score`,
        ).toBeGreaterThanOrEqual(1);
        expect(
          e.money_score,
          `${e.zodiac_sign}.money_score`,
        ).toBeLessThanOrEqual(6);
        expect(
          e.love_score,
          `${e.zodiac_sign}.love_score`,
        ).toBeGreaterThanOrEqual(1);
        expect(e.love_score, `${e.zodiac_sign}.love_score`).toBeLessThanOrEqual(
          6,
        );
        expect(
          e.work_score,
          `${e.zodiac_sign}.work_score`,
        ).toBeGreaterThanOrEqual(1);
        expect(e.work_score, `${e.zodiac_sign}.work_score`).toBeLessThanOrEqual(
          6,
        );
        expect(
          e.health_score,
          `${e.zodiac_sign}.health_score`,
        ).toBeGreaterThanOrEqual(1);
        expect(
          e.health_score,
          `${e.zodiac_sign}.health_score`,
        ).toBeLessThanOrEqual(6);
      }
    });

    it("score 6이 허용된다 (cheerio로 icon 2개 추가)", () => {
      // ohitsuji의 money score는 현재 4.
      // cheerio로 DOM을 직접 조작해 icon 2개를 추가하여 6으로 만든 뒤 파싱 검증.
      const $ = cheerio.load(FIXTURE_HTML);
      const box = $("#ohitsuji .number-one-box .lucky-money .lucky-box");
      box.append('<img class="icon-money" src="./x.png" alt="">');
      box.append('<img class="icon-money" src="./x.png" alt="">');

      const { entries } = parse($.html(), 2026);
      const aries = entries.find((e) => e.zodiac_sign === "aries");
      expect(aries?.money_score).toBe(6);
    });

    it("lucky_color와 lucky_item이 비어있지 않다", () => {
      const { entries } = parse(FIXTURE_HTML, 2026);
      for (const e of entries) {
        expect(e.lucky_color, `${e.zodiac_sign}.lucky_color`).toBeTruthy();
        expect(e.lucky_item, `${e.zodiac_sign}.lucky_item`).toBeTruthy();
      }
    });

    it("모든 rank가 1-12 범위 내에 있다", () => {
      const { entries } = parse(FIXTURE_HTML, 2026);
      for (const e of entries) {
        expect(e.rank, `${e.zodiac_sign}.rank`).toBeGreaterThanOrEqual(1);
        expect(e.rank, `${e.zodiac_sign}.rank`).toBeLessThanOrEqual(12);
      }
    });

    it("12개 rank가 모두 고유하다 (1-12 각 1회)", () => {
      const { entries } = parse(FIXTURE_HTML, 2026);
      const ranks = entries.map((e) => e.rank).sort((a, b) => a - b);
      expect(ranks).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    });

    it("모든 advice가 비어있지 않다", () => {
      const { entries } = parse(FIXTURE_HTML, 2026);
      for (const e of entries) {
        expect(e.advice, `${e.zodiac_sign}.advice`).toBeTruthy();
      }
    });
  });

  // ----------------------------------------------------------
  // 4. 샘플 데이터 검증
  // ----------------------------------------------------------
  describe("sample data assertions", () => {
    for (const [sign, expected] of Object.entries(SAMPLE_EXPECTED)) {
      it(`${sign}: rank=${expected.rank}`, () => {
        const { entries } = parse(FIXTURE_HTML, 2026);
        expect(bySign(entries, sign).rank).toBe(expected.rank);
      });

      it(`${sign}: lucky_color="${expected.lucky_color}", lucky_item="${expected.lucky_item}"`, () => {
        const { entries } = parse(FIXTURE_HTML, 2026);
        const e = bySign(entries, sign);
        expect(e.lucky_color).toBe(expected.lucky_color);
        expect(e.lucky_item).toBe(expected.lucky_item);
      });

      it(`${sign}: money_score=${expected.money_score}, love_score=${expected.love_score}, work_score=${expected.work_score}, health_score=${expected.health_score}`, () => {
        const { entries } = parse(FIXTURE_HTML, 2026);
        const e = bySign(entries, sign);
        expect(e.money_score).toBe(expected.money_score);
        expect(e.love_score).toBe(expected.love_score);
        expect(e.work_score).toBe(expected.work_score);
        expect(e.health_score).toBe(expected.health_score);
      });
    }

    for (const [sign, expectedAdvice] of Object.entries(SAMPLE_ADVICE)) {
      it(`${sign}: advice 텍스트가 일치한다`, () => {
        const { entries } = parse(FIXTURE_HTML, 2026);
        expect(bySign(entries, sign).advice).toBe(expectedAdvice);
      });
    }
  });

  // ----------------------------------------------------------
  // 5. 날짜 파싱 - referenceYear 파라미터
  // ----------------------------------------------------------
  describe("date referenceYear", () => {
    it("referenceYear를 전달하면 해당 연도가 사용된다", () => {
      const { date } = parse(FIXTURE_HTML, 2025);
      expect(date).toBe("2025-05-15");
    });

    it("referenceYear가 없으면 현재 연도가 사용된다", () => {
      const { date } = parse(FIXTURE_HTML);
      expect(date).toMatch(/^\d{4}-05-15$/);
    });
  });

  // ----------------------------------------------------------
  // 6. 잘못된 HTML 에러 처리
  // ----------------------------------------------------------
  describe("invalid HTML errors", () => {
    it("ttl-area 날짜가 없으면 에러를 던진다", () => {
      const badHtml = FIXTURE_HTML.replace(/\d{1,2}月\d{1,2}日/, "");
      expect(() => parse(badHtml, 2026)).toThrow(
        "Cannot parse date from ttl-area",
      );
    });

    it("#ohitsuji 요소가 없으면 에러를 던진다", () => {
      const badHtml = FIXTURE_HTML.replace(
        /id="ohitsuji"/,
        'id="ohitsuji-removed"',
      );
      expect(() => parse(badHtml, 2026)).toThrow(
        "Missing seiza-box: #ohitsuji",
      );
    });

    it("순위 목록에서 별자리 하나가 빠지면 에러를 던진다", () => {
      const $ = cheerio.load(FIXTURE_HTML);
      $(".rank-box li").first().remove();
      expect(() => parse($.html(), 2026)).toThrow(
        "Expected 12 entries in rank-box, got 11",
      );
    });

    it.each([0, 7])("점수가 %i이면 에러를 던진다", (score) => {
      const $ = cheerio.load(FIXTURE_HTML);
      $("#ohitsuji .lucky-money .lucky-box").html(
        '<img class="icon-money" src="./money.png">'.repeat(score),
      );
      expect(() => parse($.html(), 2026)).toThrow(
        `Invalid money score for #ohitsuji: ${score}`,
      );
    });
  });
});
