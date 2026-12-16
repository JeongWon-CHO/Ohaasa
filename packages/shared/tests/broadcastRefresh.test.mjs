import assert from "node:assert/strict";
import test from "node:test";
import { isBroadcastFresh, nextBroadcastCheck } from "../src/lib/broadcastRefresh.ts";

const kst = (time) => Date.parse(`2026-12-${time}+09:00`);

test("자정 이후 5시까지 대기하고 5시에 이전 캐시를 다시 확인한다", () => {
  const start = kst("16T05:00:00");
  for (const time of ["15T23:59:45", "16T00:00:00", "16T04:59:59"]) {
    assert.equal(nextBroadcastCheck(null, undefined, kst(time)), start - kst(time));
  }
  assert.equal(isBroadcastFresh(start - 1000, start), false);
  assert.equal(isBroadcastFresh(start, start + 1000), true);
  assert.equal(nextBroadcastCheck("2026-12-15", "ohaasa", start), 60_000);
});

test("평일 운세가 확정되면 다음 날 오전 5시까지 대기한다", () => {
  const now = kst("16T06:30:00");
  assert.equal(nextBroadcastCheck("2026-12-16", "ohaasa", now), kst("17T05:00:00") - now);
});

test("토·일 메자마시는 계속 확인하고 같은 날짜의 고고로 바뀌면 중단한다", () => {
  for (const day of [19, 20]) {
    const now = kst(`${day}T05:30:00`);
    const date = `2026-12-${day}`;
    const delay = kst(`${day + 1}T05:00:00`) - now;
    assert.equal(nextBroadcastCheck(date, "mezamashi", now), 60_000);
    assert.equal(nextBroadcastCheck(date, "gogo", now), delay);
    assert.equal(nextBroadcastCheck(date, undefined, now), delay);
  }
});
