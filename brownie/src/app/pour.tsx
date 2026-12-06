import { router, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { PourScreen } from '@/components/PourScreen';

/** Pour any drink from the home screen. */
export default function Pour() {
  const { drink } = useLocalSearchParams<{ drink?: string }>();
  const close = () => (router.canGoBack() ? router.back() : router.replace('/home'));
  return <PourScreen initialDrink={drink ?? 'water'} onDone={close} onClose={close} />;
}
