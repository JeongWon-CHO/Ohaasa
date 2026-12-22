/* global __dirname */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const React = require('react');
const renderer = require('react-test-renderer');
const ts = require('typescript');

global.IS_REACT_ACT_ENVIRONMENT = true;

function load(file, modules) {
  const source = readFileSync(path.resolve(__dirname, '../../../../../packages/shared/src', file), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, require: id => modules[id] ?? require(id),
    setTimeout: modules.setTimeout, clearTimeout: () => {},
  });
  return exports;
}

async function mount(t, Component, Wrapper = React.Fragment) {
  let root;
  const render = visible => React.createElement(Wrapper, null, React.createElement(Component, { visible }));
  await React.act(async () => { root = renderer.create(render(false)); });
  t.after(() => React.act(async () => root.unmount()));
  return visible => React.act(async () => root.update(render(visible)));
}

test('닫힌 시트는 조회하지 않고, 조회 중 닫았다 다시 열거나 방송일이 바뀌면 목록을 갱신한다', async t => {
  let latestDate = '2026-12-20';
  const requests = [];
  const query = {
    select() { return this; },
    eq(column, rank) { assert.equal(column, 'rank'); assert.equal(rank, 1); return this; },
    order() { return this; },
    limit(n) { assert.equal(n, 7); return new Promise(resolve => requests.push(resolve)); },
  };
  const { useAvailableHoroscopeDates } = load('hooks/useAvailableHoroscopeDates.ts', {
    '../context/HoroscopeDateContext': { useHoroscopeDateContext: () => ({ latestDate }) },
    '../lib/latestBroadcast': { advanceLatestDate: date => { latestDate = date; } },
    '../lib/supabase': { supabase: { from: () => query } },
  });
  let result;
  const show = await mount(t, ({ visible }) => { result = useAvailableHoroscopeDates(visible); return null; });
  assert.equal(requests.length, 0);
  await show(true);
  await show(false);
  await React.act(async () => requests[0]({ data: [{ date: latestDate }] }));
  await show(true);
  await React.act(async () => requests[1]({ data: [{ date: latestDate }] }));
  assert.equal(result.dates[0].date, latestDate);
  await show(false);
  await show(true);
  assert.equal(requests.length, 2);
  latestDate = '2026-12-21';
  await show(true);
  assert.equal(result.loading, true);
  await React.act(async () => requests[2]({ data: [{ date: latestDate }, { date: '2026-12-20' }] }));
  assert.equal(result.dates[0].date, latestDate);
  assert.equal(result.dates[0].value, null);
  assert.equal(result.dates[1].value, '2026-12-20');
  latestDate = '2026-12-22';
  await show(true);
  await React.act(async () => requests[3]({ data: [{ date: '2026-12-21' }] }));
  assert.equal(result.dates[0].date, '2026-12-22');
  assert.equal(result.dates[0].value, null);
  assert.equal(result.dates[1].value, '2026-12-21');
  await show(false);
  await show(true);
  assert.equal(requests.length, 5);
  await React.act(async () => requests[4]({ data: [{ date: latestDate }, { date: '2026-12-21' }] }));
  assert.equal(result.dates[0].date, '2026-12-22');
  assert.equal(result.dates[0].value, null);
  await show(false);
  await show(true);
  assert.equal(requests.length, 5);
  latestDate = '2026-12-23';
  await show(true);
  await React.act(async () => requests[5]({ data: [{ date: '2026-12-24' }, { date: latestDate }] }));
  assert.equal(latestDate, '2026-12-24');
  assert.equal(result.dates[0].value, null);
  assert.equal(result.dates[1].value, '2026-12-23');
});

test('홈에서 과거 날짜를 선택해도 최신 방송일은 계속 갱신된다', async t => {
  let timer, context;
  let date = '2026-12-20';
  const { HoroscopeDateProvider, useHoroscopeDateContext } = load('context/HoroscopeDateContext.tsx', {
    'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } },
    '../lib/latestBroadcast': { resolveLatestDate: async () => date, subscribeLatestDate: () => () => {} },
    '../lib/broadcastRefresh': { nextBroadcastCheck: () => 60000 },
    setTimeout: callback => { timer = callback; },
  });
  await mount(t, () => { context = useHoroscopeDateContext(); return null; }, HoroscopeDateProvider);
  await React.act(async () => context.setSelectedDate('2026-12-18'));
  date = '2026-12-21';
  await React.act(async () => timer());
  assert.equal(context.latestDate, date);
  assert.equal(context.selectedDate, '2026-12-18');
});

test('방송일이 없으면 재시도하고 작성 중에는 이전 질문의 날짜를 유지한다', async t => {
  let result;
  const context = { latestDate: null, latestDateLoading: false, retryLatestDate: () => { context.latestDate = '2026-12-20'; } };
  const { useCommunityDate } = load('hooks/useCommunityDate.ts', {
    '../context/HoroscopeDateContext': { useHoroscopeDateContext: () => context },
  });
  const render = await mount(t, () => { result = useCommunityDate(); return null; });
  assert.equal(result.date, null);
  result.retry();
  await render(true);
  assert.equal(result.date, '2026-12-20');
  await React.act(async () => result.setDraftDate(result.date));
  context.latestDate = '2026-12-21';
  await render(true);
  assert.equal(result.date, '2026-12-20');
  await React.act(async () => result.setDraftDate(null));
  assert.equal(result.date, '2026-12-21');
});

test('빈 결과는 즉시 재조회하고 동시 요청과 방송일 변경 알림은 중복하지 않는다', async () => {
  let date = null;
  let calls = 0;
  const query = {
    select() { return this; }, order() { return this; }, limit() { return this; },
    async maybeSingle() { calls++; return { data: date ? { date } : null }; },
  };
  const { resolveLatestDate, subscribeLatestDate } = load('lib/latestBroadcast.ts', {
    './supabase': { supabase: { from: () => query } },
    './broadcastRefresh': { isBroadcastFresh: () => false },
  });
  const changes = [];
  const unsubscribe = subscribeLatestDate(value => changes.push(value));
  assert.equal(await resolveLatestDate(), null);
  date = '2026-12-20';
  await Promise.all([resolveLatestDate(), resolveLatestDate()]);
  assert.equal(calls, 2);
  await resolveLatestDate();
  date = '2026-12-21';
  await resolveLatestDate();
  unsubscribe();
  date = '2026-12-22';
  await resolveLatestDate();
  assert.deepEqual(changes, ['2026-12-20', '2026-12-21']);
});

test('날짜 목록보다 늦게 끝난 최신 조회가 방송일을 되돌리지 않는다', async () => {
  let finish;
  const query = {
    select() { return this; }, order() { return this; }, limit() { return this; },
    maybeSingle() { return new Promise(resolve => { finish = resolve; }); },
  };
  const cache = load('lib/latestBroadcast.ts', {
    './supabase': { supabase: { from: () => query } },
    './broadcastRefresh': { isBroadcastFresh: () => true },
  });
  const pending = cache.resolveLatestDate();
  cache.advanceLatestDate('2026-12-22');
  finish({ data: { date: '2026-12-21' } });
  assert.equal(await pending, '2026-12-22');
  assert.equal(cache.cachedLatestDate(), '2026-12-22');
});

for (const platform of ['ios', 'android']) {
  const src = '../../../apps/' + platform + '/src/';
  const { useCommunityDraftDate } = load('hooks/useCommunityDraftDate.ts', {});

  test(platform + ' 본문 없이 비공개만 선택해도 복귀 시 원래 날짜와 설정을 유지한다', async t => {
    let focused = true;
    const { useQuestionAnswerForm } = load(src + 'hooks/useQuestionAnswerForm.ts', {
      'expo-router': { useFocusEffect(cb) {
        const active = focused;
        React.useEffect(() => active ? cb() : undefined, [cb, active]);
      } },
      '@ohaasa/shared/lib/contentFilter': {},
      '@ohaasa/shared/lib/storage': {},
      '@ohaasa/shared/lib/supabase': {},
      '@ohaasa/shared/lib/questionAnswers': { getQuestionAnswer: async () => null },
    });
    let form, latestDate = '2026-12-21', date;
    const { useCommunityDate } = load('hooks/useCommunityDate.ts', {
      '../context/HoroscopeDateContext': { useHoroscopeDateContext: () => ({ latestDate }) },
    });
    function Question({ day, setDraftDate }) {
      form = useQuestionAnswerForm({ date: day, zodiacSign: 'aries', questionText: '질문' });
      useCommunityDraftDate(day, form.hasDraft, setDraftDate);
      return null;
    }
    const render = await mount(t, () => {
      const state = useCommunityDate();
      date = state.date;
      return React.createElement(Question, { key: date, day: date, setDraftDate: state.setDraftDate });
    });
    await React.act(async () => form.setForm({ body: '', visibility: 'private' }));
    focused = false;
    await render(false);
    focused = true;
    latestDate = '2026-12-22';
    await render(true);
    assert.equal(date, '2026-12-21');
    assert.equal(form.form.visibility, 'private');
    await React.act(async () => form.setForm({ body: '', visibility: 'public' }));
    assert.equal(date, latestDate);
  });

  test(platform + ' 답글 제출 실패 후 입력과 방송일을 유지하고 성공하면 해제한다', async t => {
    const { ReplyComposer } = load(src + 'components/daily-question/ReplyComposer.tsx', {
      'react-native': { Platform: {}, Pressable: 'Pressable', Text: 'Text', TextInput: 'TextInput', View: 'View', StyleSheet: { create: s => s } },
      '@/src/constants/design': { colors: {}, radius: {}, spacing: {} },
    });
    let root, saved = false, latest = '2026-12-21', day, resume;
    const { HoroscopeDateProvider, useHoroscopeDateContext } = load('context/HoroscopeDateContext.tsx', {
      'react-native': { AppState: { addEventListener: (_, cb) => { resume = cb; return { remove() {} }; } } },
      '../lib/latestBroadcast': { resolveLatestDate: async () => latest, subscribeLatestDate: () => () => {} },
      '../lib/broadcastRefresh': { nextBroadcastCheck: () => 60000 },
      setTimeout: () => {},
    });
    const { useCommunityDate } = load('hooks/useCommunityDate.ts', {
      '../context/HoroscopeDateContext': { useHoroscopeDateContext },
    });
    function Screen() {
      const { date, setDraftDate } = useCommunityDate();
      day = date;
      return date && React.createElement(Thread, { key: date, date, setDraftDate });
    }
    function Thread({ date, setDraftDate }) {
      const registerDraft = useCommunityDraftDate(date, false, setDraftDate);
      return React.createElement(ReplyComposer, { registerDraft, editing: false, submitting: false, onSubmit: async () => saved });
    }
    await React.act(async () => { root = renderer.create(React.createElement(HoroscopeDateProvider, null, React.createElement(Screen))); });
    t.after(() => React.act(async () => root.unmount()));
    const input = () => root.root.findByType('TextInput').props;
    const submit = () => root.root.findByType('Pressable').props.onPress();
    await React.act(async () => input().onChangeText('답글'));
    latest = '2026-12-22';
    await React.act(async () => resume('active'));
    assert.equal(day, '2026-12-21');
    await React.act(submit);
    assert.equal(input().value, '답글');
    assert.equal(day, '2026-12-21');
    saved = true;
    await React.act(submit);
    assert.equal(input().value, '');
    assert.equal(day, latest);
  });
}
