# Improvement rounds: what was found and not built

How a round works is in `CLAUDE.md` ("Improvement rounds"). This file is the rounds' memory: scouts read it so they don't raise the same thing twice, and the lead adds every finding it did not put in the roadmap. An entry leaves this file when it is built (then `PROGRESS.md` and the roadmap have it) or when the owner decides it.

## Waiting for the owner

Things only the owner can decide. Not built by any round until they answer.

- Crash effects on predicted ticks (step 20, blocked): a lobby guest's debris and thud come late by the prediction horizon (0.15 s on a near link, 0.4 s at 150 ms one way). Built twice, failed review twice. Is the late thud good enough, or try again another way?
- With a backend configured but unreachable, the daily results say `sending run...` for about 77 s of retries before `leaderboard unavailable` (the step 17 decision). A line after the first failed try would be kinder.
- Two tabs of one player: a tab that opens the daily while another is still racing it shows did not finish until the daily is opened again (a known limit in `SPEC.md`; telling a racing tab from a closed one needs something like a heartbeat in storage).
- Boards may hold times driven through buildings under simulation version 1. Wipe them, or leave them?
- A car that gives way in a narrow passage loses its whole sideways speed, a drift slide included: a 15.9 m/s bump for a car drifting into another at 32 m/s in a 5 m passage.
- Two cars wedged diagonally across an alley crossing can be left where neither gets out alone (a known limit in `SPEC.md`: no reset key, no passing through).
- Drawing the glyph pass at CSS pixels on high-density screens: race GPU time about 10.3 → 7.5 ms at p95, softer glyphs.
- An HTML loading line while the script downloads: the page is black for about 1.9 s on fast 3G.

## Waiting for a later round

Known, worth doing, not yet in the roadmap.

- A lone car between parked cars 3.8 m apart (a large city, seed 13, at (-32, 209)) barely moves on any single held input; a K-turn or changing keys gets it out. Older than the narrow gaps work. A simulation change.
- Nothing type-checks `scripts/*.ts` (`tsc` covers `src/` only, and `@types/node` is not installed).

## Left, with the reason

- With three or more touching cars the contact passes differ in the last bits by slot order. Harmless: slots are the same on every page, so every page computes the same thing.
- Under `shot`, a `day=` around 1e301 makes the pinned clock infinite and the menu reads `next daily in NaN:NaN:NaN`. Dev parameters only; nothing throws.
- `sampleRace`'s route seed search has no upper bound. Every lobby-size city tried holds a route at the first seed, and `lobbyrace` is refused on other sizes.

## Never checked

No round has been able to check these from headless Chrome on the owner's Mac. A scout that finds a way should use it.

- Firefox and Safari.
- A real network between lobby players (every test was several pages on one machine).
- A GPU slower than the Apple M3.
- The sound by ear (only the audio graph was read).
- A really hidden tab stopping the race clock (headless Chrome reports background tabs as visible).
- The feel of the driving by a person: all driving in tests is scripted.
