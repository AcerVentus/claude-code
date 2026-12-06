import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';

const HOURS = [9, 11, 13, 15, 17, 19];

const MESSAGES = [
  { title: 'Time to drink your water!', body: 'Brownie is pouring you a glass.' },
  { title: 'Water reduces stress', body: 'A few sips and back to it.' },
  { title: 'Brownie is thirsty', body: 'Share a drink with your capybara.' },
  { title: 'Hydration check', body: 'How about a glass of water?' },
  { title: 'Sip, sip, hooray', body: 'You are closer to your goal than you think.' },
  { title: '1 glass left. You got this!', body: 'Finish strong today.' },
];

let handlerSet = false;

/** Show reminders as banners even while the app is open. */
export function setupNotificationHandler() {
  if (handlerSet || Platform.OS === 'web') return;
  handlerSet = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldPlaySound: false,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });
}

/**
 * Asks for permission and schedules a nudge every two hours from 9am to 7pm.
 * Returns false if the person declined or the platform can't schedule.
 */
export async function enableReminders(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const current = await Notifications.getPermissionsAsync();
    let granted = current.granted;
    if (!granted && current.canAskAgain) {
      const asked = await Notifications.requestPermissionsAsync();
      granted = asked.granted;
    }
    if (!granted) return false;

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('reminders', {
        name: 'Hydration reminders',
        // eslint-disable-next-line import/namespace -- re-exported with `export *`
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }
    await Notifications.cancelAllScheduledNotificationsAsync();
    for (let i = 0; i < HOURS.length; i++) {
      await Notifications.scheduleNotificationAsync({
        content: MESSAGES[i % MESSAGES.length],
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DAILY,
          hour: HOURS[i],
          minute: 0,
          channelId: 'reminders',
        },
      });
    }
    return true;
  } catch (e) {
    console.warn('Could not schedule reminders', e);
    return false;
  }
}

export async function disableReminders(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Notifications.cancelAllScheduledNotificationsAsync();
  } catch (e) {
    console.warn('Could not cancel reminders', e);
  }
}
