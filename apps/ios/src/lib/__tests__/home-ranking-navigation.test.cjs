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

const filename = path.resolve(__dirname, '../../../app/(tabs)/index.tsx');
const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});

async function renderHome(t) {
  const pushes = [];
  let focused = true;
  const modules = {
    '@ohaasa/shared/lib/horoscopePresentation': { usesMezamashi: () => false, sourceLabel: () => '오늘의 운세' },
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-native': {
      ScrollView: 'ScrollView', View: 'View', Text: 'Text',
      StyleSheet: { create: styles => styles },
    },
    'expo-linear-gradient': { LinearGradient: 'LinearGradient' },
    'expo-router': {
      router: { push: ({ pathname, params }) => pushes.push([pathname, params.sign]) },
      useFocusEffect(callback) {
        const active = focused;
        React.useEffect(() => active ? callback() : undefined, [active, callback]);
      },
    },
    '@/src/constants/design': { colors: {}, gradients: {}, layout: {}, spacing: {} },
    '@/src/hooks/usePushPermissionPrompt': { usePushPermissionPrompt: () => ({}) },
    '@ohaasa/shared/lib/horoscopeDate': { isTodayHoroscope: () => true },
    '@ohaasa/shared/context/HoroscopeDateContext': {
      useHoroscopeDateContext: () => ({ selectedDate: null }),
    },
    '@ohaasa/shared/constants/zodiac': { ZODIAC_MAP: { aries: {}, taurus: {} } },
    '@ohaasa/shared/hooks/useZodiac': { useZodiac: () => ({ zodiacSign: 'aries' }) },
    '@ohaasa/shared/hooks/useHoroscope': {
      useAllHoroscopes: () => ({
        horoscopes: [{ zodiac_sign: 'aries', rank: 1 }, { zodiac_sign: 'taurus', rank: 2 }],
      }),
    },
    '@ohaasa/shared/hooks/useShareHoroscope': { useShareHoroscope: () => ({}) },
    '@ohaasa/shared/hooks/useToast': { useToast: () => ({}) },
  };
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require(id) {
      if (id.startsWith('@/src/components/')) {
        const name = path.basename(id);
        return { [name === 'ScreenDeco' ? 'StarfieldDeco' : name]: name };
      }
      return modules[id];
    },
  });

  const home = () => React.createElement(exports.default);
  let root;
  await React.act(() => { root = renderer.create(home()); });
  t.after(() => React.act(async () => { root.unmount(); }));

  return {
    pushes,
    press: index => root.root.findAllByType('RankingRow')[index].props.onPress(),
    async setFocus(active) {
      focused = active;
      await React.act(() => { root.update(home()); });
    },
  };
}

test('순위 카드를 연속으로 눌러도 첫 번째 상세 화면만 연다', async t => {
  const home = await renderHome(t);
  home.press(0);
  home.press(0);
  home.press(1);
  assert.deepEqual(home.pushes, [['/zodiac/[sign]', 'aries']]);
});

test('상세 화면에서 홈으로 복귀하면 다른 별자리 상세 화면을 열 수 있다', async t => {
  const home = await renderHome(t);
  home.press(0);
  await home.setFocus(false);
  await home.setFocus(true);
  home.press(1);
  assert.deepEqual(home.pushes, [
    ['/zodiac/[sign]', 'aries'],
    ['/zodiac/[sign]', 'taurus'],
  ]);
});
