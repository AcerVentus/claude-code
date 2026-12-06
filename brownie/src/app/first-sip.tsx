import { router } from 'expo-router';
import React from 'react';
import { PourScreen } from '@/components/PourScreen';

/** 02 · First sip — tap water to fill him up. */
export default function FirstSip() {
  return (
    <PourScreen
      initialDrink="water"
      onDone={() => router.push('/reminders')}
      onClose={() => router.push('/reminders')}
    />
  );
}
