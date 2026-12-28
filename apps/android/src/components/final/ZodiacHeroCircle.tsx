import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";

import { ConstellationBadge } from "@/src/components/final/ConstellationBadge";
import { colors } from "@/src/constants/design";
import type { ZodiacInfo } from "@ohaasa/shared/constants/zodiac";

// screen: 앱 화면 · share: 높이가 고정된 공유 이미지(조금 작게)
const VARIANTS = {
  screen: {
    glowSize: 148,
    ringSize: 132,
    badgeSize: 86,
    circleGap: 18,
    rank: { fontSize: 44, lineHeight: 52 },
  },
  share: {
    glowSize: 132,
    ringSize: 116,
    badgeSize: 76,
    circleGap: 8,
    rank: { fontSize: 36, lineHeight: 44 },
  },
} as const;

interface ZodiacHeroCircleProps {
  zodiac: ZodiacInfo;
  rank: number;
  /** 순위 위 문구를 "오늘의 운세"·"그날의 운세"로 정한다. 생략하면 문구를 숨긴다. */
  isToday?: boolean;
  variant?: keyof typeof VARIANTS;
}

export function ZodiacHeroCircle({
  zodiac,
  rank,
  isToday,
  variant = "screen",
}: ZodiacHeroCircleProps) {
  const { glowSize, ringSize, badgeSize, circleGap, rank: rankSize } =
    VARIANTS[variant];
  const glowCenter = glowSize / 2;
  // 공유 이미지는 높이가 고정이라 기기의 글자 크기 설정을 따르면 잘린다.
  const allowFontScaling = variant !== "share";
  const label =
    isToday === undefined ? null : isToday ? "오늘의 운세" : "그날의 운세";

  return (
    <View style={[styles.hero, variant === "screen" && styles.screen]}>
      <View
        accessible
        accessibilityLabel={label ? `${label} ${rank}위` : `${rank}위`}
        style={styles.rankGroup}
      >
        {label && <Text allowFontScaling={allowFontScaling} style={styles.label}>{label}</Text>}
        <Text allowFontScaling={allowFontScaling} style={[styles.rank, rankSize]}>
          {rank}
          <Text allowFontScaling={allowFontScaling} style={styles.rankUnit}> 위</Text>
        </Text>
      </View>

      <View
        style={[
          styles.circle,
          { width: glowSize, height: glowSize, marginTop: circleGap },
        ]}
      >
        <Svg width={glowSize} height={glowSize} style={StyleSheet.absoluteFill}>
          <Defs>
            <RadialGradient id="zodiacHeroGlow" cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor="#F0B89A" stopOpacity={0.58} />
              <Stop offset="45%" stopColor="#F5D98B" stopOpacity={0.3} />
              <Stop offset="80%" stopColor="#FAF6F0" stopOpacity={0.12} />
              <Stop offset="100%" stopColor="#FAF6F0" stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Circle
            cx={glowCenter}
            cy={glowCenter}
            r={glowCenter}
            fill="url(#zodiacHeroGlow)"
          />
        </Svg>
        <View
          style={[
            styles.ring,
            {
              width: ringSize,
              height: ringSize,
              borderRadius: ringSize / 2,
            },
          ]}
        >
          <ConstellationBadge sign={zodiac.sign} size={badgeSize} />
        </View>
      </View>

      <Text allowFontScaling={allowFontScaling} style={styles.name}>{zodiac.ko}</Text>
      <Text allowFontScaling={allowFontScaling} style={styles.sub}>
        {zodiac.en} · {zodiac.dateRange}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  hero: {
    alignItems: "center",
  },
  screen: {
    marginTop: 32,
  },
  rankGroup: {
    alignItems: "center",
  },
  label: {
    fontSize: 12,
    lineHeight: 18,
    fontFamily: "NotoSansKR_400Regular",
    includeFontPadding: false,
    color: colors.textMid,
  },
  rank: {
    fontFamily: "NotoSansKR_600SemiBold",
    includeFontPadding: false,
    letterSpacing: -1,
    color: colors.apricotDeep,
  },
  rankUnit: {
    fontSize: 18,
    fontFamily: "NotoSansKR_500Medium",
    letterSpacing: 0,
    color: colors.text,
  },
  circle: {
    alignItems: "center",
    justifyContent: "center",
  },
  ring: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "rgba(217,138,104,0.32)",
  },
  name: {
    marginTop: 6,
    fontSize: 20,
    lineHeight: 28,
    fontFamily: "NotoSansKR_400Regular",
    includeFontPadding: false,
    color: colors.text,
  },
  sub: {
    marginTop: 2,
    fontSize: 12,
    lineHeight: 18,
    color: colors.textSoft,
  },
});
