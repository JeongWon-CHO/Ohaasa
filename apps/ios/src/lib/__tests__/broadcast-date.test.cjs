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

  test(platform + ' 답글 스레드를 접었다 펴도 초안과 방송일을 유지하고 성공하면 해제한다', async t => {
    const { ReplyComposer } = load(src + 'components/daily-question/ReplyComposer.tsx', {
      'react-native': { Platform: {}, Pressable: 'Pressable', Text: 'Text', TextInput: 'TextInput', View: 'View', StyleSheet: { create: s => s } },
      '@/src/constants/design': { colors: {}, radius: {}, spacing: {} },
    });
    const { useReplyDrafts } = load('hooks/useReplyDrafts.ts', { '../lib/questionAnswers': { canEditByCreatedAt: () => true } });
    let root, latest = '2026-12-21', day, resume, expanded = true, setExpanded;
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
      return date && React.createElement(View, { key: date, date, setDraftDate });
    }
    function View({ date, setDraftDate }) {
      const replyDrafts = useReplyDrafts(date);
      const registerDraft = useCommunityDraftDate(date, replyDrafts.hasDrafts, setDraftDate);
      const [open, setOpen] = React.useState(expanded);
      setExpanded = setOpen;
      return open && React.createElement(ReplyComposer, {
        registerDraft, editing: false, submitting: false,
        initialBody: replyDrafts.drafts.get('a1') ?? '',
        onChangeBody: body => replyDrafts.setDraft('a1', body),
        onSubmit: async () => true,
      });
    }
    await React.act(async () => { root = renderer.create(React.createElement(HoroscopeDateProvider, null, React.createElement(Screen))); });
    t.after(() => React.act(async () => root.unmount()));
    const input = () => root.root.findByType('TextInput').props;
    await React.act(async () => input().onChangeText('접기 전 답글'));
    await React.act(async () => setExpanded(false));
    assert.equal(root.root.findAllByType('TextInput').length, 0);
    latest = '2026-12-22';
    await React.act(async () => resume('active'));
    assert.equal(day, '2026-12-21');
    await React.act(async () => setExpanded(true));
    assert.equal(input().value, '접기 전 답글');
    await React.act(() => root.root.findByType('Pressable').props.onPress());
    assert.equal(input().value, '');
    assert.equal(day, latest);
  });

  test(platform + ' 답글 수정 중 스레드를 접었다 펴도 수정 본문을 유지하고 기한이 지나면 버린다', async t => {
    const rn = { Platform: {}, Pressable: 'Pressable', Text: 'Text', TextInput: 'TextInput', View: 'View', StyleSheet: { create: s => s } };
    const { ReplyComposer } = load(src + 'components/daily-question/ReplyComposer.tsx', {
      'react-native': rn, '@/src/constants/design': { colors: {}, radius: {}, spacing: {} },
    });
    let editable = true;
    const { ReplyThread } = load(src + 'components/daily-question/ReplyThread.tsx', {
      'react-native': rn,
      '@/src/constants/design': { colors: {}, radius: {}, spacing: {} },
      '@/src/components/daily-question/ReplyComposer': { ReplyComposer },
      '@/src/components/daily-question/ReplyItem': { ReplyItem: 'ReplyItem' },
      '@ohaasa/shared/lib/questionAnswers': { canEditByCreatedAt: () => editable },
    });
    const { useReplyDrafts } = load('hooks/useReplyDrafts.ts', { '../lib/questionAnswers': { canEditByCreatedAt: () => editable } });
    let root, latest = '2026-12-21', day, resume, setOpen;
    const { HoroscopeDateProvider, useHoroscopeDateContext } = load('context/HoroscopeDateContext.tsx', {
      'react-native': { AppState: { addEventListener: (_, cb) => { resume = cb; return { remove() {} }; } } },
      '../lib/latestBroadcast': { resolveLatestDate: async () => latest, subscribeLatestDate: () => () => {} },
      '../lib/broadcastRefresh': { nextBroadcastCheck: () => 60000 },
      setTimeout: () => {},
    });
    const { useCommunityDate } = load('hooks/useCommunityDate.ts', {
      '../context/HoroscopeDateContext': { useHoroscopeDateContext },
    });
    const reply = { id: 'r1', body: '원래 답글', created_at: '2026-12-21T00:00:00Z', author_hash: 'h' };
    function Screen() {
      const { date, setDraftDate } = useCommunityDate();
      day = date;
      return date && React.createElement(Feed, { key: date, date, setDraftDate });
    }
    function Feed({ date, setDraftDate }) {
      const d = useReplyDrafts(date);
      const registerDraft = useCommunityDraftDate(date, d.hasDrafts, setDraftDate);
      const [open, set] = React.useState(true);
      setOpen = set;
      return open && React.createElement(ReplyThread, {
        registerDraft, replies: [reply], likedReplyIds: new Set(), myReplyId: 'r1', canWrite: true,
        draft: d.drafts.get('a1') ?? '', onChangeDraft: body => d.setDraft('a1', body),
        edit: d.edits.get('a1') ?? null,
        onStartEdit: r => d.startEdit('a1', r),
        onChangeEdit: body => d.changeEdit('a1', body),
        onEndEdit: () => d.endEdit('a1'),
        onToggleLike() {}, onOpenModeration() {}, onRequestDelete() {},
        onSave: async () => true,
      });
    }
    await React.act(async () => { root = renderer.create(React.createElement(HoroscopeDateProvider, null, React.createElement(Screen))); });
    t.after(() => React.act(async () => root.unmount()));
    const inputs = () => root.root.findAllByType('TextInput');
    assert.equal(inputs().length, 0);
    await React.act(async () => root.root.findByType('ReplyItem').props.onEdit());
    assert.equal(inputs()[0].props.value, '원래 답글');
    await React.act(async () => inputs()[0].props.onChangeText('고친 답글'));
    await React.act(async () => setOpen(false));
    latest = '2026-12-22';
    await React.act(async () => resume('active'));
    assert.equal(day, '2026-12-21');
    await React.act(async () => setOpen(true));
    assert.equal(inputs()[0].props.value, '고친 답글');

    editable = false;
    await React.act(async () => setOpen(false));
    await React.act(async () => setOpen(true));
    assert.equal(inputs().length, 0);
    assert.equal(day, latest);
  });

  test(platform + ' 답글 작성창은 새 답글이면 답글 id 없이, 수정이면 고치던 답글 id로 저장을 요청한다', async t => {
    const rn = { Platform: {}, Pressable: 'Pressable', Text: 'Text', TextInput: 'TextInput', View: 'View', StyleSheet: { create: s => s } };
    const { ReplyComposer } = load(src + 'components/daily-question/ReplyComposer.tsx', {
      'react-native': rn, '@/src/constants/design': { colors: {}, radius: {}, spacing: {} },
    });
    const { ReplyThread } = load(src + 'components/daily-question/ReplyThread.tsx', {
      'react-native': rn,
      '@/src/constants/design': { colors: {}, radius: {}, spacing: {} },
      '@/src/components/daily-question/ReplyComposer': { ReplyComposer },
      '@/src/components/daily-question/ReplyItem': { ReplyItem: 'ReplyItem' },
      '@ohaasa/shared/lib/questionAnswers': { canEditByCreatedAt: () => true },
    });
    const { useReplyDrafts } = load('hooks/useReplyDrafts.ts', { '../lib/questionAnswers': { canEditByCreatedAt: () => true } });
    const reply = { id: 'r1', body: '원래 답글', created_at: '2026-12-21T00:00:00Z', author_hash: 'h' };
    const saves = [];
    let root, mineId = null;
    function Feed() {
      const d = useReplyDrafts('2026-12-21');
      return React.createElement(ReplyThread, {
        registerDraft: () => () => {}, replies: mineId ? [reply] : [], likedReplyIds: new Set(), myReplyId: mineId, canWrite: true,
        draft: d.drafts.get('a1') ?? '', onChangeDraft: body => d.setDraft('a1', body),
        edit: d.edits.get('a1') ?? null,
        onStartEdit: r => d.startEdit('a1', r),
        onChangeEdit: body => d.changeEdit('a1', body),
        onEndEdit: () => d.endEdit('a1'),
        onToggleLike() {}, onOpenModeration() {}, onRequestDelete() {},
        onSave: async (...args) => { saves.push(args); return false; },
      });
    }
    await React.act(async () => { root = renderer.create(React.createElement(Feed)); });
    t.after(() => React.act(async () => root.unmount()));
    const submit = () => root.root.findAllByType('Pressable').at(-1).props.onPress();

    await React.act(async () => root.root.findByType('TextInput').props.onChangeText('새 답글'));
    await React.act(submit);
    assert.deepEqual(saves.at(-1), ['새 답글', null]);

    mineId = 'r1';
    await React.act(async () => root.update(React.createElement(Feed)));
    await React.act(async () => root.root.findByType('ReplyItem').props.onEdit());
    await React.act(async () => root.root.findByType('TextInput').props.onChangeText('고친 답글'));
    await React.act(submit);
    assert.deepEqual(saves.at(-1), ['고친 답글', 'r1']);
  });

  test(platform + ' 답글 수정 중 스레드를 접은 채 기한이 지나면 펼치지 않아도 새 방송일로 넘어간다', async t => {
    const rn = { Platform: {}, Pressable: 'Pressable', Text: 'Text', TextInput: 'TextInput', View: 'View', StyleSheet: { create: s => s } };
    const { ReplyComposer } = load(src + 'components/daily-question/ReplyComposer.tsx', {
      'react-native': rn, '@/src/constants/design': { colors: {}, radius: {}, spacing: {} },
    });
    let editable = true;
    const { ReplyThread } = load(src + 'components/daily-question/ReplyThread.tsx', {
      'react-native': rn,
      '@/src/constants/design': { colors: {}, radius: {}, spacing: {} },
      '@/src/components/daily-question/ReplyComposer': { ReplyComposer },
      '@/src/components/daily-question/ReplyItem': { ReplyItem: 'ReplyItem' },
      '@ohaasa/shared/lib/questionAnswers': { canEditByCreatedAt: () => editable },
    });
    const { useReplyDrafts } = load('hooks/useReplyDrafts.ts', { '../lib/questionAnswers': { canEditByCreatedAt: () => editable } });
    let root, latest = '2026-12-21', day, resume, setOpen;
    const { HoroscopeDateProvider, useHoroscopeDateContext } = load('context/HoroscopeDateContext.tsx', {
      'react-native': { AppState: { addEventListener: (_, cb) => { resume = cb; return { remove() {} }; } } },
      '../lib/latestBroadcast': { resolveLatestDate: async () => latest, subscribeLatestDate: () => () => {} },
      '../lib/broadcastRefresh': { nextBroadcastCheck: () => 60000 },
      setTimeout: () => {},
    });
    const { useCommunityDate } = load('hooks/useCommunityDate.ts', {
      '../context/HoroscopeDateContext': { useHoroscopeDateContext },
    });
    const reply = { id: 'r1', body: '원래 답글', created_at: '2026-12-21T00:00:00Z', author_hash: 'h' };
    function Screen() {
      const { date, setDraftDate } = useCommunityDate();
      day = date;
      return date && React.createElement(Feed, { key: date, date, setDraftDate });
    }
    function Feed({ date, setDraftDate }) {
      const d = useReplyDrafts(date);
      const registerDraft = useCommunityDraftDate(date, d.hasDrafts, setDraftDate);
      const [open, set] = React.useState(true);
      setOpen = set;
      return open && React.createElement(ReplyThread, {
        registerDraft, replies: [reply], likedReplyIds: new Set(), myReplyId: 'r1', canWrite: true,
        draft: d.drafts.get('a1') ?? '', onChangeDraft: body => d.setDraft('a1', body),
        edit: d.edits.get('a1') ?? null,
        onStartEdit: r => d.startEdit('a1', r),
        onChangeEdit: body => d.changeEdit('a1', body),
        onEndEdit: () => d.endEdit('a1'),
        onToggleLike() {}, onOpenModeration() {}, onRequestDelete() {},
        onSave: async () => true,
      });
    }
    await React.act(async () => { root = renderer.create(React.createElement(HoroscopeDateProvider, null, React.createElement(Screen))); });
    t.after(() => React.act(async () => root.unmount()));
    const inputs = () => root.root.findAllByType('TextInput');
    assert.equal(inputs().length, 0);
    await React.act(async () => root.root.findByType('ReplyItem').props.onEdit());
    assert.equal(inputs()[0].props.value, '원래 답글');
    await React.act(async () => inputs()[0].props.onChangeText('고친 답글'));
    await React.act(async () => setOpen(false));
    latest = '2026-12-22';
    await React.act(async () => resume('active'));
    assert.equal(day, '2026-12-21');

    // 접힌 채로 자정을 넘겨 수정 기한이 지난 뒤 다음 방송이 확인된다.
    editable = false;
    latest = '2026-12-23';
    await React.act(async () => resume('active'));
    assert.equal(day, latest);
    assert.equal(root.root.findAllByType('TextInput').length, 0);
  });

  test(platform + ' 답글 수정을 저장하면 수정 상태와 방송일을 해제한다', async t => {
    const rn = { Platform: {}, Pressable: 'Pressable', Text: 'Text', TextInput: 'TextInput', View: 'View', StyleSheet: { create: s => s } };
    const { ReplyComposer } = load(src + 'components/daily-question/ReplyComposer.tsx', {
      'react-native': rn, '@/src/constants/design': { colors: {}, radius: {}, spacing: {} },
    });
    const { ReplyThread } = load(src + 'components/daily-question/ReplyThread.tsx', {
      'react-native': rn,
      '@/src/constants/design': { colors: {}, radius: {}, spacing: {} },
      '@/src/components/daily-question/ReplyComposer': { ReplyComposer },
      '@/src/components/daily-question/ReplyItem': { ReplyItem: 'ReplyItem' },
      '@ohaasa/shared/lib/questionAnswers': { canEditByCreatedAt: () => true },
    });
    const { useReplyDrafts } = load('hooks/useReplyDrafts.ts', { '../lib/questionAnswers': { canEditByCreatedAt: () => true } });
    const reply = { id: 'r1', body: '원래 답글', created_at: '2026-12-21T00:00:00Z', author_hash: 'h' };
    let root, active = [], saved = false;
    function Feed() {
      const d = useReplyDrafts('2026-12-21');
      active.push(d.hasDrafts);
      return React.createElement(ReplyThread, {
        registerDraft: () => () => {}, replies: [reply], likedReplyIds: new Set(), myReplyId: 'r1', canWrite: true,
        draft: '', onChangeDraft() {},
        edit: d.edits.get('a1') ?? null,
        onStartEdit: r => d.startEdit('a1', r),
        onChangeEdit: body => d.changeEdit('a1', body),
        onEndEdit: () => d.endEdit('a1'),
        onToggleLike() {}, onOpenModeration() {}, onRequestDelete() {},
        onSave: async () => saved,
      });
    }
    await React.act(async () => { root = renderer.create(React.createElement(Feed)); });
    t.after(() => React.act(async () => root.unmount()));
    await React.act(async () => root.root.findByType('ReplyItem').props.onEdit());
    await React.act(async () => root.root.findByType('TextInput').props.onChangeText('고친 답글'));
    const submit = () => root.root.findAllByType('Pressable').at(-1).props.onPress();
    await React.act(submit);
    assert.equal(root.root.findByType('TextInput').props.value, '고친 답글');
    assert.equal(active.at(-1), true);
    saved = true;
    await React.act(submit);
    assert.equal(root.root.findAllByType('TextInput').length, 0);
    assert.equal(active.at(-1), false);
  });

  // 화면 배선까지 본다 — 하위 컴포넌트와 데이터 훅만 스텁이고 DailyQuestionView·초안·방송일 훅은 실제 코드다.
  const root = v => v.root.root;

  // world: 피드·답글 조회 결과. 바꾼 뒤 rerender()하면 훅이 새 결과를 돌려준 것처럼 다시 그린다.
  // snapshot을 지정하지 않으면 지금 목록 그대로 끝난 전체 조회로 본다.
  async function mountQuestionView(t, { typeOnMine = true, world: init = {}, realThread = false, repliesHook = null } = {}) {
    const date = '2026-12-21';
    const mine = { existing: { body: '내 답변', visibility: 'public', createdAt: date + 'T00:00:00Z' }, answerId: 'a-mine' };
    const world = {
      others: [], snapshot: undefined, fetchedFor: undefined,
      myReplyIdByAnswer: new Map(), repliesByAnswer: new Map(), toasts: [], blocked: [], saves: [], ...init,
    };
    const feedAnswers = () => [
      ...(mine.answerId ? [{ id: mine.answerId, author_hash: 'h', body: '내 답변', zodiac_sign: 'aries', like_count: 0 }] : []),
      ...world.others,
    ];
    const draftDates = [];
    const toast = { showToast(m) { world.toasts.push(m); }, toastProps: {} };
    // 끝난 조회 대상도 실제 훅처럼 조회가 끝날 때만 새 Set이 된다.
    let fetchedForCache = null;
    const fetchedForOf = ids => {
      if (fetchedForCache?.key !== ids.join(',')) fetchedForCache = { key: ids.join(','), set: new Set(ids) };
      return fetchedForCache.set;
    };
    const explicit = {
      'react': React,
      '@ohaasa/shared/hooks/useCommunityDraftDate': { useCommunityDraftDate },
      '@ohaasa/shared/hooks/useReplyDrafts': load('hooks/useReplyDrafts.ts', { '../lib/questionAnswers': { canEditByCreatedAt: () => true } }),
      'expo-router': { router: { back() {} } },
      'expo-linear-gradient': { LinearGradient: 'LinearGradient' },
      '@expo/vector-icons': { Feather: 'Feather' },
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
      'react-native': {
        ActivityIndicator: 'ActivityIndicator', KeyboardAvoidingView: 'KeyboardAvoidingView', Pressable: 'Pressable',
        RefreshControl: 'RefreshControl', ScrollView: 'ScrollView', Text: 'Text', TouchableWithoutFeedback: 'TouchableWithoutFeedback', View: 'View',
        Keyboard: { addListener: () => ({ remove() {} }), dismiss() {} },
        Platform: { OS: platform, select: o => o[platform] ?? o.default },
        StyleSheet: { create: s => s },
        useWindowDimensions: () => ({ width: 400, height: 800 }),
      },
      '@/src/constants/design': { colors: {}, spacing: {}, gradients: { screen: ['#fff', '#fff'] } },
      '@ohaasa/shared/constants/dailyQuestions': { getQuestionByDate: () => '질문' },
      '@ohaasa/shared/hooks/useAnswerFeed': { useAnswerFeed: () => ({
        answers: feedAnswers(),
        snapshot: world.snapshot !== undefined ? world.snapshot
          : { date, scope: 'all', ids: new Set(feedAnswers().map(a => a.id)), complete: true },
        likedIds: new Set(), myAnswerId: mine.answerId, toggleLike() {}, report: async () => ({ ok: true }),
        blockAuthor(hash) { world.blocked.push(hash); }, blockedAuthors: new Set(), loading: false, error: null, likesStatus: 'ready', refetch() {},
      }) },
      '@/src/hooks/useAnswerReplies': { useAnswerReplies: ids => ({
        repliesByAnswer: world.repliesByAnswer, likedReplyIds: new Set(), myReplyIdByAnswer: world.myReplyIdByAnswer, loaded: true, loading: false,
        fetchedFor: world.fetchedFor !== undefined ? world.fetchedFor : fetchedForOf(ids),
        saveReply: async (...args) => { world.saves.push(args); return typeof world.saveResult === 'function' ? world.saveResult(...args) : world.saveResult ?? { status: 'saved' }; }, deleteReply: async () => true, toggleReplyLike() {}, reportReply: async () => ({ ok: true }), refetch() {},
      }) },
      '@/src/hooks/useNewReplyBadge': { useNewReplyBadge: () => 0 },
      '@/src/hooks/useQuestionAnswerForm': { useQuestionAnswerForm: () => ({
        form: { body: '내 답변', visibility: 'private' }, setForm() {}, hasDraft: false, isSaving: false, isLoaded: true,
        existingAnswer: mine.existing,
        // 비공개로 저장·삭제하면 서버 행이 사라져 피드의 내 답변 id도 없어진다.
        save: async () => { mine.existing = { ...mine.existing, visibility: 'private' }; mine.answerId = null; return mine.existing; },
        remove: async () => { mine.existing = null; mine.answerId = null; return true; },
      }) },
      // 실제 훅처럼 showToast 참조를 고정한다 — 매 렌더 바뀌면 그에 걸린 effect가 렌더마다 돌아 재실행 조건을 시험할 수 없다.
      '@ohaasa/shared/hooks/useToast': { useToast: () => toast },
      '@ohaasa/shared/hooks/useZodiac': { useZodiac: () => ({ zodiacSign: 'aries' }) },
      '@ohaasa/shared/lib/contentFilter': { CONTENT_FILTER_MESSAGE: '', containsObjectionableContent: () => false },
      '@ohaasa/shared/lib/questionAnswers': { canEditByCreatedAt: createdAt => createdAt !== 'expired' },
      '@/src/lib/communityBlockQueue': { queueCommunityBlock: async () => {}, flushCommunityBlocks: async () => {} },
      '@ohaasa/shared/lib/storage': { getOrCreateDeviceId: async () => 'device' },
      setTimeout,
    };
    if (repliesHook) explicit['@/src/hooks/useAnswerReplies'] = repliesHook;
    if (realThread) {
      const rn = { Platform: {}, Pressable: 'Pressable', Text: 'Text', TextInput: 'TextInput', View: 'View', StyleSheet: { create: s => s } };
      const design = { '@/src/constants/design': { colors: {}, radius: {}, spacing: {} } };
      const { ReplyComposer } = load(src + 'components/daily-question/ReplyComposer.tsx', { 'react-native': rn, ...design });
      explicit['@/src/components/daily-question/ReplyThread'] = load(src + 'components/daily-question/ReplyThread.tsx', {
        'react-native': rn, ...design,
        '@/src/components/daily-question/ReplyComposer': { ReplyComposer },
        '@/src/components/daily-question/ReplyItem': { ReplyItem: 'ReplyItem' },
        '@ohaasa/shared/lib/questionAnswers': { canEditByCreatedAt: createdAt => createdAt !== 'expired' },
      });
    }
    const stubs = new Proxy({}, { get: (_, name) => (typeof name === 'string' ? name : undefined) });
    const modules = new Proxy(explicit, {
      get: (target, id) => target[id] ?? (typeof id === 'string' && id.startsWith('@/src/components/') ? stubs : undefined),
    });
    const { DailyQuestionView } = load(src + 'components/daily-question/DailyQuestionView.tsx', modules);
    let root;
    const element = () => React.createElement(DailyQuestionView, {
      date, chrome: 'tab', onDraftDateChange: d => draftDates.push(d),
    });
    await React.act(async () => { root = renderer.create(element()); });
    t.after(() => React.act(async () => root.unmount()));
    const rerender = () => React.act(async () => root.update(element()));
    const card = () => root.root.findByType('MyAnswerCard');
    const answerCard = id => root.root.findAll(n => n.type === 'AnswerCard' && n.props.answer.id === id)[0];
    const threadType = realThread ? explicit['@/src/components/daily-question/ReplyThread'].ReplyThread : 'ReplyThread';
    const thread = id => answerCard(id).findByType(threadType);
    if (typeOnMine) {
      await React.act(async () => card().props.replies.thread.props.onChangeDraft('내 답변에 단 답글 초안'));
      assert.equal(draftDates.at(-1), date);
    }
    return { root, card, thread, answerCard, draftDates, world, rerender, date };
  }

  test(platform + ' 답글 초안이 남은 내 답변을 삭제하면 방송일을 해제한다', async t => {
    const { root, card, draftDates } = await mountQuestionView(t);
    await React.act(async () => card().props.onDelete());
    const dialog = root.root.findAllByType('ConfirmDialog').find(d => d.props.visible);
    await React.act(async () => { dialog.props.onConfirm(); });
    assert.equal(draftDates.at(-1), null);
  });

  test(platform + ' 답글 초안이 남은 내 답변을 비공개로 저장하면 방송일을 해제한다', async t => {
    const { root, card, draftDates } = await mountQuestionView(t);
    await React.act(async () => card().props.onEdit());
    const label = root.root.findAll(n => n.type === 'Text' && n.props.children === '수정하기')[0];
    let button = label.parent;
    while (button.type !== 'Pressable') button = button.parent;
    await React.act(async () => { await button.props.onPress(); });
    assert.equal(draftDates.at(-1), null);
  });

  const other = { id: 'a-other', author_hash: 'h-other', body: '다른 답변', zodiac_sign: 'leo', like_count: 0 };

  const known = (v, reply) => {
    v.world.myReplyIdByAnswer = new Map([[reply.answer_id, reply.id]]);
    v.world.repliesByAnswer = new Map([[reply.answer_id, [reply]]]);
  };

  test(platform + ' 새 답글이 기존 내 답글에 막히면 덮어쓰지 않고 쓰던 본문을 그 답글의 수정으로 옮긴다', async t => {
    const existing = { id: 'r-old', answer_id: 'a-other', body: '예전 답글', created_at: '2026-12-21T01:00:00Z', author_hash: 'me', like_count: 0 };
    const v = await mountQuestionView(t, { typeOnMine: false, world: { others: [other] } });
    // 답글 조회가 실패해 내 답글을 모르는 상태 — 새 작성창이 열려 있다.
    v.world.saveResult = () => { known(v, existing); return { status: 'exists', reply: existing, hidden: false }; };
    await React.act(async () => v.thread('a-other').props.onChangeDraft('새로 쓴 답글'));
    let ok;
    await React.act(async () => { ok = await v.thread('a-other').props.onSave('새로 쓴 답글', null); });

    assert.equal(ok, false);
    assert.deepEqual(v.world.saves.at(-1), ['a-other', '새로 쓴 답글', null]);
    assert.equal(v.thread('a-other').props.draft, '');
    assert.equal(v.thread('a-other').props.edit.replyId, 'r-old');
    assert.equal(v.thread('a-other').props.edit.body, '새로 쓴 답글');
    assert.match(v.world.toasts.at(-1), /수정으로 옮겼어요/);
    assert.equal(v.draftDates.at(-1), v.date);

    // 옮긴 수정을 저장하면 그 답글 id로 고친다.
    v.world.saveResult = { status: 'failed' };
    await React.act(async () => { await v.thread('a-other').props.onSave('새로 쓴 답글', 'r-old'); });
    assert.deepEqual(v.world.saves.at(-1), ['a-other', '새로 쓴 답글', 'r-old']);

    // 옮긴 수정에도 작성자가 기록돼, 같은 작성자의 다른 답변에서 차단해도 정리된다.
    v.world.others = [other, { ...other, id: 'a-third' }];
    await v.rerender();
    await React.act(async () => v.answerCard('a-third').props.onOpenModeration());
    await React.act(async () => { await root(v).findByType('AnswerModerationSheet').props.onBlock(); });
    assert.equal(v.draftDates.at(-1), null);
  });

  test(platform + ' 기존 답글을 받아 오지 못하면 쓰던 본문을 남기고, 다시 조회해 내 답글이 확인되면 수정으로 옮긴다', async t => {
    const existing = { id: 'r-old', answer_id: 'a-other', body: '예전 답글', created_at: '2026-12-21T01:00:00Z', author_hash: 'me', like_count: 0 };
    const v = await mountQuestionView(t, { typeOnMine: false, realThread: true, world: {
      others: [other], fetchedFor: null, saveResult: { status: 'exists', reply: null, hidden: false },
    } });
    const input = () => v.answerCard('a-other').findAllByType('TextInput');
    await React.act(async () => input()[0].props.onChangeText('새로 쓴 답글'));
    await React.act(async () => v.answerCard('a-other').findAllByType('Pressable').at(-1).props.onPress());
    assert.equal(v.world.toasts.at(-1), '답글을 저장하지 못했어요. 잠시 후 다시 시도해 주세요');
    assert.equal(v.thread('a-other').props.draft, '새로 쓴 답글');
    assert.equal(input()[0].props.value, '새로 쓴 답글');
    assert.equal(v.draftDates.at(-1), v.date);

    // 이어진 재조회가 성공해 내 답글이 확인됐다.
    known(v, existing);
    v.world.fetchedFor = undefined;
    await v.rerender();
    assert.equal(v.thread('a-other').props.edit.replyId, 'r-old');
    assert.equal(input()[0].props.value, '새로 쓴 답글');
    assert.match(v.world.toasts.at(-1), /수정으로 옮겼어요/);
    assert.equal(v.draftDates.at(-1), v.date);
  });

  test(platform + ' 답글 조회 대상이 아닌 답변의 새 답글 초안은 내 답글 id가 남아 있어도 정리하지 않는다', async t => {
    const v = await mountQuestionView(t, { typeOnMine: false, world: { others: [other], fetchedFor: null } });
    await React.act(async () => v.thread('a-other').props.onChangeDraft('새로 쓴 답글'));
    // 끝난 조회는 a-mine만 대상으로 했다. a-other의 내 답글 id는 그 조회의 결과가 아니다.
    v.world.fetchedFor = new Set(['a-mine']);
    v.world.myReplyIdByAnswer = new Map([['a-other', 'r-old']]);
    await v.rerender();
    assert.equal(v.thread('a-other').props.draft, '새로 쓴 답글');
    assert.equal(v.draftDates.at(-1), v.date);
  });

  test(platform + ' 내 답글 삭제가 끝나기 전에 새 답글을 저장해도 옛 답글에 막히지 않고 저장된다 (실제 답글 훅)', async t => {
    const old = { id: 'r-old', answer_id: 'a-other', body: '예전 답글', created_at: 'expired', author_hash: 'me', like_count: 0 };
    let server = [old];
    const pending = [];
    const deleteGate = deferred();
    const real = load(src + 'hooks/useAnswerReplies.ts', {
      '@ohaasa/shared/lib/contentFilter': { containsObjectionableContent: () => false },
      '@ohaasa/shared/lib/moderation': { getHiddenReplyIds: async () => new Set() },
      '@ohaasa/shared/lib/supabase': {
        REPLY_FETCH_LIMIT: 1000,
        fetchRepliesForAnswers: ids => { const snap = server.filter(r => ids.includes(r.answer_id)); const d = deferred(); pending.push(() => d.resolve(snap)); return d.promise; },
        fetchMyReplyIds: async () => new Map(server.map(r => [r.answer_id, r.id])),
        fetchMyLikedReplyIds: async () => new Set(),
        deletePublicReply: async id => { await deleteGate.promise; server = server.filter(r => r.id !== id); return true; },
        insertPublicReply: async (answerId, deviceId, sign, body) => {
          if (server.some(r => r.answer_id === answerId)) return { status: 'exists' };
          const reply = { id: 'r-new', answer_id: answerId, body, created_at: '2026-12-21T02:00:00Z', author_hash: 'me', like_count: 0 };
          server = [...server, reply];
          return { status: 'saved', reply };
        },
        fetchMyReply: async answerId => {
          const reply = server.find(r => r.answer_id === answerId);
          return reply ? { reply, hidden: false } : null;
        },
      },
      setTimeout,
    });
    let hook;
    const repliesHook = { useAnswerReplies: (...args) => (hook = real.useAnswerReplies(...args)) };
    const v = await mountQuestionView(t, { typeOnMine: false, repliesHook, world: { others: [other] } });
    while (hook.fetchedFor === null) await React.act(async () => pending.at(-1)());
    assert.equal(v.thread('a-other').props.myReplyId, 'r-old');

    // 지우기를 눌렀다. 화면에서는 바로 사라지고 새 작성창이 열리지만 서버 응답은 늦다.
    let deleting;
    await React.act(async () => { deleting = hook.deleteReply('r-old'); });
    assert.equal(v.thread('a-other').props.myReplyId, null);
    await React.act(async () => v.thread('a-other').props.onChangeDraft('새로 쓴 답글'));
    let saving;
    await React.act(async () => { saving = v.thread('a-other').props.onSave('새로 쓴 답글', null); });
    await React.act(async () => { deleteGate.resolve(); await deleting; });
    let ok;
    await React.act(async () => { ok = await saving; });

    assert.equal(ok, true);
    assert.equal(server.map(r => r.body).join(','), '새로 쓴 답글');
    assert.equal(v.thread('a-other').props.draft, '');
    assert.equal(v.thread('a-other').props.myReplyId, 'r-new');
    assert.equal(v.thread('a-other').props.replies.map(r => r.id).join(','), 'r-new');
    assert.equal(v.world.toasts.length, 0);
  });

  test(platform + ' 신고로 숨겨진 내 답글을 안내의 삭제 버튼으로 지우면 서버에서 지우고 새 작성창을 연다 (실제 답글 훅)', async t => {
    // 숨겨진 답글은 공개 목록에는 없고 내 답글 id 조회에만 나온다.
    let server = [{ id: 'r-hidden', answer_id: 'a-other' }];
    const deletes = [];
    const real = load(src + 'hooks/useAnswerReplies.ts', {
      '@ohaasa/shared/lib/contentFilter': { containsObjectionableContent: () => false },
      '@ohaasa/shared/lib/moderation': { getHiddenReplyIds: async () => new Set() },
      '@ohaasa/shared/lib/supabase': {
        REPLY_FETCH_LIMIT: 1000,
        fetchRepliesForAnswers: async () => [],
        fetchMyReplyIds: async () => new Map(server.map(r => [r.answer_id, r.id])),
        fetchMyLikedReplyIds: async () => new Set(),
        deletePublicReply: async (id, deviceId) => { deletes.push(id + '|' + deviceId); server = server.filter(r => r.id !== id); return true; },
      },
      setTimeout,
    });
    const v = await mountQuestionView(t, { typeOnMine: false, realThread: true, world: { others: [other] }, repliesHook: real });
    const card = () => v.answerCard('a-other');
    const texts = () => card().findAllByType('Text').map(n => n.props.children);
    assert.ok(texts().includes('신고가 누적되어 내 답글이 숨겨졌어요'));
    assert.equal(card().findAllByType('TextInput').length, 0);

    const label = card().findAll(n => n.type === 'Text' && n.props.children === '삭제')[0];
    let button = label.parent;
    while (button.type !== 'Pressable') button = button.parent;
    await React.act(async () => button.props.onPress());
    const dialog = v.root.root.findAllByType('ConfirmDialog').find(d => d.props.visible);
    await React.act(async () => { await dialog.props.onConfirm(); });

    assert.equal(deletes.join(','), 'r-hidden|device');
    assert.equal(v.world.toasts.at(-1), '삭제했어요');
    assert.equal(texts().includes('신고가 누적되어 내 답글이 숨겨졌어요'), false);
    assert.equal(card().findAllByType('TextInput').length, 1);
  });

  test(platform + ' 저장하는 동안 조회가 끝나 내 답글이 확인되고 저장이 실패하면, 저장이 끝난 뒤 초안을 정리한다', async t => {
    const existing = { id: 'r-old', answer_id: 'a-other', body: '예전 답글', created_at: 'expired', author_hash: 'me', like_count: 0 };
    const v = await mountQuestionView(t, { typeOnMine: false, world: { others: [other], fetchedFor: null } });
    const pendingSave = deferred();
    v.world.saveResult = () => pendingSave.promise;
    await React.act(async () => v.thread('a-other').props.onChangeDraft('새로 쓴 답글'));
    let saving;
    await React.act(async () => { saving = v.thread('a-other').props.onSave('새로 쓴 답글', null); });

    // 저장 응답을 기다리는 동안 새로고침이 끝났다. 저장 중이라 이때는 정리하지 않는다.
    known(v, existing);
    v.world.fetchedFor = undefined;
    await v.rerender();
    assert.equal(v.thread('a-other').props.draft, '새로 쓴 답글');

    await React.act(async () => { pendingSave.resolve({ status: 'failed' }); await saving; });
    assert.equal(v.thread('a-other').props.draft, '');
    assert.equal(v.world.toasts.at(-1), '이 답변에는 이미 남긴 답글이 있어 쓰던 내용은 지웠어요');
    assert.equal(v.draftDates.at(-1), null);
  });

  test(platform + ' 조회 실패 중에 쓴 초안은 다시 조회해 고칠 수 없는 내 답글이 확인되면 비우고 방송일을 놓아 준다', async t => {
    const existing = { id: 'r-old', answer_id: 'a-other', body: '예전 답글', created_at: 'expired', author_hash: 'me', like_count: 0 };
    for (const visible of [true, false]) {
      const v = await mountQuestionView(t, { typeOnMine: false, realThread: true, world: { others: [other], fetchedFor: null } });
      await React.act(async () => v.answerCard('a-other').findByType('TextInput').props.onChangeText('새로 쓴 답글'));
      assert.equal(v.draftDates.at(-1), v.date);

      // 저장하지 않고 당겨서 새로고침 — 이번에는 성공한다. 숨겨진 답글이면 목록에는 없다.
      v.world.myReplyIdByAnswer = new Map([['a-other', 'r-old']]);
      v.world.repliesByAnswer = visible ? new Map([['a-other', [existing]]]) : new Map();
      v.world.fetchedFor = undefined;
      await v.rerender();
      assert.equal(v.answerCard('a-other').findAllByType('TextInput').length, 0);
      assert.equal(v.thread('a-other').props.draft, '');
      assert.equal(v.world.toasts.at(-1), '이 답변에는 이미 남긴 답글이 있어 쓰던 내용은 지웠어요');
      assert.equal(v.draftDates.at(-1), null);
    }
  });

  test(platform + ' 막힌 기존 답글을 고칠 수 없으면 초안을 비우고 방송일을 놓아 준다', async t => {
    const base = { id: 'r-old', answer_id: 'a-other', body: '예전 답글', created_at: '2026-12-21T01:00:00Z', author_hash: 'me', like_count: 0 };
    for (const result of [
      { status: 'exists', reply: { ...base, created_at: 'expired' }, hidden: false },
      { status: 'exists', reply: base, hidden: true },
    ]) {
      const v = await mountQuestionView(t, { typeOnMine: false, world: { others: [other], saveResult: result } });
      await React.act(async () => v.thread('a-other').props.onChangeDraft('새로 쓴 답글'));
      assert.equal(v.draftDates.at(-1), v.date);
      await React.act(async () => { await v.thread('a-other').props.onSave('새로 쓴 답글', null); });
      assert.equal(v.thread('a-other').props.draft, '');
      assert.equal(v.thread('a-other').props.edit, null);
      assert.equal(v.world.toasts.at(-1), '이 답변에는 이미 남긴 답글이 있어 쓰던 내용은 지웠어요');
      assert.equal(v.draftDates.at(-1), null);
    }
  });

  test(platform + ' 막힌 기존 답글과 같은 본문이면 이미 저장된 것으로 본다', async t => {
    const existing = { id: 'r-old', answer_id: 'a-other', body: '새로 쓴 답글', created_at: '2026-12-21T01:00:00Z', author_hash: 'me', like_count: 0 };
    const v = await mountQuestionView(t, { typeOnMine: false, world: { others: [other] } });
    v.world.saveResult = () => { known(v, existing); return { status: 'exists', reply: existing, hidden: false }; };
    await React.act(async () => v.thread('a-other').props.onChangeDraft('새로 쓴 답글'));
    let ok;
    await React.act(async () => { ok = await v.thread('a-other').props.onSave('새로 쓴 답글', null); });
    assert.equal(ok, true);
    assert.equal(v.thread('a-other').props.draft, '');
    assert.equal(v.thread('a-other').props.edit, null);
    assert.equal(v.draftDates.at(-1), null);
  });

  test(platform + ' 내 답변 카드의 답글 수정은 고치던 답글 id로 저장한다', async t => {
    const v = await mountQuestionView(t, { typeOnMine: false });
    await React.act(async () => { await v.card().props.replies.thread.props.onSave('고친 답글', 'r9'); });
    assert.deepEqual(v.world.saves.at(-1), ['a-mine', '고친 답글', 'r9']);
  });

  test(platform + ' 고치던 답글이 다른 기기에서 지워졌으면 다시 만들지 않고 본문을 새 답글 초안으로 옮긴다', async t => {
    const mineReply = { id: 'r-mine', answer_id: 'a-other', body: '원래 답글', created_at: '2026-12-21T01:00:00Z', author_hash: 'me', like_count: 0 };
    const v = await mountQuestionView(t, { typeOnMine: false, world: { others: [other] } });
    known(v, mineReply);
    await v.rerender();
    await React.act(async () => v.thread('a-other').props.onStartEdit(mineReply));
    await React.act(async () => v.thread('a-other').props.onChangeEdit('고친 본문'));
    v.world.saveResult = () => {
      v.world.myReplyIdByAnswer = new Map();
      v.world.repliesByAnswer = new Map();
      // 답글 조회가 끝나지 않은 상태 — 정리 effect가 아니라 저장 결과 처리가 수정을 끝내야 한다.
      v.world.fetchedFor = null;
      return { status: 'missing' };
    };
    await React.act(async () => { await v.thread('a-other').props.onSave('고친 본문', 'r-mine'); });

    assert.equal(v.thread('a-other').props.edit, null);
    assert.equal(v.thread('a-other').props.draft, '고친 본문');
    assert.match(v.world.toasts.at(-1), /삭제됐어요/);
    assert.equal(v.draftDates.at(-1), v.date);

    // 옮긴 초안에도 작성자가 기록돼, 같은 작성자의 다른 답변에서 차단해도 정리된다.
    v.world.others = [other, { ...other, id: 'a-third' }];
    await v.rerender();
    await React.act(async () => v.answerCard('a-third').props.onOpenModeration());
    await React.act(async () => { await root(v).findByType('AnswerModerationSheet').props.onBlock(); });
    assert.equal(v.draftDates.at(-1), null);
  });

  test(platform + ' 다른 사람 답변이 서버에서 사라지면 끝난 전체 조회에서만 초안을 정리한다', async t => {
    const v = await mountQuestionView(t, { typeOnMine: false, world: { others: [other] } });
    await React.act(async () => v.thread('a-other').props.onChangeDraft('남의 답변에 단 초안'));
    assert.equal(v.draftDates.at(-1), v.date);

    // 새로고침 중: 목록이 비고 조회 결과가 없다.
    v.world.others = [];
    v.world.snapshot = null;
    await v.rerender();
    assert.equal(v.draftDates.at(-1), v.date);

    // 별자리 필터 결과: 범위 밖이라 없을 뿐이다.
    v.world.snapshot = { date: v.date, scope: 'aries', ids: new Set(['a-mine']), complete: true };
    await v.rerender();
    assert.equal(v.draftDates.at(-1), v.date);

    // 상한에 걸려 잘린 전체 결과도 믿지 않는다.
    v.world.snapshot = { date: v.date, scope: 'all', ids: new Set(['a-mine']), complete: false };
    await v.rerender();
    assert.equal(v.draftDates.at(-1), v.date);

    // 끝난 전체 조회에 없으면 서버에서 지워졌거나 숨겨진 것이다.
    v.world.snapshot = { date: v.date, scope: 'all', ids: new Set(['a-mine']), complete: true };
    await v.rerender();
    assert.equal(v.draftDates.at(-1), null);
  });

  test(platform + ' 차단하면 지금 필터 밖에 있는 같은 작성자 답변의 초안도 정리한다', async t => {
    const third = { ...other, id: 'a-third', body: '같은 작성자의 다른 답변' };
    const v = await mountQuestionView(t, { typeOnMine: false, world: { others: [other] } });
    await React.act(async () => v.thread('a-other').props.onChangeDraft('필터 밖으로 사라질 초안'));

    // 필터를 바꿔 a-other는 목록에서 빠지고, 같은 작성자의 a-third만 보인다.
    v.world.others = [third];
    v.world.snapshot = { date: v.date, scope: 'leo', ids: new Set(['a-third']), complete: true };
    await v.rerender();
    assert.equal(v.draftDates.at(-1), v.date);

    await React.act(async () => v.answerCard('a-third').props.onOpenModeration());
    await React.act(async () => { await root(v).findByType('AnswerModerationSheet').props.onBlock(); });
    assert.deepEqual(v.world.blocked, ['h-other']);
    assert.equal(v.draftDates.at(-1), null);
  });

  test(platform + ' 다른 기기에서 지운 내 답글의 수정은 끝난 답글 조회에서만 정리한다', async t => {
    const reply = { id: 'r1', answer_id: 'a-other', body: '내 답글', created_at: '2026-12-21T00:00:00Z', author_hash: 'h' };
    const v = await mountQuestionView(t, { typeOnMine: false, world: {
      others: [other],
      myReplyIdByAnswer: new Map([['a-other', 'r1']]),
      repliesByAnswer: new Map([['a-other', [reply]]]),
    } });
    await React.act(async () => v.thread('a-other').props.onStartEdit(reply));
    assert.equal(v.draftDates.at(-1), v.date);

    // 답글을 다시 불러오는 중: 직전 결과를 믿을 수 없다.
    v.world.fetchedFor = null;
    v.world.myReplyIdByAnswer = new Map();
    v.world.repliesByAnswer = new Map();
    await v.rerender();
    assert.equal(v.draftDates.at(-1), v.date);

    // 조회가 끝났는데 내 답글이 없다.
    v.world.fetchedFor = undefined;
    await v.rerender();
    assert.equal(v.draftDates.at(-1), null);
  });

  test(platform + ' 신고 누적으로 숨겨진 내 답글의 수정은 스레드를 접어 둬도 정리한다', async t => {
    const reply = { id: 'r1', answer_id: 'a-other', body: '내 답글', created_at: '2026-12-21T00:00:00Z', author_hash: 'h' };
    const v = await mountQuestionView(t, { typeOnMine: false, world: {
      others: [other],
      myReplyIdByAnswer: new Map([['a-other', 'r1']]),
      repliesByAnswer: new Map([['a-other', [reply]]]),
    } });
    await React.act(async () => v.thread('a-other').props.onStartEdit(reply));
    // 내 답글 id는 그대로지만 목록에서는 빠진다(fetchMyReplyIds는 hidden_at을 거르지 않는다).
    v.world.repliesByAnswer = new Map();
    await v.rerender();
    assert.equal(v.draftDates.at(-1), null);
  });

  test(platform + ' 신고 누적으로 숨겨진 내 답변의 초안과 수정은 정리하지 않는다', async t => {
    const myReply = { id: 'r9', answer_id: 'a-mine', body: '내 답변에 단 내 답글', created_at: '2026-12-21T00:00:00Z', author_hash: 'h' };
    const v = await mountQuestionView(t);
    // 공개 목록(hidden_at IS NULL)에서는 빠졌지만 myAnswerId는 그대로다.
    v.world.snapshot = { date: v.date, scope: 'all', ids: new Set(), complete: true };
    await v.rerender();
    assert.equal(v.card().props.replies.thread.props.draft, '내 답변에 단 답글 초안');
    assert.equal(v.draftDates.at(-1), v.date);

    v.world.myReplyIdByAnswer = new Map([['a-mine', 'r9']]);
    v.world.repliesByAnswer = new Map([['a-mine', [myReply]]]);
    await v.rerender();
    await React.act(async () => v.card().props.replies.thread.props.onStartEdit(myReply));
    await v.rerender();
    assert.equal(v.card().props.replies.thread.props.edit?.replyId, 'r9');
    assert.equal(v.draftDates.at(-1), v.date);
  });

  test(platform + ' 답글 조회 대상이 아닌 답변의 수정과 다른 날짜의 피드 결과로는 정리하지 않는다', async t => {
    const reply = { id: 'r1', answer_id: 'a-other', body: '내 답글', created_at: '2026-12-21T00:00:00Z', author_hash: 'h' };
    const v = await mountQuestionView(t, { typeOnMine: false, world: {
      others: [other],
      myReplyIdByAnswer: new Map([['a-other', 'r1']]),
      repliesByAnswer: new Map([['a-other', [reply]]]),
    } });
    await React.act(async () => v.thread('a-other').props.onStartEdit(reply));

    // 필터로 a-other가 빠져 답글 조회 대상에도 없다. 내 답글이 안 보이는 건 조회하지 않았기 때문이다.
    v.world.fetchedFor = new Set(['a-mine']);
    v.world.myReplyIdByAnswer = new Map();
    v.world.repliesByAnswer = new Map();
    // 이전 날짜의 전체 결과는 지금 질문의 근거가 아니다.
    v.world.snapshot = { date: '2026-12-20', scope: 'all', ids: new Set(['a-mine']), complete: true };
    await v.rerender();
    assert.equal(v.draftDates.at(-1), v.date);
  });

  test(platform + ' 수정을 시작할 때 기록한 작성자로 필터 밖 답변의 수정도 차단 시 정리한다', async t => {
    const third = { ...other, id: 'a-third', body: '같은 작성자의 다른 답변' };
    const reply = { id: 'r1', answer_id: 'a-other', body: '내 답글', created_at: '2026-12-21T00:00:00Z', author_hash: 'h' };
    const v = await mountQuestionView(t, { typeOnMine: false, world: {
      others: [other],
      myReplyIdByAnswer: new Map([['a-other', 'r1']]),
      repliesByAnswer: new Map([['a-other', [reply]]]),
    } });
    await React.act(async () => v.thread('a-other').props.onStartEdit(reply));
    v.world.others = [third];
    v.world.snapshot = { date: v.date, scope: 'leo', ids: new Set(['a-third']), complete: true };
    v.world.fetchedFor = new Set(['a-mine', 'a-third']);
    await v.rerender();
    assert.equal(v.draftDates.at(-1), v.date);

    await React.act(async () => v.answerCard('a-third').props.onOpenModeration());
    await React.act(async () => { await root(v).findByType('AnswerModerationSheet').props.onBlock(); });
    assert.equal(v.draftDates.at(-1), null);
  });

  if (platform === 'android') {
    test('android 작성자 해시가 비어 있으면 차단하지 않고 안내하며 초안을 지우지 않는다', async t => {
      const anonymous = { ...other, id: 'a-anon', author_hash: '' };
      const v = await mountQuestionView(t, { typeOnMine: false, world: { others: [other, anonymous] } });
      await React.act(async () => v.thread('a-other').props.onChangeDraft('지켜야 할 초안'));
      await React.act(async () => v.answerCard('a-anon').props.onOpenModeration());
      await React.act(async () => { await root(v).findByType('AnswerModerationSheet').props.onBlock(); });
      assert.deepEqual(v.world.blocked, []);
      assert.match(v.world.toasts.at(-1), /작성자 정보를 확인하지 못했어요/);
      assert.equal(v.draftDates.at(-1), v.date);
    });
  }
}

// 화면 테스트는 피드·답글 훅을 모킹하므로, 훅이 "끝난 조회"만 스냅샷으로 내보내는지 따로 본다.
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

test('피드 스냅샷은 끝난 조회에만 생기고 상한에 걸리면 완전하지 않다고 표시한다', async t => {
  const pending = [];
  const { useAnswerFeed } = load('hooks/useAnswerFeed.ts', {
    '../lib/moderation': { getBlockedAuthors: async () => new Set(), getHiddenAnswerIds: async () => new Set() },
    '../lib/supabase': {
      ANSWER_FETCH_LIMIT: 2,
      fetchPublicAnswers: () => { const d = deferred(); pending.push(d); return d.promise; },
      fetchMyAnswerId: async () => null,
      fetchMyLikedAnswerIds: async () => new Set(),
    },
  });
  let feed;
  function Probe({ scope }) { feed = useAnswerFeed('2026-12-21', scope, 'latest', 'device'); return null; }
  let root;
  await React.act(async () => { root = renderer.create(React.createElement(Probe, { scope: 'all' })); });
  t.after(() => React.act(async () => root.unmount()));
  assert.equal(feed.snapshot, null);

  await React.act(async () => pending.at(-1).resolve([{ id: 'a1', author_hash: 'h1' }]));
  assert.deepEqual([...feed.snapshot.ids], ['a1']);
  assert.equal(feed.snapshot.scope, 'all');
  assert.equal(feed.snapshot.complete, true);

  // 다시 불러오는 동안에는 직전 결과를 내보내지 않는다.
  await React.act(async () => feed.refetch());
  assert.equal(feed.snapshot, null);
  await React.act(async () => pending.at(-1).resolve([{ id: 'a1', author_hash: 'h1' }, { id: 'a2', author_hash: 'h2' }]));
  assert.equal(feed.snapshot.complete, false);

  // 범위를 바꾸면 그 범위의 조회가 끝날 때까지 비운다.
  await React.act(async () => root.update(React.createElement(Probe, { scope: 'leo' })));
  assert.equal(feed.snapshot, null);
  await React.act(async () => pending.at(-1).resolve([]));
  assert.equal(feed.snapshot.scope, 'leo');
});

for (const platform of ['ios', 'android']) {
  test(platform + ' 답글 조회 대상은 끝난 조회에만 생기고 상한에 걸리면 비운다', async t => {
    const pending = [];
    const { useAnswerReplies } = load('../../../apps/' + platform + '/src/hooks/useAnswerReplies.ts', {
      '@ohaasa/shared/lib/contentFilter': { containsObjectionableContent: () => false },
      '@ohaasa/shared/lib/moderation': { getHiddenReplyIds: async () => new Set() },
      '@ohaasa/shared/lib/supabase': {
        REPLY_FETCH_LIMIT: 2,
        fetchRepliesForAnswers: () => { const d = deferred(); pending.push(d); return d.promise; },
        fetchMyReplyIds: async () => new Map(),
        fetchMyLikedReplyIds: async () => new Set(),
      },
    });
    let replies;
    function Probe({ ids }) { replies = useAnswerReplies(ids, 'device', 'aries', new Set()); return null; }
    let root;
    await React.act(async () => { root = renderer.create(React.createElement(Probe, { ids: ['a1'] })); });
    t.after(() => React.act(async () => root.unmount()));
    assert.equal(replies.fetchedFor, null);

    await React.act(async () => pending.at(-1).resolve([]));
    assert.deepEqual([...replies.fetchedFor], ['a1']);

    await React.act(async () => root.update(React.createElement(Probe, { ids: ['a1', 'a2'] })));
    assert.equal(replies.fetchedFor, null);
    await React.act(async () => pending.at(-1).resolve([
      { id: 'r1', answer_id: 'a1', author_hash: 'x' }, { id: 'r2', answer_id: 'a2', author_hash: 'y' },
    ]));
    assert.equal(replies.fetchedFor, null);
  });
}

for (const platform of ['ios', 'android']) {
  test(platform + ' 답글 조회가 실패하면 직전 답글을 유지하고 조회 대상을 비운다', async t => {
    const pending = [];
    const { useAnswerReplies } = load('../../../apps/' + platform + '/src/hooks/useAnswerReplies.ts', {
      '@ohaasa/shared/lib/contentFilter': { containsObjectionableContent: () => false },
      '@ohaasa/shared/lib/moderation': { getHiddenReplyIds: async () => new Set() },
      '@ohaasa/shared/lib/supabase': {
        REPLY_FETCH_LIMIT: 1000,
        fetchRepliesForAnswers: () => { const d = deferred(); pending.push(d); return d.promise; },
        fetchMyReplyIds: async () => new Map([['a1', 'r1']]),
        fetchMyLikedReplyIds: async () => new Set(),
      },
    });
    let replies;
    function Probe() { replies = useAnswerReplies(['a1'], 'device', 'aries', new Set()); return null; }
    let root;
    await React.act(async () => { root = renderer.create(React.createElement(Probe)); });
    t.after(() => React.act(async () => root.unmount()));
    await React.act(async () => pending.at(-1).resolve([{ id: 'r1', answer_id: 'a1', author_hash: 'h' }]));
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r1');

    await React.act(async () => replies.refetch());
    await React.act(async () => { pending.at(-1).promise.catch(() => {}); pending.at(-1).resolve(Promise.reject(new Error('offline'))); });
    assert.equal(replies.loading, false);
    assert.equal(replies.fetchedFor, null);
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r1');
    assert.equal(replies.repliesByAnswer.get('a1').map(r => r.id).join(','), 'r1');
  });
}

test('답글 초안 훅은 빈 작성자 해시를 무시하고, 비운 초안의 작성자 기록은 지운다', async t => {
  const { useReplyDrafts } = load('hooks/useReplyDrafts.ts', { '../lib/questionAnswers': { canEditByCreatedAt: () => true } });
  let d;
  function Probe() { d = useReplyDrafts('2026-12-21'); return null; }
  let root;
  await React.act(async () => { root = renderer.create(React.createElement(Probe)); });
  t.after(() => React.act(async () => root.unmount()));

  await React.act(async () => d.setDraft('a1', '해시 없는 답변의 초안', ''));
  await React.act(async () => d.clearByAuthor(''));
  assert.equal(d.drafts.get('a1'), '해시 없는 답변의 초안');

  // 작성자 h로 쓰다가 비운 뒤, 작성자 기록 없이 다시 쓴 초안은 h를 차단해도 남아야 한다.
  await React.act(async () => d.setDraft('a2', '첫 초안', 'h'));
  await React.act(async () => d.setDraft('a2', ''));
  await React.act(async () => d.setDraft('a2', '다시 쓴 초안'));
  await React.act(async () => d.clearByAuthor('h'));
  assert.equal(d.drafts.get('a2'), '다시 쓴 초안');
});

test('답글 조회 함수는 실패를 빈 결과로 삼키지 않고 던진다', async () => {
  const source = readFileSync(path.resolve(__dirname, '../../../../../packages/shared/src/lib/supabase.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  // 어떤 쿼리 체인이든 마지막에 오류로 끝나는 가짜 클라이언트.
  const failing = new Proxy({}, {
    get: (_, key) => key === 'then'
      ? resolve => resolve({ data: null, error: { message: 'offline' } })
      : () => failing,
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    process: { env: {} },
    console: { warn() {}, log() {}, error() {} },
    require: id => ({
      '@supabase/supabase-js': { createClient: () => failing },
      './storage': {},
    })[id] ?? require(id),
  });
  await assert.rejects(exports.fetchRepliesForAnswers(['a1']));
  await assert.rejects(exports.fetchMyReplyIds(['a1'], 'device'));
});

for (const platform of ['ios', 'android']) {
  test(platform + ' 답글 저장은 새 답글은 insert, 수정은 update로 나누고 막힌 결과를 목록에 반영한다', async t => {
    const calls = [];
    let fetches = 0;
    let insertResult, updateResult, mineResult;
    const { useAnswerReplies } = load('../../../apps/' + platform + '/src/hooks/useAnswerReplies.ts', {
      '@ohaasa/shared/lib/contentFilter': { containsObjectionableContent: () => false },
      '@ohaasa/shared/lib/moderation': { getHiddenReplyIds: async () => new Set() },
      '@ohaasa/shared/lib/supabase': {
        REPLY_FETCH_LIMIT: 1000,
        fetchRepliesForAnswers: async () => { fetches++; return []; },
        fetchMyReplyIds: async () => new Map(),
        fetchMyLikedReplyIds: async () => new Set(),
        insertPublicReply: async (...args) => { calls.push(['insert', ...args]); return insertResult; },
        updatePublicReply: async (...args) => { calls.push(['update', ...args]); return updateResult; },
        fetchMyReply: async () => { if (mineResult instanceof Error) throw mineResult; return mineResult; },
      },
    });
    let replies;
    function Probe() { replies = useAnswerReplies(['a1'], 'device', 'aries', new Set()); return null; }
    let root;
    await React.act(async () => { root = renderer.create(React.createElement(Probe)); });
    t.after(() => React.act(async () => root.unmount()));
    const save = async (...args) => { let out; await React.act(async () => { out = await replies.saveReply(...args); }); return out; };
    const reply = (id, body) => ({ id, answer_id: 'a1', body, author_hash: 'me', created_at: '2026-12-21T00:00:00Z' });

    insertResult = { status: 'saved', reply: reply('r-new', '새 답글') };
    assert.equal((await save('a1', ' 새 답글 ', null)).status, 'saved');
    assert.equal(calls.at(-1).join('|'), 'insert|a1|device|aries|새 답글');
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r-new');

    updateResult = { status: 'saved', reply: reply('r-new', '고친 답글') };
    assert.equal((await save('a1', '고친 답글', 'r-new')).status, 'saved');
    assert.equal(calls.at(-1).join('|'), 'update|r-new|device|aries|고친 답글');
    assert.equal(replies.repliesByAnswer.get('a1').map(r => r.body).join(','), '고친 답글');

    // 다른 기기에서 지워졌으면 목록과 내 답글 id에서 빼서 새 작성창이 열리게 한다.
    updateResult = { status: 'missing' };
    assert.equal((await save('a1', '또 고친 답글', 'r-new')).status, 'missing');
    assert.equal(replies.myReplyIdByAnswer.has('a1'), false);
    assert.equal(replies.repliesByAnswer.get('a1'), undefined);

    // 몰랐던 내 답글에 막히면 받아 와서 반영한다. 숨겨진 답글은 목록에 넣지 않는다.
    insertResult = { status: 'exists' };
    mineResult = { reply: reply('r-old', '예전 답글'), hidden: false };
    const exists = await save('a1', '새 답글', null);
    assert.equal(exists.status, 'exists');
    assert.equal(exists.reply.id, 'r-old');
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r-old');
    assert.equal(replies.repliesByAnswer.get('a1').map(r => r.id).join(','), 'r-old');

    await React.act(async () => root.update(React.createElement(Probe)));
    mineResult = { reply: reply('r-hidden', '숨겨진 답글'), hidden: true };
    await save('a1', '새 답글', null);
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r-hidden');
    assert.equal(replies.repliesByAnswer.get('a1').some(r => r.id === 'r-hidden'), false);

    // 받아 오지도 못하면 전체를 다시 불러온다.
    const before = fetches;
    mineResult = new Error('offline');
    const unknown = await save('a1', '새 답글', null);
    assert.equal(unknown.status, 'exists');
    assert.equal(unknown.reply, null);
    assert.equal(fetches, before + 1);
  });
}

// 신고로 숨겨진 내 답글(hidden)은 목록 조회에 오지 않고 내 답글 id 조회에만 온다 — 같은 경합을 두 경우 모두 확인한다.
for (const [platform, hiddenFirst] of [['ios', false], ['android', false], ['ios', true], ['android', true]]) {
  test(platform + (hiddenFirst ? ' 숨겨진 내 답글을' : '') + ' 조회하는 동안 답글을 지우거나 저장했으면 그 조회 결과는 버리고 다시 조회한다', async t => {
    const pending = [];
    // 서버 상태. 조회는 시작한 시점의 상태를 읽는다.
    let server = [];
    let deleteGate = null;
    const reply = (id, body) => ({ id, answer_id: 'a1', body, author_hash: 'me', created_at: '2026-12-21T00:00:00Z', like_count: 0 });
    const { useAnswerReplies } = load('../../../apps/' + platform + '/src/hooks/useAnswerReplies.ts', {
      '@ohaasa/shared/lib/contentFilter': { containsObjectionableContent: () => false },
      '@ohaasa/shared/lib/moderation': { getHiddenReplyIds: async () => new Set() },
      '@ohaasa/shared/lib/supabase': {
        REPLY_FETCH_LIMIT: 1000,
        fetchRepliesForAnswers: () => { const snap = server.filter(r => !r.hidden); const d = deferred(); pending.push(() => d.resolve(snap)); return d.promise; },
        fetchMyReplyIds: async () => new Map(server.map(r => [r.answer_id, r.id])),
        fetchMyLikedReplyIds: async () => new Set(),
        deletePublicReply: async id => { await deleteGate?.promise; server = server.filter(r => r.id !== id); return true; },
        insertPublicReply: async (answerId, deviceId, sign, body) => { const r = reply('r-new', body); server = [...server, r]; return { status: 'saved', reply: r }; },
      },
    });
    let replies;
    function Probe() { replies = useAnswerReplies(['a1'], 'device', 'aries', new Set()); return null; }
    let root;
    server = [{ ...reply('r1', '지울 답글'), hidden: hiddenFirst }];
    await React.act(async () => { root = renderer.create(React.createElement(Probe)); });
    t.after(() => React.act(async () => root.unmount()));
    await React.act(async () => pending.at(-1)());
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r1');

    // 새로고침이 늦는 동안 지웠다. 늦게 온 결과에는 지운 답글이 남아 있다.
    await React.act(async () => replies.refetch());
    await React.act(async () => { assert.equal(await replies.deleteReply('r1'), true); });
    const stale = pending.length - 1;
    await React.act(async () => pending[stale]());
    assert.equal(replies.myReplyIdByAnswer.has('a1'), false);
    assert.equal(replies.repliesByAnswer.get('a1'), undefined);
    assert.equal(replies.fetchedFor, null);
    assert.equal(pending.length, stale + 2);
    await React.act(async () => pending.at(-1)());
    assert.equal([...replies.fetchedFor].join(','), 'a1');
    assert.equal(replies.myReplyIdByAnswer.has('a1'), false);

    // 새로고침이 늦는 동안 새 답글을 저장했다. 늦게 온 결과에는 그 답글이 빠져 있다.
    await React.act(async () => replies.refetch());
    await React.act(async () => { assert.equal((await replies.saveReply('a1', '새 답글', null)).status, 'saved'); });
    const staleAfterSave = pending.length - 1;
    await React.act(async () => pending[staleAfterSave]());
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r-new');
    assert.equal(replies.fetchedFor, null);
    assert.equal(pending.length, staleAfterSave + 2);
    await React.act(async () => pending.at(-1)());
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r-new');
    assert.equal([...replies.fetchedFor].join(','), 'a1');

    // 삭제 요청이 끝나기 전에 늦은 결과가 도착해도 버린다. 그때 다시 시작한 조회도 삭제 전 상태를 읽는다.
    await React.act(async () => replies.refetch());
    deleteGate = deferred();
    let deleting;
    await React.act(async () => { deleting = replies.deleteReply('r-new'); });
    await React.act(async () => pending.at(-1)());
    assert.equal(replies.myReplyIdByAnswer.has('a1'), false);
    await React.act(async () => { deleteGate.resolve(); assert.equal(await deleting, true); });
    await React.act(async () => pending.at(-1)());
    assert.equal(replies.myReplyIdByAnswer.has('a1'), false);
    await React.act(async () => pending.at(-1)());
    assert.equal(replies.myReplyIdByAnswer.has('a1'), false);
    assert.equal([...replies.fetchedFor].join(','), 'a1');
  });
}

for (const platform of ['ios', 'android']) {
  test(platform + ' 삭제 요청 중에 끝난 조회, 실패한 삭제, 삭제됨 처리 뒤 늦게 온 조회는 삭제 전 상태를 믿지 않는다', async t => {
    const pending = [];
    let server = [];
    let deleteGate = null;
    let deleteApplies = true;
    let deleteOk = true;
    const reply = id => ({ id, answer_id: 'a1', body: id, author_hash: 'me', created_at: '2026-12-21T00:00:00Z', like_count: 0 });
    const { useAnswerReplies } = load('../../../apps/' + platform + '/src/hooks/useAnswerReplies.ts', {
      '@ohaasa/shared/lib/contentFilter': { containsObjectionableContent: () => false },
      '@ohaasa/shared/lib/moderation': { getHiddenReplyIds: async () => new Set() },
      '@ohaasa/shared/lib/supabase': {
        REPLY_FETCH_LIMIT: 1000,
        fetchRepliesForAnswers: () => { const snap = [...server]; const d = deferred(); pending.push(() => d.resolve(snap)); return d.promise; },
        fetchMyReplyIds: async () => new Map(server.map(r => [r.answer_id, r.id])),
        fetchMyLikedReplyIds: async () => new Set(),
        deletePublicReply: async id => {
          await deleteGate.promise;
          if (deleteApplies) server = server.filter(r => r.id !== id);
          return deleteOk;
        },
        updatePublicReply: async () => ({ status: 'missing' }),
      },
    });
    let replies;
    // 화면의 초안 정리는 렌더마다 돈다. 최종 상태뿐 아니라 중간 렌더도 기록한다.
    let renders = [];
    function Probe() {
      replies = useAnswerReplies(['a1'], 'device', 'aries', new Set());
      renders.push({ fetched: replies.fetchedFor !== null, mine: replies.myReplyIdByAnswer.get('a1') ?? null });
      return null;
    }
    let root;
    server = [reply('r1')];
    await React.act(async () => { root = renderer.create(React.createElement(Probe)); });
    t.after(() => React.act(async () => root.unmount()));
    await React.act(async () => pending.at(-1)());
    const mine = () => replies.myReplyIdByAnswer.get('a1') ?? null;
    const settle = async () => {
      for (let i = 0; replies.fetchedFor === null; i++) {
        assert.ok(i < 5, '조회가 끝나지 않는다');
        await React.act(async () => pending.at(-1)());
      }
    };

    // S-1: 삭제 요청 중에 시작해서, 삭제 응답 전에 끝난 조회.
    deleteGate = deferred();
    let deleting;
    await React.act(async () => { deleting = replies.deleteReply('r1'); });
    await React.act(async () => replies.refetch());
    await React.act(async () => pending.at(-1)());
    // 지우는 중인 답글은 빼고 반영한다. 삭제 응답을 기다리지 않으므로 새로고침도 끝난다.
    assert.equal(mine(), null);
    assert.equal(replies.repliesByAnswer.get('a1'), undefined);
    assert.equal([...replies.fetchedFor].join(','), 'a1');
    assert.equal(replies.loading, false);
    await React.act(async () => { deleteGate.resolve(); assert.equal(await deleting, true); });
    assert.equal(mine(), null);
    await settle();
    assert.equal(mine(), null);

    // S-2: 서버에서는 지워졌는데 응답이 끊겨 실패로 돌아왔다. 되돌린 답글을 확인된 것으로 두지 않는다.
    server = [reply('r2')];
    await React.act(async () => replies.refetch());
    await settle();
    assert.equal(mine(), 'r2');
    deleteGate = deferred();
    deleteOk = false;
    await React.act(async () => { deleting = replies.deleteReply('r2'); });
    renders = [];
    await React.act(async () => { deleteGate.resolve(); assert.equal(await deleting, false); });
    assert.equal(mine(), 'r2');
    // 되돌린 답글이 "확인된 조회 결과"로 보이는 렌더가 한 번도 없어야 한다.
    assert.equal(renders.some(r => r.fetched && r.mine === 'r2'), false);
    assert.equal(replies.fetchedFor, null);
    await settle();
    assert.equal(mine(), null);

    // 실제로 실패했으면 다시 조회해 내 답글이 있다고 확인한다.
    server = [reply('r3')];
    deleteApplies = false;
    await React.act(async () => replies.refetch());
    await settle();
    deleteGate = deferred();
    await React.act(async () => { deleting = replies.deleteReply('r3'); });
    await React.act(async () => { deleteGate.resolve(); await deleting; });
    assert.equal(replies.fetchedFor, null);
    await settle();
    assert.equal(mine(), 'r3');

    // 고치려던 답글이 "삭제됨"으로 돌아온 뒤, 그 전에 시작한 조회가 지운 답글을 들고 늦게 왔다.
    await React.act(async () => replies.refetch());
    const stale = pending.length - 1;
    server = [];
    await React.act(async () => { assert.equal((await replies.saveReply('a1', '고친 답글', 'r3')).status, 'missing'); });
    await React.act(async () => pending[stale]());
    assert.equal(mine(), null);
    await settle();
    assert.equal(mine(), null);
  });
}

for (const platform of ['ios', 'android']) {
  test(platform + ' 새 답글 저장은 같은 답변의 삭제 응답을 끝없이 기다리지 않는다', async t => {
    const timers = [];
    const calls = [];
    const { useAnswerReplies } = load('../../../apps/' + platform + '/src/hooks/useAnswerReplies.ts', {
      '@ohaasa/shared/lib/contentFilter': { containsObjectionableContent: () => false },
      '@ohaasa/shared/lib/moderation': { getHiddenReplyIds: async () => new Set() },
      '@ohaasa/shared/lib/supabase': {
        REPLY_FETCH_LIMIT: 1000,
        fetchRepliesForAnswers: async () => [
          { id: 'r1', answer_id: 'a1', body: '지울 답글', author_hash: 'me', created_at: '2026-12-21T00:00:00Z', like_count: 0 },
          { id: 'r2', answer_id: 'a2', body: '다른 답변의 답글', author_hash: 'me', created_at: '2026-12-21T00:00:00Z', like_count: 0 },
        ],
        fetchMyReplyIds: async () => new Map([['a1', 'r1'], ['a2', 'r2']]),
        fetchMyLikedReplyIds: async () => new Set(),
        deletePublicReply: () => new Promise(() => {}),
        insertPublicReply: async (...args) => { calls.push(args[0]); return { status: 'failed' }; },
      },
      setTimeout: fn => { timers.push(fn); },
    });
    let replies;
    function Probe() { replies = useAnswerReplies(['a1', 'a2', 'a3'], 'device', 'aries', new Set()); return null; }
    let root;
    await React.act(async () => { root = renderer.create(React.createElement(Probe)); });
    t.after(() => React.act(async () => root.unmount()));
    await React.act(async () => { replies.deleteReply('r1'); });

    // 다른 답변의 저장은 기다리지 않는다.
    await React.act(async () => { await replies.saveReply('a3', '새 답글', null); });
    assert.equal(calls.join(','), 'a3');
    assert.equal(timers.length, 0);

    // 같은 답변은 기다리되, 응답이 오지 않으면 상한이 지난 뒤 보낸다.
    let saving;
    await React.act(async () => { saving = replies.saveReply('a1', '새 답글', null); });
    assert.equal(calls.join(','), 'a3');
    assert.equal(timers.length, 1);
    await React.act(async () => { timers[0](); await saving; });
    assert.equal(calls.join(','), 'a3,a1');
  });
}

for (const platform of ['ios', 'android']) {
  test(platform + ' 목록에 없는 숨겨진 내 답글도 지울 수 있고, 실패하면 내 답글 id를 되돌린다', async t => {
    let deleteOk = true;
    let fetches = 0;
    const deletes = [];
    const { useAnswerReplies } = load('../../../apps/' + platform + '/src/hooks/useAnswerReplies.ts', {
      '@ohaasa/shared/lib/contentFilter': { containsObjectionableContent: () => false },
      '@ohaasa/shared/lib/moderation': { getHiddenReplyIds: async () => new Set() },
      '@ohaasa/shared/lib/supabase': {
        REPLY_FETCH_LIMIT: 1000,
        fetchRepliesForAnswers: async () => { fetches++; return []; },
        fetchMyReplyIds: async () => new Map([['a1', 'r-hidden']]),
        fetchMyLikedReplyIds: async () => new Set(),
        deletePublicReply: async id => { deletes.push(id); return deleteOk; },
      },
    });
    let replies;
    function Probe() { replies = useAnswerReplies(['a1'], 'device', 'aries', new Set()); return null; }
    let root;
    await React.act(async () => { root = renderer.create(React.createElement(Probe)); });
    t.after(() => React.act(async () => root.unmount()));
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r-hidden');
    assert.equal(replies.repliesByAnswer.get('a1'), undefined);

    // 내 답글이 아닌 id는 서버에 보내지 않는다.
    await React.act(async () => { assert.equal(await replies.deleteReply('r-unknown'), false); });
    assert.equal(deletes.length, 0);

    // 실패하면 내 답글 id를 되돌리고(숨김 안내 유지), 목록에는 넣지 않는다.
    deleteOk = false;
    const before = fetches;
    await React.act(async () => { assert.equal(await replies.deleteReply('r-hidden'), false); });
    assert.equal(deletes.join(','), 'r-hidden');
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r-hidden');
    assert.equal(replies.repliesByAnswer.get('a1'), undefined);
    assert.equal(fetches, before + 1);

    deleteOk = true;
    await React.act(async () => { assert.equal(await replies.deleteReply('r-hidden'), true); });
    assert.equal(replies.myReplyIdByAnswer.has('a1'), false);
  });

  test(platform + ' 숨겨진 내 답글 삭제와 다시 조회가 둘 다 실패하면 내 답글 id를 지키고 확인 전으로 둔다', async t => {
    let offline = false;
    const { useAnswerReplies } = load('../../../apps/' + platform + '/src/hooks/useAnswerReplies.ts', {
      '@ohaasa/shared/lib/contentFilter': { containsObjectionableContent: () => false },
      '@ohaasa/shared/lib/moderation': { getHiddenReplyIds: async () => new Set() },
      '@ohaasa/shared/lib/supabase': {
        REPLY_FETCH_LIMIT: 1000,
        fetchRepliesForAnswers: async () => { if (offline) throw new Error('offline'); return []; },
        fetchMyReplyIds: async () => { if (offline) throw new Error('offline'); return new Map([['a1', 'r-hidden']]); },
        fetchMyLikedReplyIds: async () => new Set(),
        deletePublicReply: async () => { throw new Error('offline'); },
      },
    });
    let replies;
    function Probe() { replies = useAnswerReplies(['a1'], 'device', 'aries', new Set()); return null; }
    let root;
    await React.act(async () => { root = renderer.create(React.createElement(Probe)); });
    t.after(() => React.act(async () => root.unmount()));
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r-hidden');

    // 다시 조회도 실패하므로 남는 건 되돌린 값뿐이다 — 그래야 숨김 안내가 남고 작성창이 열리지 않는다.
    offline = true;
    await React.act(async () => { assert.equal(await replies.deleteReply('r-hidden'), false); });
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r-hidden');
    assert.equal(replies.repliesByAnswer.get('a1'), undefined);
    assert.equal(replies.fetchedFor, null);
  });

  test(platform + ' 삭제 응답이 대기 상한보다 늦어도 내 답글 상태가 꼬이지 않는다', async t => {
    const timers = [];
    let deleteGate;
    let insertResult;
    const old = { id: 'r1', answer_id: 'a1', body: '지울 답글', author_hash: 'me', created_at: '2026-12-21T00:00:00Z', like_count: 0 };
    const fresh = { ...old, id: 'r-new', body: '새 답글', created_at: '2026-12-21T01:00:00Z' };
    let mine = new Map([['a1', 'r1']]);
    let list = [old];
    let offline = false;
    const { useAnswerReplies } = load('../../../apps/' + platform + '/src/hooks/useAnswerReplies.ts', {
      '@ohaasa/shared/lib/contentFilter': { containsObjectionableContent: () => false },
      '@ohaasa/shared/lib/moderation': { getHiddenReplyIds: async () => new Set() },
      '@ohaasa/shared/lib/supabase': {
        REPLY_FETCH_LIMIT: 1000,
        fetchRepliesForAnswers: async () => { if (offline) throw new Error('offline'); return list; },
        fetchMyReplyIds: async () => mine,
        fetchMyLikedReplyIds: async () => new Set(),
        fetchMyReply: async () => ({ reply: old, hidden: false }),
        deletePublicReply: () => deleteGate.promise,
        insertPublicReply: async () => insertResult,
      },
      setTimeout: fn => { timers.push(fn); },
    });
    let replies;
    function Probe() { replies = useAnswerReplies(['a1'], 'device', 'aries', new Set()); return null; }
    let root;
    await React.act(async () => { root = renderer.create(React.createElement(Probe)); });
    t.after(() => React.act(async () => root.unmount()));
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r1');

    // 삭제가 서버에 닿기 전에 저장이 먼저 닿아 "이미 있음"으로 옛 답글을 받아 왔다. 삭제는 결국 성공했다.
    deleteGate = deferred();
    insertResult = { status: 'exists' };
    let deleting;
    await React.act(async () => { deleting = replies.deleteReply('r1'); });
    let saving;
    await React.act(async () => { saving = replies.saveReply('a1', '새 답글', null); });
    await React.act(async () => { timers.at(-1)(); await saving; });
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r1');
    list = []; mine = new Map();
    await React.act(async () => { deleteGate.resolve(true); assert.equal(await deleting, true); });
    assert.equal(replies.myReplyIdByAnswer.has('a1'), false);
    assert.equal(replies.repliesByAnswer.get('a1'), undefined);

    // 이번엔 저장이 성공했는데, 삭제 응답은 실패로 왔다. 새 답글을 옛 id로 덮어쓰지 않는다.
    list = [old]; mine = new Map([['a1', 'r1']]);
    await React.act(async () => replies.refetch());
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r1');
    deleteGate = deferred();
    insertResult = { status: 'saved', reply: fresh };
    await React.act(async () => { deleting = replies.deleteReply('r1'); });
    await React.act(async () => { saving = replies.saveReply('a1', '새 답글', null); });
    await React.act(async () => { timers.at(-1)(); assert.equal((await saving).status, 'saved'); });
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r-new');
    // 다시 조회도 실패해서, 남는 값은 되돌리기가 정한 값이다.
    offline = true;
    await React.act(async () => { deleteGate.resolve(false); assert.equal(await deleting, false); });
    assert.equal(replies.myReplyIdByAnswer.get('a1'), 'r-new');
  });
}

test('답글 저장 함수는 덮어쓰지 않는 insert와 내 답글만 고치는 update를 쓴다', async () => {
  const source = readFileSync(path.resolve(__dirname, '../../../../../packages/shared/src/lib/supabase.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  // 쿼리 체인을 기록하고, 마지막에 지정한 결과로 끝나는 가짜 클라이언트.
  let calls = [];
  let result;
  const chain = new Proxy({}, {
    get: (_, key) => key === 'then'
      ? resolve => resolve(result)
      : (...args) => { calls.push([key, ...args]); return chain; },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    process: { env: {} },
    console: { warn() {}, log() {}, error() {} },
    require: id => ({
      '@supabase/supabase-js': { createClient: () => chain },
      './storage': {},
    })[id] ?? require(id),
  });
  const methods = () => calls.map(c => c[0]);

  result = { data: { id: 'r1' }, error: null };
  assert.equal((await exports.insertPublicReply('a1', 'device', 'aries', '본문')).status, 'saved');
  assert.equal(methods().includes('upsert'), false);
  assert.equal(methods().includes('insert'), true);

  calls = [];
  result = { data: null, error: { code: '23505', message: 'duplicate key' } };
  assert.equal((await exports.insertPublicReply('a1', 'device', 'aries', '본문')).status, 'exists');
  result = { data: null, error: { code: '08006', message: 'offline' } };
  assert.equal((await exports.insertPublicReply('a1', 'device', 'aries', '본문')).status, 'failed');

  calls = [];
  result = { data: null, error: null };
  assert.equal((await exports.updatePublicReply('r1', 'device', 'aries', '본문')).status, 'missing');
  assert.equal(methods().includes('upsert'), false);
  const filters = calls.filter(c => c[0] === 'eq').map(c => c.slice(1).join('='));
  assert.equal(filters.sort().join(','), 'device_id=device,id=r1');
  assert.equal(JSON.stringify(calls.find(c => c[0] === 'update')[1]), JSON.stringify({ zodiac_sign: 'aries', body: '본문' }));
  result = { data: { id: 'r1' }, error: null };
  assert.equal((await exports.updatePublicReply('r1', 'device', 'aries', '본문')).status, 'saved');

  // 내 답글 조회는 device_id를 select하지 않고, 숨김 여부만 따로 돌려준다.
  calls = [];
  result = { data: { id: 'r1', answer_id: 'a1', body: '본문', hidden_at: '2026-12-21T00:00:00Z' }, error: null };
  const mine = await exports.fetchMyReply('a1', 'device');
  assert.equal(mine.hidden, true);
  assert.equal('hidden_at' in mine.reply, false);
  assert.equal(calls.find(c => c[0] === 'select')[1].includes('device_id'), false);
  assert.equal(calls.filter(c => c[0] === 'eq').map(c => c.slice(1).join('=')).sort().join(','), 'answer_id=a1,device_id=device');
  result = { data: null, error: null };
  assert.equal(await exports.fetchMyReply('a1', 'device'), null);
  result = { data: null, error: { message: 'offline' } };
  await assert.rejects(exports.fetchMyReply('a1', 'device'));
});
