# Tiny Slots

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
| Spin | The on-screen **Spin** button, or `Space` |
| Nudge / hold a reel | The five buttons on the cabinet deck, or keys `1`–`5` |
| Gamble a win | Deck buttons `1` red and `5` black; **Collect** takes the money |
| Autoplay, turbo | The **Auto** and **Turbo** buttons, bottom right |
| Stake per line, win lines | Steppers, bottom left |
| Paytable | Top right, or `P` |

Each control lives in exactly one place: spinning is a DOM button, while
nudging, holding and the gamble are all the cabinet's own deck buttons. Those carry an invisible hit disc
about 1.45x the visible cap - sized just inside the button pitch so neighbours
never overlap - because on a phone the cap itself is only ~24px across. The
camera framing keeps the deck clear of the control bar at every size, which is
what makes them reachable there without duplicating them in the DOM.

Stake runs 0.10 to 10.00 per line over 1, 3, 5, 9, 15 or 20 lines. Lines pay left
to right on adjacent reels, on played lines only.

## Features

- **Wild** substitutes for everything except scatter.
- **Scatter** pays anywhere (×2 / ×10 / ×50 total bet for 3 / 4 / 5) and awards
  8 / 12 / 20 free spins.
- **Free spins** multiply every line win by ×3 and can retrigger. They play
  themselves and report the total won at the end.
- **Bonus** pays nothing on a line. Three anywhere opens the bonus round, about
  1 spin in 58. The second one to land drops the remaining reels into slow
  motion under a camera push-in; if the third never arrives, the machine says so.
  The round is one of four, drawn from the game number:
  - **Free spins** — 3 or 4, played out at the usual triple multiplier.
  - **Winner spinner** — winning combinations cycle and tighten; press
    **Collect** to take the one showing, and the drums walk onto it, each going
    whichever way round reaches its symbol first. The stop is genuinely yours, so
    the ladder is what bounds the round rather than a predetermined result. Every
    rung is a real board that pays exactly what it advertised.
  - **Hold and spin** — the three symbols that opened the round lock where they
    landed, each carrying a cash prize, and you get three respins. Every bonus
    symbol that lands locks a cell and buys the count back to three; run out and
    the pot is yours. Every strip carries its bonus symbol at two positions
    rather than one, spaced apart so a reel can still only show it on one row at
    a time — a reel can lock at most one cell per respin, and a reel with all
    three cells locked stops turning altogether, so how close the grid is to
    full is still written on the machine itself. A typical round fills about
    seven cells. Twelve takes the **major** meter and all fifteen takes the
    **grand** — see below.
  - **Big win** — the reels spin straight to five of a kind on the centre line.
- **Nudges** are offered on some losing spins. Pick reels to step down one symbol
  at a time; the display shows what the board is worth as you go.
- **Holds** are offered on some dead spins. Keep up to four reels for the next
  spin — one always has to respin, and holds cannot be chained more than twice.
- **Gamble** is offered on a base-game win worth up to ×25 the total bet. Call
  the colour of the card to double it, up to four times. It is played on the
  deck: the two end buttons light red and silver-white for the two calls and the
  three between them go dark, so there is nothing to press by mistake with money
  up. The marquee points at each one — `<- RED  BLACK ->` — and **Collect**
  takes the money, which is what Collect means everywhere else. The meter is live
  throughout — the win was already paid in and each call moves it — so the
  number on screen is always the one at risk. Taking, letting it time out and
  losing all end the same way, with whatever is standing already banked.
- **The top box** above the marquee is a second LED panel, and it is the only
  thing on the machine that is always building. It carries the grid — fifteen
  cells showing what each locked one is worth as a multiple of the total bet —
  and the two **progressive meters**, which take a slice of every bet and climb
  on every spin. Twelve cells takes the major, about one spin in 3,400, carrying
  around ×13 the bet. All fifteen takes the grand, about one spin in 36,000,
  carrying somewhere near ×170. Both drop back to a seed when they land, and both
  survive a reload.
- Anticipation: if two scatters are already showing, the reel that could complete
  the trigger spins on for an extra beat.
- **Autoplay** runs 10, 25 or 50 spins and stops on anything worth being there
  for: free spins, a bonus round, or a win of ×10 or more. It also stops rather
  than gambling, so a ladder never runs unattended.
- **Turbo** shortens the base spin and the win walk to 45% of their length.
  Features are left at full speed on purpose — they are the parts worth
  watching, and the nudge, spinner and gamble run on input timeouts a blanket
  scale would quietly halve along with everything else.

## The game number

Every spin is decided by a single 32-bit **game number**, shown top right in hex.
Reel stops, nudge awards, hold offers and free-spin triggers are all derived from
it through named sub-streams, so:

- **Replay** plays the last number again and produces an identical outcome.
- **Force next** accepts a hex number to play a specific game.
- The history chips are clickable — each one replays that game.

The progressive meters are the one deliberate exception, and it is worth stating
plainly rather than leaving to be discovered. A pot depends on how much has been
played since it last landed, which is not something a game number can know. So a
replayed round is identical in every respect the game number decides — the same
cells lock, in the same order, for the same values, off the same reel stops — and
the cash a meter hands over on top is whatever the machine happens to be holding.
Nothing in `engine.js` touches them; they live in
[`progressive.js`](src/game/progressive.js), which is where the exception is
documented in the code as well.

The meters are money rather than multipliers, so they are not re-sized when the
bet changes — re-seeding upwards would hand out the difference to anyone who bet
max once and then dropped back to the minimum. The consequence is that a pot is
worth relatively more to a small bet than a large one, which is exactly the
consequence a real machine has.

`Math.random` is never called on the outcome path; the only entropy is
`crypto.getRandomValues` picking a fresh game number per spin
(`src/game/rng.js`). Sub-streams are derived by hashing the parent seed with a
label, so adding a feature later cannot shift the numbers an existing feature
consumes — old game numbers keep replaying the same way.

Player choices (which reel to nudge, which to hold) are inputs on top of the
number, so a replay reproduces the same board and the same offers, and the same
choices reproduce the same result.

The gamble is the one thing deliberately kept out of the spin's number. Each card
takes a fresh one of its own, because every game number here is replayable on
demand: derive the cards from the spin and a player could play a number once to
read the sequence off the marquee, then play it again and call all four
correctly. A gamble is a separate game and gets a separate number.

## Maths

```bash
npm run simulate -- 300000
```

Checks determinism over a sample of game numbers, then simulates base spins plus
their free spins and reports RTP, hit rate and feature frequency. Current model:

| | |
| --- | --- |
| RTP | ~96.9% |
| RTP ceiling | ~97.8% |
| Major meter | ~1 in 3,400 spins, ~×13 the bet |
| Grand meter | ~1 in 36,000 spins, ~×170 the bet |
| Hit rate | ~49% |
| Free spins | ~1 in 140 spins |
| Bonus round | ~1 in 58 spins |
| Nudge offers | ~11% of spins |
| Hold offers | ~10% of spins |

RTP excludes the value of nudges and holds, which depend on how well the player
uses them. The ceiling is the same run with the winner spinner stopped on its top
prize every single time: the player controls that stop, so the machine has to
stay under 100% against someone who never misses.

The gamble is absent from both figures because it belongs in neither: even money
on an exactly even chance returns 100% however it is played, so it moves RTP by
nothing at all and only widens the swings. That is what let it be added without
re-tuning a single strip. The claim rests entirely on the card being an even
draw, which the simulation measures rather than asserts — it reports the observed
red rate and plays the full ladder out, always calling the same colour, to
confirm the return really is 100% within sampling error.

The bonus round is budgeted rather than tuned by feel. Putting a symbol that pays
nothing on all five strips costs the base game about six points of RTP, so the
round has to hand back roughly what the strips took — around eight times the
total stake per bonus, spread across four kinds. `BONUS_KINDS` in
[`symbols.js`](src/game/symbols.js) weights them: the spinner is cheapest per
round and leads, the big win is the most expensive prize on the machine and is
the rarest way in. Changing a prize table without re-running the simulation will
put the machine over 100%; that is how the first cut of this feature came out.

Hold and spin was added the same way, and paid for the same way: it sat at about
five and a half times the total stake per round in cells, which is what the
spinner and the guaranteed free spins average between them, so taking one weight
from each left RTP where it was. Its three constants pull against each other —
`GRID_LOCK_CHANCE` sets what the round pays, how long it runs *and* how often the
grid fills, all at once, and the last two climb steeply either side of the chosen
value — so the simulation reports the round's average and its fill rate directly
rather than leaving them to be inferred from the RTP line.

The trigger was later the thing that felt wrong rather than the round itself: at
3+ bonus symbols and one per strip, the bonus round only opened about once in
142 spins, rarely enough that most sessions barely saw it. Lowering
`BONUS_TRIGGER` to 2 was tried first and rejected - it moves the trigger
frequency by a full order of magnitude (measured at 1 in 14), which would have
meant cutting every bonus value by roughly the same amount to keep RTP in
budget, and a bonus round paying a tenth of what it used to isn't a bonus round
worth watching, however often it shows up. The trigger itself stayed at 3.

Instead, two of the five strips gained a second bonus symbol (see the note on
`REEL_STRIPS` in [`symbols.js`](src/game/symbols.js)), spaced at least six
positions from the first and from that strip's scatter so the three-row window
can never show two at once - the physical fact the whole round leans on, that a
reel can show its bonus symbol at only one row at a time, is unchanged. Doubling
*every* strip was tried first and also rejected - it moved the trigger to about
1 in 21, still roughly seven times more often, a jump nearly as blunt as the
threshold change it replaced. Two strips landed the trigger at about 1 in 58,
roughly two and a half times more often, which is the moderate change the
threshold couldn't offer and one the density can be tuned to any degree by
choosing how many strips carry the second symbol.

Frequency multiplied by unchanged values would have meant RTP well over 100% -
measured at 103%, ceiling past 105% - so `GRID_VALUES`, `SPINNER_PRIZES` and
`BONUS_FREE_SPINS` all came down by roughly the same two-and-a-half-times
factor the trigger moved by, and hold and spin now averages about **×2.7** the
total stake per round rather than ×5.5. The big win got a different treatment:
it is always a genuine five of a kind at the paytable's own price, and
shrinking that would mean either a smaller combo than "five of a kind" is
supposed to be or a cut to the paytable's own top end - so instead of scaling
its value, its share of `BONUS_KINDS` was roughly halved, leaving its absolute
frequency close to where it always was even though the round around it now
opens much more often. The result lands about a point above the original
budget (~96.9% against ~95.9%) rather than exactly on it - a deliberate small
trade for a bonus round that actually shows up, held there because trimming
the ladder any further started flattening it into a handful of near-identical
values rather than a real one.

Unlike the paytable trim below, this one is not free on hit rate: a bonus
symbol pays nothing on a line and stops a run cold, so doubling how many of
them sit on two of the strips doubles that specific cost too, and hit rate
comes out at ~49% against the ~50% it was before. Small, and paid for by the
same budget as everything else above, but worth being honest about rather than
folding into the same "nothing else moved" story as the paytable trim.

The progressive meters could not be paid for that way, and measuring first is
what showed it. At the time they were added - before the trigger retune above,
so against the round's original ~5.5x-per-round average - the fixed ×50 grand
they replaced was worth **0.040%** of every bet, and the whole hold-and-spin
round only **0.802%** — while a meter has to
move by about 0.4% of stake per spin or it is a number that never appears to
change. Funding it from inside the round would have left the cells paying
nothing, so it came out of the paytable instead: grape ×4 from 30 to 28 and bell
×4 from 50 to 48, worth **0.598 points**, against **0.57** handed back by the two
meters. Same machine, same return, the money simply moved out of small frequent
wins and into a number climbing above the marquee — which is what a real linked
machine does.

Two things about that trade are easy to get backwards. Hit rate does not move at
all: how often the base game pays is a function of the reel strips, not the
paytable, so every winning spin still wins and only the size changed. And the
trim had to land on frequent entries — a step off diamond ×5 saves 0.0014 points,
so funding this from the headline prizes would have meant cutting 1000 to about
570 to raise the same money.

A meter cannot be valued a spin at a time like everything else here, because what
it pays depends on how long it has been since it last paid. So `simulate.js`
plays them: it carries both pots across the run, contributes on every spin and
awards them at the thresholds, and reports what they actually handed back.

## Layout

```
src/
  game/
    rng.js         deterministic PRNG, sub-streams, game-number formatting
    symbols.js     symbol set, reel strips, paytable, paylines
    engine.js      spin resolution, win evaluation, bankroll, feature and
                   gamble state
    progressive.js the two meters - the one thing not derived from a game
                   number, kept out of the engine on purpose
  render/
    stage.js       renderer, bloom pipeline, lighting, picking
    palette.js     the colours everything else names
    font5x7.js     bitmap font for the marquee
    font4x5.js     the small face, for text stacked over two lines
    ogl/
      reel.js      one drum: geometry, spin/nudge animation
      symbols.js   3D model for each symbol
      cabinet.js   shroud, bezel, marquee, top box, button deck, neon, win
                   frames, hold-and-spin plaques
      dotpanel.js  the LED panel itself: dots, fonts, border, sparkles
      dotmatrix.js the marquee - a queue of messages over a dot panel
      topbox.js    the panel above it - a layout drawn from state
      geometry.js  shared primitives, including the cabinet's own
      material.js  shared material and uniform setup
      lighting.js  lights and environment
      bloom.js     the bloom pass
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

### Performance

Measured at 1280×720 with `devicePixelRatio` 2, timed with a GPU sync:

| | Draw calls | Triangles | ms/frame |
| --- | --- | --- | --- |
| Before | 1939 | 702k | 14.4 |
| After | 330 | 101k | 5.7 |

14.4 ms left almost nothing of the 16.7 ms frame budget. Two causes dominated,
and both are easy to reintroduce by accident:

- **`transmission` on the diamond.** Any transmissive material in the scene makes
  three.js render the whole opaque scene a *second* time into a transmission
  target — it alone doubled every draw call and triangle in the frame, for one
  symbol a few dozen pixels across. It is now clearcoat + opacity instead. Think
  hard before setting `transmission` on anything here.
- **The drums draw 32 cells each but only ~7 face the camera.** The other 25 sit
  behind the opaque drum body, where nothing culls them: they are inside the view
  frustum, and WebGL has no automatic occlusion culling. Each strip position is a
  group holding its symbol and tile, and `Reel._cullCells()` toggles `.visible`
  on the front arc every time the angle changes.

Beyond that: geometry and materials are shared rather than cloned per instance
(160 reel tiles once meant 160 of each), all lit win frames share one material so
their pulse is a single uniform write, and the HUD caches its element lookups
instead of re-querying on every sync.

Bloom costs ~1.2 ms and full-resolution rendering ~1.7 ms of the total, so both
are viable knobs if a target device needs more headroom — drop
`renderer.setPixelRatio` to 1.5 first.

### Bundle size

```bash
npm run analyze
```

Builds with sourcemaps and attributes the bundle's bytes back to source modules
(`scripts/analyze-bundle.js` decodes the VLQ mappings itself, so no extra
dependency). Current split:

| Asset | Raw | gzip | brotli |
| --- | --- | --- | --- |
| `index.html` (CSS inlined) | 20 kB | 5.5 kB | 4.6 kB |
| app chunk | 38 kB | 12.9 kB | 11.6 kB |
| `stage` chunk (OGL + renderer) | 115 kB | 34.4 kB | 29.6 kB |
| **Total** | **173 kB** | **53 kB** | **46 kB** |

The whole game is 46 kB over the wire, and there are no assets at all: every
symbol is real geometry built at runtime, the marquee font is a bitmap in source,
and the sound is synthesised from oscillators. Nothing is fetched but the three
files above.

That total is what makes the size trade-offs here unusual. Since the renderer is
OGL rather than a general-purpose engine, there is no large fixed floor to
amortise, and app code is a real fraction of the bundle rather than a rounding
error on it — but the fraction that is *game rules* is tiny. `engine.js` and
`symbols.js` together are under 3 kB brotli, so a feature living purely in them
costs almost nothing: the gamble, autoplay and win tiers came to 1.7 kB for all
three. What actually costs bytes is new geometry in `render/ogl/`.

Two things worth keeping in mind:

- **Compression is worth more than any trimming.** 173 kB raw becomes 46 kB
  brotli. A build plugin emits `.gz` and `.br` beside every text asset so a static
  host can serve them directly (`brotli_static` / `gzip_static` in nginx, or the
  equivalent) rather than compressing per request. It compresses the files *after*
  they are written, because Vite finalises assets after `generateBundle` and
  compressing the in-memory copy there silently produces files that do not match
  what is served.
- **The renderer is split into its own chunk**, and deferred until after the HUD
  has painted. First load is a little worse than one combined file — compression
  likes a single stream — but a game-code change then re-downloads 12 kB instead
  of 46 kB, and the control panel is interactive well before the cabinet exists.

### Responsive layout

The HUD is a CSS grid of named areas (`features` / `rng` / `controls`) rather
than absolutely positioned corners, so every region reflows instead of
overlapping. Breakpoints at 1100 / 720 / 520 px, plus one on `max-height` for
landscape phones, progressively merge the two bottom clusters into a single bar
and strip the game-number panel back to a compact strip.

The 3D view is part of being responsive, not separate from it. `Stage.resize()`
solves for the camera distance that fits the cabinet on **both** axes:

- The old code scaled a fixed distance by aspect ratio, which at 375 px wide gave
  8.0 units of visible width for a 9.6-unit cabinet — the sides were cropped
  while vertical space went unused.
- Below an aspect of 1.1 only `CABINET_CORE_WIDTH` is fitted, letting the
  decorative side wings run off the edge instead of shrinking everything.
- The HUD reports how much of the top and bottom edges it occupies
  (`Hud.insets()`, watched with a `ResizeObserver`). The cabinet is fitted into
  the band those insets leave free and centred within it, so the controls never
  sit over the reels. Fitting the full viewport and *then* shifting to clear the
  HUD is what pushed the marquee off the top edge.
- The free fraction is floored at 0.5 so a HUD-heavy small screen cannot zoom the
  camera out indefinitely.

Verified from 320×568 through 1600×900 including tablet portrait and landscape
phone: no element overflows the viewport, and nothing overlaps the projected
reel window at any size.

### Attract mode and the camera tour

Two separate things, easy to confuse because a cabinet does both at once:

**Attract** is a machine state (`mode === 'attract'`). The page loads into it
with a zero meter — the cabinet starts empty rather than handing out a float —
and Collect returns to it, banking the meter on the way. In attract the dot
matrix alternates the title with "Add credits to start", the five drums free-run
at unrelated speeds so they never fall into step, and a lamp steps round the reel
buttons. Either +100 credits or Spin feeds it and wakes it up. Spin does *not*
play a round from attract — the player still chooses when to spend, so one press
cannot cost them a stake. The `PAID` announcement is skipped when nothing was
banked, which is what keeps "PAID 0.00" off the boot screen.

**The camera tour** is what the camera does while nobody is playing: four slow
shots — low under the marquee, in on the drums, high and wide, down over the
button deck — each glided into over ~6 seconds and held. It runs immediately in
attract (an emptied machine is unattended by definition, and a passing cursor
will not stop it — only credit will), and after 12 untouched seconds at idle
with credit still in the machine. Any input, or the machine changing mode at
all, brings the camera home over 1.1 seconds; a mode change counts as activity
whether or not an input event was seen, so a round ending restarts the countdown
instead of dropping straight back into the tour.

Shots are stored as offsets from the framing `resize()` solves (yaw, pitch, a
multiplier on the fitted distance, and a vertical aim offset), never as absolute
positions, so the tour is correct at every viewport and HUD inset. Since that
framing leaves only `FIT_MARGIN` to spare, any push-in crops the cabinet; the
push is floored per orientation (`MIN_DOLLY_LANDSCAPE` / `MIN_DOLLY_PORTRAIT`)
because a landscape viewport has slack at the sides to eat into and a portrait
one does not.

### Debug hook

`window.tinySlots` exposes `machine`, `stage`, `mode`, `playRound()`,
`setForcedSeed(n, playNow)` and `tick(seconds)` for stepping the game by hand.
