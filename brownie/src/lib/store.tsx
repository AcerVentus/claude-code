import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { dayKey } from './date';
import { DRINKS } from './drinks';
import { COMMON_GOAL_ML, type Profile } from './goal';
import type { Entry, Log } from './stats';
import type { Units } from './units';

const KEY = 'brownie:v1';

export type GoalMode = 'common' | 'calculated' | 'custom';

export type AppState = {
  onboarded: boolean;
  goalMl: number;
  goalMode: GoalMode;
  profile: Profile;
  units: Units;
  remindersOn: boolean;
  enabledDrinks: string[];
  log: Log;
};

export const initialState: AppState = {
  onboarded: false,
  goalMl: COMMON_GOAL_ML,
  goalMode: 'common',
  profile: { sex: null, weightKg: null, activity: 'medium', climate: 'mild' },
  units: 'ml',
  remindersOn: false,
  enabledDrinks: DRINKS.filter((d) => d.defaultOn).map((d) => d.id),
  log: {},
};

type Store = {
  ready: boolean;
  state: AppState;
  update: (patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void;
  addDrink: (drinkId: string, ml: number) => void;
  removeEntry: (id: string) => void;
  clearToday: () => void;
  today: Entry[];
};

const Ctx = createContext<Store | null>(null);

/** Keeps only the last 60 days so storage stays small. */
function prune(log: Log): Log {
  const keys = Object.keys(log).sort();
  const keep = keys.slice(-60);
  const out: Log = {};
  for (const k of keep) out[k] = log[k];
  return out;
}

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AppState>(initialState);
  const [ready, setReady] = useState(false);
  const [todayKey, setTodayKey] = useState(dayKey());
  const loaded = useRef(false);

  useEffect(() => {
    AsyncStorage.getItem(KEY)
      .then((raw) => {
        if (raw) {
          const saved = JSON.parse(raw) as Partial<AppState>;
          setState({
            ...initialState,
            ...saved,
            profile: { ...initialState.profile, ...saved.profile },
          });
        }
      })
      .catch((e) => console.warn('Could not load saved data', e))
      .finally(() => {
        loaded.current = true;
        setReady(true);
      });
  }, []);

  useEffect(() => {
    if (!loaded.current) return;
    AsyncStorage.setItem(KEY, JSON.stringify(state)).catch((e) =>
      console.warn('Could not save data', e),
    );
  }, [state]);

  // Roll over to a new day while the app stays open.
  useEffect(() => {
    const t = setInterval(() => {
      const k = dayKey();
      setTodayKey((prev) => (prev === k ? prev : k));
    }, 30_000);
    return () => clearInterval(t);
  }, []);

  const update = useCallback<Store['update']>((patch) => {
    setState((s) => ({ ...s, ...(typeof patch === 'function' ? patch(s) : patch) }));
  }, []);

  const addDrink = useCallback((drinkId: string, ml: number) => {
    if (ml <= 0) return;
    const now = Date.now();
    const k = dayKey(new Date(now));
    const entry: Entry = { id: `${now}-${Math.random().toString(36).slice(2, 7)}`, drinkId, ml, at: now };
    setState((s) => ({ ...s, log: prune({ ...s.log, [k]: [...(s.log[k] ?? []), entry] }) }));
  }, []);

  const removeEntry = useCallback((id: string) => {
    setState((s) => {
      const log: Log = {};
      for (const [k, list] of Object.entries(s.log)) log[k] = list.filter((e) => e.id !== id);
      return { ...s, log };
    });
  }, []);

  const clearToday = useCallback(() => {
    setState((s) => ({ ...s, log: { ...s.log, [dayKey()]: [] } }));
  }, []);

  const today = useMemo(() => state.log[todayKey] ?? [], [state.log, todayKey]);

  const value = useMemo(
    () => ({ ready, state, update, addDrink, removeEntry, clearToday, today }),
    [ready, state, update, addDrink, removeEntry, clearToday, today],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('useStore must be used inside StoreProvider');
  return s;
}
