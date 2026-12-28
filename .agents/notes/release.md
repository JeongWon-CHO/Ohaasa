# 배포 · 빌드 · 플랫폼 설정

## 배포 전 체크리스트 (수기 확인 — 자동으로 올라가지 않는다)

- [ ] 대상 앱 `apps/<플랫폼>/app.config.js`의 `version`을 올렸는가? (설정 푸터는 `Constants.expoConfig.version`을 읽으므로 따로 고칠 필요 없다)
- [ ] `docs/` 변경분을 push해 GitHub Pages에 반영했는가? (앱 내 링크가 404면 심사에서 걸린다)
- [ ] `supabase/migrations/` 신규 SQL을 운영 DB에 실행했는가? CI가 대신 해주지 않는다.
- [ ] **새 테이블의 권한이 역할별 최소 권한으로 붙었는가?** 앱이 쓰는 동작만 anon, 운영 전용은 anon 차단, 서버용 service_role — RLS 정책과 함께 확인(→ supabase.md).
- [ ] 새 테이블이면 백업 목록(`backup-tables.py`)에도 넣었는가?(→ backup.md)
- [ ] Edge Function을 바꿨다면 재배포했는가?(→ notifications.md)

- **`versionCode` · `buildNumber`는 손대지 않는다** — `eas.json`이 `appVersionSource: "remote"` + production `autoIncrement: true`. `app.config.js`에 적으면 진실이 둘이 된다. Android `production-apk` 프로필은 `autoIncrement: false`.
- **`expo-doctor`의 "Patch version mismatches"는 세트로만 움직인다.** doctor의 `expected`는 설치된 expo의 `bundledNativeModules`가 아니라 Expo API의 최신 패치 목록이다. 일부만 올리면 `node_modules/expo/` 아래에 예전 버전이 중첩 설치되어 같은 네이티브 모듈이 두 벌이 된다(오토링킹 사고). `npx expo install --fix`로 전부 올리거나 전부 둔다. 패치 차이만 남은 채 배포하는 건 문제없다(EAS는 lockfile로 설치).

## 플러그인 (두 앱 `app.config.js` · `plugins/`)

- 공통: `withoutSystemAlertWindow` · `withWriteOnlyMediaLibrary`(READ_MEDIA `tools:node="remove"`), expo-media-library `granularPermissions: []`, `ios.privacyManifests`.
- Android: `withAndroidReleaseOptimization`(R8).
- iOS: `expo-build-properties` · `withIosDeploymentTarget` · `withExpoJsiSwiftCompatibility`.

## Android 권한 다이어트

매니페스트는 `expo prebuild`가 만들고 `android/`는 gitignore라 **직접 고친 건 다음 빌드에 날아간다. 반드시 config plugin으로.**

- granular 권한은 `granularPermissions: []`로 끈다(기본값 `['photo','video','audio']`).
- **`SYSTEM_ALERT_WINDOW`는 `@expo/config-plugins` bare 템플릿 보일러플레이트**다(`withAndroidBaseMods.js`). prebuild마다 되살아나서 `withoutSystemAlertWindow`가 걷어낸다.
  - **이 권한엔 `tools:node="remove"`를 쓰면 안 된다** — `react-native`의 **debug** 매니페스트까지 지워져 개발자 메뉴 · 레드박스 오버레이가 깨진다. 단순 필터로 충분하다.
- `--clean` 없는 prebuild로는 검증이 안 된다(기존 매니페스트에 덧쓰기만 한다). EAS는 새로 클론하므로 실제 빌드엔 문제없다.
- 남아야 정상: `INTERNET · VIBRATE · POST_NOTIFICATIONS · READ/WRITE_EXTERNAL_STORAGE · READ_MEDIA_VISUAL_USER_SELECTED`(뒤 셋은 expo-media-library 소스 매니페스트에서 온다).
- **검증은 산출물로 한다** — 소스 매니페스트엔 `tools:node="remove"` 항목이 남아 정적 스캐너가 오탐한다.
  - APK: `$ANDROID_HOME/build-tools/<ver>/aapt2 dump permissions <파일>.apk`
  - AAB: `unzip -p <파일>.aab base/manifest/AndroidManifest.xml | strings | grep -o "android\.permission\.[A-Z_]*" | sort -u`

## iOS privacy manifest (ITMS-91053)

애플은 required reason API를 **바이너리 심볼 기준**으로 검사한다. 선언은 앱 레벨 `PrivacyInfo.xcprivacy`와 각 pod의 `<Pod>_privacy.bundle`의 **합집합**.

- `ExpoFileSystem_privacy.bundle` / `ExpoMediaLibrary_privacy.bundle`은 **빈 껍데기로 빌드된다**(IPA에 `Info.plist`만). 그래서 DiskSpace 선언이 IPA 어디에도 없는데 `ExpoFileSystem.framework`는 `NSFileSystemFreeSize` 등을 참조한다 → `app.config.js`의 `ios.privacyManifests`로 앱 레벨에 직접 선언한다.
- `ios.privacyManifests`는 덮어쓰지 않고 **병합**한다 — 부족한 카테고리만 추가하면 된다.
- expo/RN 프레임워크에 자체 `PrivacyInfo.xcprivacy`가 없다는 스캐너 지적은 **오탐**이다(CocoaPods는 앱 번들 루트의 `<Pod>_privacy.bundle`로 내보낸다).
- 검증(IPA 압축 해제 후 `Payload/*.app`):
  - 선언: `find . -name "PrivacyInfo.xcprivacy" -exec plutil -p {} \; | grep NSPrivacyAccessedAPIType\"`
  - 사용: `nm -um Frameworks/<X>.framework/<X> | grep -i "volume\|systemfree\|statfs"`
  - 사용은 있는데 선언이 없는 카테고리를 찾는다.

## 이미지 저장 · SNS 공유

- 구현: `packages/shared/src/hooks/useShareHoroscope.ts`. `expo-media-library/legacy`를 **동적 import**, 캡처는 가로 1080px로 맞춘다. iOS ViewShot은 포인트 단위여서 PixelRatio.get()으로 가로·세로를 나눠 전달하고 Android는 픽셀 그대로 전달한다. 360×640 카드는 1080×1920px, 가변 높이 카드(iOS 메자마시)는 원래 비율을 유지한다. Android 공유 카드는 모두 360×640 고정이라, 카드 안 `Text`는 `allowFontScaling={false}`로 기기의 글자 크기 설정을 따르지 않게 한다.
- 저장: `saveToLibraryAsync()` + `requestPermissionsAsync(true)`(writeOnly). writeOnly면 granular 권한은 런타임에 요청되지 않는다 — 매니페스트에 남으면 스토어 권한 목록엔 노출되므로 위 다이어트가 필요하다.
- 공유: `captureRef()` → `shareAsync(uri, { mimeType: 'image/png' })`, 추가 권한 불필요.
