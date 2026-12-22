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
  async function mountQuestionView(t) {
    const date = '2026-12-21';
    const mine = { existing: { body: '내 답변', visibility: 'public', createdAt: date + 'T00:00:00Z' }, answerId: 'a-mine' };
    const draftDates = [];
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
        answers: mine.answerId ? [{ id: mine.answerId, author_hash: 'h', body: '내 답변', zodiac_sign: 'aries', like_count: 0 }] : [],
        likedIds: new Set(), myAnswerId: mine.answerId, toggleLike() {}, report: async () => ({ ok: true }),
        blockAuthor() {}, blockedAuthors: new Set(), loading: false, error: null, likesStatus: 'ready', refetch() {},
      }) },
      '@/src/hooks/useAnswerReplies': { useAnswerReplies: () => ({
        repliesByAnswer: new Map(), likedReplyIds: new Set(), myReplyIdByAnswer: new Map(), loaded: true, loading: false,
        saveReply: async () => true, deleteReply: async () => true, toggleReplyLike() {}, reportReply: async () => ({ ok: true }), refetch() {},
      }) },
      '@/src/hooks/useNewReplyBadge': { useNewReplyBadge: () => 0 },
      '@/src/hooks/useQuestionAnswerForm': { useQuestionAnswerForm: () => ({
        form: { body: '내 답변', visibility: 'private' }, setForm() {}, hasDraft: false, isSaving: false, isLoaded: true,
        existingAnswer: mine.existing,
        // 비공개로 저장·삭제하면 서버 행이 사라져 피드의 내 답변 id도 없어진다.
        save: async () => { mine.existing = { ...mine.existing, visibility: 'private' }; mine.answerId = null; return mine.existing; },
        remove: async () => { mine.existing = null; mine.answerId = null; return true; },
      }) },
      '@ohaasa/shared/hooks/useToast': { useToast: () => ({ showToast() {}, toastProps: {} }) },
      '@ohaasa/shared/hooks/useZodiac': { useZodiac: () => ({ zodiacSign: 'aries' }) },
      '@ohaasa/shared/lib/contentFilter': { CONTENT_FILTER_MESSAGE: '', containsObjectionableContent: () => false },
      '@/src/lib/communityBlockQueue': { queueCommunityBlock: async () => {}, flushCommunityBlocks: async () => {} },
      '@ohaasa/shared/lib/storage': { getOrCreateDeviceId: async () => 'device' },
      setTimeout,
    };
    const stubs = new Proxy({}, { get: (_, name) => (typeof name === 'string' ? name : undefined) });
    const modules = new Proxy(explicit, {
      get: (target, id) => target[id] ?? (typeof id === 'string' && id.startsWith('@/src/components/') ? stubs : undefined),
    });
    const { DailyQuestionView } = load(src + 'components/daily-question/DailyQuestionView.tsx', modules);
    let root;
    await React.act(async () => {
      root = renderer.create(React.createElement(DailyQuestionView, {
        date, chrome: 'tab', onDraftDateChange: d => draftDates.push(d),
      }));
    });
    t.after(() => React.act(async () => root.unmount()));
    const card = () => root.root.findByType('MyAnswerCard');
    await React.act(async () => card().props.replies.thread.props.onChangeDraft('내 답변에 단 답글 초안'));
    assert.equal(draftDates.at(-1), date);
    return { root, card, draftDates };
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
}
