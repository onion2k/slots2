# Neon Drums

A 3D slot machine that runs in the browser. Five reels are modelled as large
rotating drums with every symbol of their strip built from real geometry, housed
in a WebGL cabinet with a bloom-lit neon frame and a particle dot matrix marquee.

```bash
npm install
npm run dev
```

Then open the printed URL. `npm run build` produces a static bundle in `dist/`.

## Playing

| Control | Where |
| --- | --- |
| Spin | The green button on the cabinet, the on-screen **Spin**, or `Space` |
| Nudge / hold a reel | The five blue buttons on the cabinet deck, or keys `1`–`5` |
| Stake per line, win lines | Steppers, bottom left |
| Paytable | Top right, or `P` |

Stake runs 0.10 to 10.00 per line over 1, 3, 5, 9, 15 or 20 lines. Lines pay left
to right on adjacent reels, on played lines only.

## Features

- **Wild** substitutes for everything except scatter.
- **Scatter** pays anywhere (×2 / ×10 / ×50 total bet for 3 / 4 / 5) and awards
  8 / 12 / 20 free spins.
- **Free spins** multiply every line win by ×3 and can retrigger. They play
  themselves and report the total won at the end.
- **Nudges** are offered on some losing spins. Pick reels to step down one symbol
  at a time; the display shows what the board is worth as you go.
- **Holds** are offered on some dead spins. Keep up to four reels for the next
  spin — one always has to respin, and holds cannot be chained more than twice.
- Anticipation: if two scatters are already showing, the reel that could complete
  the trigger spins on for an extra beat.

## The game number

Every spin is decided by a single 32-bit **game number**, shown top right in hex.
Reel stops, nudge awards, hold offers and free-spin triggers are all derived from
it through named sub-streams, so:

- **Replay** plays the last number again and produces an identical outcome.
- **Force next** accepts a hex number to play a specific game.
- The history chips are clickable — each one replays that game.

`Math.random` is never called on the outcome path; the only entropy is
`crypto.getRandomValues` picking a fresh game number per spin
(`src/game/rng.js`). Sub-streams are derived by hashing the parent seed with a
label, so adding a feature later cannot shift the numbers an existing feature
consumes — old game numbers keep replaying the same way.

Player choices (which reel to nudge, which to hold) are inputs on top of the
number, so a replay reproduces the same board and the same offers, and the same
choices reproduce the same result.

## Maths

```bash
npm run simulate -- 300000
```

Checks determinism over a sample of game numbers, then simulates base spins plus
their free spins and reports RTP, hit rate and feature frequency. Current model:

| | |
| --- | --- |
| RTP | ~96.3% |
| Hit rate | ~55% |
| Free spins | ~1 in 140 spins |
| Nudge offers | ~10% of spins |
| Hold offers | ~9% of spins |

RTP excludes the value of nudges and holds, which depend on how well the player
uses them.

## Layout

```
src/
  game/
    rng.js         deterministic PRNG, sub-streams, game-number formatting
    symbols.js     symbol set, reel strips, paytable, paylines
    engine.js      spin resolution, win evaluation, bankroll and feature state
  render/
    stage.js       renderer, bloom pipeline, lighting, picking
    reel.js        one drum: geometry, spin/nudge animation
    symbols3d.js   3D model for each symbol
    cabinet.js     shroud, bezel, marquee, button deck, neon, win frames
    dotmatrix.js   particle dot matrix display
    font5x7.js     bitmap font for the marquee
  ui/hud.js        DOM overlay
  audio.js         synthesised sound, no assets
  main.js          round flow tying it together
scripts/simulate.js
```

The rules engine has no rendering concerns and the stage has no rules: `main.js`
resolves an outcome, drives the drums to those stops, then presents the result.

### Rendering notes

Two things matter for the bloom to look right. The pass thresholds on **linear,
pre-tone-mapped** values, where an ordinary lit white surface already sits near
1.0 — so the threshold is set above that and emissive materials are the only
things pushed past it. Related: `RoomEnvironment` carries very bright area
lights, so `scene.environmentIntensity` is kept low and metals are given enough
roughness that specular highlights don't blow out the frame.

The dot matrix sizes its point sprites as `uSize * uScale / -viewZ` with
`uScale = (bufferHeight / 2) / tan(fov / 2)`; the FOV term is what makes the dot
diameter a real world-space measurement rather than an arbitrary pixel count.

### Debug hook

`window.neonDrums` exposes `machine`, `stage`, `mode`, `playRound()`,
`setForcedSeed(n, playNow)` and `tick(seconds)` for stepping the game by hand.
