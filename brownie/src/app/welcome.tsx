import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FloatShadow, FloatSurface, useFloatSim } from '@/components/pool/FloatingCapy';
import { PoolBackground } from '@/components/pool/PoolBackground';
import { PillButton } from '@/components/ui/PillButton';
import { colors } from '@/theme';

const BUTTON_H = 56;

/** 01 · Welcome — tilt to float. */
export default function Welcome() {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const buttonBottom = Math.max(insets.bottom, 16) + 8;
  const size = Math.min(200, Math.round(width * 0.46));

  const sim = useFloatSim({
    width,
    top: insets.top + 8,
    bottom: height - buttonBottom - BUTTON_H - 12,
    size,
  });

  return (
    <View style={styles.root}>
      <StatusBar style="dark" />
      <PoolBackground width={width} height={height} name="Brownie">
        <FloatShadow sim={sim} />
      </PoolBackground>
      <FloatSurface sim={sim} width={width} height={height} />
      <Animated.View
        entering={FadeInDown.delay(250).duration(500)}
        style={[styles.button, { bottom: buttonBottom }]}
      >
        <PillButton
          testID="get-started"
          label="Get Started"
          background={colors.white}
          color={colors.ink}
          height={BUTTON_H}
          onPress={() => router.push('/first-sip')}
        />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.pool },
  button: { position: 'absolute', left: 20, right: 20 },
});
