# Brownie

A water-tracking app for iOS and Android with a capybara called Brownie, built
with Expo (React Native), Reanimated and SVG. Every character, scene and
animation is drawn and animated in code.

## Screens

1. **Welcome: tilt to float.** A pool seen from above. Brownie lies on a donut
   float that rolls downhill when you tilt the phone. It eases in after a 3° dead
   zone, coasts to a stop under water drag, and bounces softly off the edges
   with a slight squash. It leans into turns, leaves wobbly ripples behind it,
   and has a foam line where the float meets the water. "Level" is however you
   hold the phone and follows your hand over about 10 seconds. Press and hold
   the water to pull the float toward your finger, which is handy in a
   simulator.
2. **First sip: tap water to fill him up.** Drag the level in the glass or tap a
   preset, then add it. Each drink has its own container (glass, mug, coffee
   cup, can, straw glass, wine glass) and hydration percentage.
3. **Reminders: leaps out of the bushes.** Brownie leaps from the bushes while
   notification banners slide in. "Remind me to drink water" schedules real
   local notifications every two hours from 9am to 7pm.
4. **Your goal: swims through ice cubes.** Brownie swims back and forth past
   floating ice cubes. Set sex, weight, activity and temperature to work out
   a goal, or set a custom one.
5. **Home: pick a drink, pour it in.** Brownie's silhouette fills from the
   bottom with one coloured band per drink. Also on Home: a day streak, three
   daily challenges, today's log (tap × to undo a drink), and Settings (goal,
   ml/oz, reminders, beverages, clear today, replay onboarding).

Data stays on the device (AsyncStorage).

## Run it on your phone (Expo Go)

You need Node 20+ and the **Expo Go** app from the App Store or Google Play.
It must be the version that supports Expo SDK 58, which is the current store
release.

```bash
cd brownie
npm install
npx expo start
```

Scan the QR code with the iPhone Camera app, or from inside Expo Go on
Android. Your phone and computer must be on the same Wi-Fi network. If they
aren't, run `npx expo start --tunnel`.

Everything works in Expo Go, including tilt, haptics and local
notifications. No development build is needed.

## Build store apps (EAS)

```bash
npx eas-cli@latest login
npx eas-cli@latest init
npx eas-cli@latest build --platform all --profile production
```

Change `ios.bundleIdentifier` and `android.package` in `app.json`
(`com.brownie.hydration`) to identifiers you own before your first build.
`--profile preview` gives an installable Android APK and an ad-hoc iOS build.

## Develop

```bash
npm test            # unit tests: tilt physics, goal maths, stats, units
npm run typecheck
npx expo lint
npm run web         # quick look in a browser (no tilt there; press and hold instead)
```

| Path | What's there |
| --- | --- |
| `src/app/` | Screens (Expo Router): `welcome`, `first-sip`, `reminders`, `goal`, `home`, `pour`, `settings`, `beverages`, `challenges` |
| `src/components/art/` | Brownie and the scenery as SVG components |
| `src/components/pool/` | The pool, the float physics loop, ripples and foam |
| `src/lib/physics.ts` | Tilt-to-float physics. These are worklets that run on the UI thread every frame |
| `src/lib/` | Drinks, goal maths, streaks and challenges, units, reminders, saved state |
