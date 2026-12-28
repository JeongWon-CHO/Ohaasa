import Feather from "@expo/vector-icons/Feather";
import FontAwesome from "@expo/vector-icons/FontAwesome";
import { Tabs } from "expo-router";
import { useEffect } from "react";
import { ColorValue, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { colors } from "@/src/constants/design";
import {
  getOrCreateDeviceId,
  getZodiacSign,
  getNotificationsEnabled,
  getPushToken,
  getPlatform,
} from "@ohaasa/shared/lib/storage";
import { upsertDevice } from "@ohaasa/shared/lib/supabase";

function TabBarIcon(props: {
  name: React.ComponentProps<typeof FontAwesome>["name"];
  color: ColorValue;
}) {
  return <FontAwesome size={22} style={{ marginBottom: -2 }} {...props} />;
}

export default function TabLayout() {
  const insets = useSafeAreaInsets();

  useEffect(() => {
    (async () => {
      const deviceId = await getOrCreateDeviceId();
      const zodiac = await getZodiacSign();
      if (!zodiac) return;

      const [token, platform, notificationsEnabled] = await Promise.all([
        getPushToken(),
        getPlatform(),
        getNotificationsEnabled(),
      ]);

      // const upsertStart = Date.now();
      await upsertDevice({
        deviceId,
        zodiacSign: zodiac,
        pushToken: token,
        platform,
        notificationsEnabled,
      });
      // console.log(`[stats] device upsert: ${Date.now() - upsertStart}ms`);
    })();
  }, []);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.apricotDark,
        tabBarInactiveTintColor: colors.textSoft,
        // 탭이 5개라 글자 크기를 크게 설정하면 "커뮤니티"가 잘린다.
        tabBarAllowFontScaling: false,
        tabBarLabelStyle: {
          fontSize: 11,
          lineHeight: 14,
          fontFamily: "NotoSansKR_600SemiBold",
        },
        tabBarStyle: {
          height:
            (Platform.OS === "ios" ? 54 : 68) +
            (Platform.OS === "android" ? Math.max(insets.bottom, 10) : insets.bottom),
          paddingTop: 6,
          paddingBottom:
            Platform.OS === "android" ? Math.max(insets.bottom, 10) : insets.bottom,
          borderTopWidth: 1,
          borderTopColor: colors.border,
          backgroundColor: "rgba(255,253,249,0.94)",
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "오늘",
          tabBarIcon: ({ color }) => <TabBarIcon name="sun-o" color={color} />,
        }}
      />
      <Tabs.Screen
        name="rankings"
        options={{
          title: "순위",
          tabBarIcon: ({ color }) => (
            <TabBarIcon name="list-ol" color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="stats"
        options={{
          title: "통계",
          tabBarIcon: ({ color }) => (
            <TabBarIcon name="bar-chart" color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="community"
        options={{
          title: "커뮤니티",
          tabBarIcon: ({ color }) => (
            <Feather name="message-circle" size={22} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: "설정",
          tabBarIcon: ({ color }) => <TabBarIcon name="cog" color={color} />,
        }}
      />
    </Tabs>
  );
}
