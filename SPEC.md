# Driftle: the finished game

What the game is when it is done. The roadmap in `README.md` is the order it gets built in; `CLAUDE.md` says how the loop works and `docs/` how the code works. Where this file is silent, pick the simplest thing that fits, and write it under "Decisions made along the way" at the bottom.

## The idea

A daily timed race through a generated city, the same route for everyone, one try. Like a daily word game: play once, see where you landed among everyone else, share it, come back tomorrow. Everything else (unlimited routes, lobbies, the garage) is there around it.

Desktop browsers with a keyboard. No accounts. The client is a static site.

The game is called **driftle**. That is the name a player sees everywhere: the menu title, the page title, the share text, the social preview, the README's heading. "ASCII Racer" is only the working name of the repository and the code.

## Main menu

Drawn in the glyph grid with the HUD's text layer, over a slow camera flight through today's city. Up/down and Enter, or the mouse.

```
driftle

daily
unlimited
join lobby
create lobby
garage
settings
```

## Routes

A route is a start, a list of checkpoints in order and a finish, all on the road network, generated from a seed.

- Built on the junction graph: a path that never uses the same road segment twice, with a share of turns so it isn't one straight line. Start and finish are mid-segment, not on a junction.
- Length is a target driving distance (`ROUTE_LENGTH`, about 60 to 90 seconds at a good pace), tunable.
- A checkpoint is a glowing gate across the road. Only the next one is lit; it counts when the car crosses its line in the right direction. The finish is a gate of its own colour.
- The player always knows where to go: the next gate is visible down the road, a minimap shows the route and the car, and an arrow in the HUD points at the next gate when it is off screen.
- A race is: countdown (3, 2, 1, go, the car held still), running (timer in ticks, shown as m:ss.mmm), finished. Race state is part of the simulation and reads the tick.
- Traffic lights and stop signs are scenery: nothing enforces them.

## Daily

- The day number is whole days since 2026-01-01 UTC. The city seed and the route come from the day number, with the default city settings, so everyone gets the same race. A new one at 00:00 UTC.
- One try. The try is used the moment the countdown starts: closing the tab, reloading or giving up counts as did not finish. After that the daily entry shows the result and a countdown to the next one.
- Before the start: a screen with the day number, a flyover of the route on the minimap, and "one try" said plainly.
- After the finish, the results screen:
  - the time, the rank and "faster than N% of players";
  - the bell curve: a histogram of every finished time today, drawn in glyphs, with a marker where the player is;
  - the top times with nicknames, and the player's own row;
  - share: copies a short text to the clipboard: the game's name, day number, time, percentile, a one-line glyph histogram with the player's bar marked, and the link. No spoilers of the route.
- Leaderboard and curve can be looked at only after the player's own try is used.

### Fair times

- The client never reports a time. It sends the inputs it recorded (one per tick) and the server runs the same simulation code on the same city and route and stores the time it gets. A run that doesn't reach the finish on the server is rejected.
- Identity is an anonymous sign-in kept in the browser, plus a nickname from settings (letters, digits, space, 3 to 12 characters, default `anon`). One run per identity per day, enforced by the database. Clearing the browser gives a new identity; that is accepted.
- Every run stores the simulation version it was driven with. A change to the simulation or to city generation bumps the version, and is only deployed together with the server.

### Backend

Supabase: Postgres for attempts and runs, row level security so the browser can only read finished results, Edge Functions (TypeScript, importing the game's own simulation code) to start an attempt and to check a run, anonymous sign-ins. Everything lives in `supabase/` as migrations and functions and is deployed by a GitHub Action when the repository has the secrets. The only runtime dependency the client may add is `@supabase/supabase-js`.

Without a backend (secrets missing, offline) the daily still plays; the results screen shows the time and says the leaderboard is unavailable.

## Unlimited

Random city seed, random route, as many times as you like. No leaderboard, nothing sent anywhere. The finish screen shows the time and offers: again (same route), next (new city and route), menu.

## Lobbies

- Create lobby: the host picks a few settings and gets a generated city and a short lobby code. Settings: seed (random by default, can be typed), city size (small 6×6, medium 8×8, large 10×10 blocks), downtown size, avenue density, route length (short, medium, long).
- Join lobby: type the code.
- Up to `MAX_PLAYERS` (8). Everyone drives freely in the city and sees the others with their garage car and nickname. The host starts a race: a random route, everyone placed on a start grid, countdown, a results board at the end, then free driving again. The host can start another route or change the settings (which regenerates the city for everyone).
- Cars collide with each other.
- Networking: Supabase Realtime for the lobby (who is in it, settings, signalling), then WebRTC data channels between the browsers. Players exchange inputs, each browser simulates everyone, with rollback when a late input arrives. If the host leaves, the lobby closes.
- Lobby races are not checked by a server and have no global leaderboard.

## Garage

- Pick a body shape and a colour. Several shapes (at least 5: for example coupe, hatchback, pickup, van, wedge), all inside the same collision box, all with the same physics. A hand-picked colour list (at least 12) that reads well at night.
- The car turns slowly on a lit spot while choosing.
- Saved in the browser, used in every mode, sent to other players in a lobby. It never affects times.

## Settings

Nickname, master volume and mute, glyph size (cell width), fullscreen, key bindings shown as a list. Saved in the browser.

## HUD

In the glyph grid, not HTML: speedometer, race timer, checkpoint count (`3/8`), minimap, arrow to the next gate. Hidden in the menu. The dev menu stays as it is, behind the backtick key.

## Sound

Engine, tires, impacts, a city hum, short sounds for countdown, checkpoint and finish. All made with Web Audio, no sound files.

## Release

- Hosted on GitHub Pages, deployed from `main` on every merge.
- First load shows the menu within a few seconds; a loading line while the city builds.
- Page title, description, social preview image and favicon.
- 60 fps in Chrome on a normal laptop at the default settings.
- The README says what the game is and how to play it.

## Not in the game

Accounts, chat, money, ads, AI traffic, car upgrades or stats, touch controls, weather.

## Decisions made along the way

(Added by the loop: one line each, with the roadmap step.)

- Step 13: the car starts on the middle junction of the city, not the origin, which is inside a block for some seeds.
- Step 14: the speedometer shows how fast the car is moving in any direction (sliding and reversing included), in km/h.
- Step 15: a route never uses a road segment twice but may pass through a junction again, crossing its own path.
- Step 15: routes never start on the ring road; ring segments are weighted down (0.3) and at most 3 come in a row.
- Step 15: a gate stands on every segment the route turns into and on straights at most 300 m apart; the finish is the last gate.
- Step 15: the start line has 30 m of clear road behind it for the start grid; the car starts one car length behind it on the centre line, facing along the road.
- Step 15: a route that can't be generated (city too small for the length) is an error, not a shorter route.
- Step 15: a gate is crossed by the car's centre point, moving from strictly behind its line to on or past it in one tick.
- Step 15: a gate counts across the whole road plus the pavement on both sides (3 m, up to the building line), so cutting a corner over the pavement still counts.
- Step 15: crossing a gate backwards or out of order does nothing: no penalty, the next gate stays next.
- Step 15: the countdown is 3 s and ignores all input; after the finish the time is frozen and the car keeps driving.
- Step 15: race time is whole ticks from go to the tick the finish is crossed in, shown as m:ss.mmm with the milliseconds rounded down.
- Step 15: gates are arches with glowing posts and a header whose panel is lit only on the side the route comes from; the next gate breathes and has a tall beam of light above it so it shows from 300 m; passed gates disappear, gates still to come stand unlit (dim, no glow, no beam), checkpoints are lime and the finish a white chequer with a pink-white beam.
- Step 15: the HUD guidance follows the route, not the line of sight, and says what a navigator would: between the last gate passed and the next one, the turn onto the next gate's leg (left or right) with the distance along the route to that junction, or, when that leg is reached by going straight, "GATE" with the distance along the route to the gate (never "straight"); only when the car is off those legs or not facing along one an orange "TO GATE" arrow pointing at the gate from where the player looks (ahead within 30°, behind beyond 135°). It sits beside the timer, not under it, so the next gate's beam straight ahead stays clear; the finish banner shows for 5 s, then only the frozen time stays.
- Step 15: the checkpoint count is gates passed over all gates with the finish counted as one (`12/12` once finished); the start line is not a gate. The timer has one minutes digit and stops at 9:59.983.
- Step 15: route lengths are short 1250 m, medium 1800 m (the daily), long 2500 m. The cautious test driver (grip only, about 22 m/s on average) takes 48–65 s, 70–94 s (80 on average) and about 110 s; a player who drifts through the turns should be some 10–20% faster, so medium lands around 65–80 s, inside the 60–90 s aim.
- Step 15: start and finish lines stay at least 20 m from the junction squares, and routes avoid turning the same way at two neighbouring junctions (looping round one block); both are preferences of the search, not hard rules.
- Step 16: the game opens on the menu; Enter goes menu → pre-race → race, Esc goes back to the menu from any other screen; nothing happens on Enter while racing.
- Step 16: the results screen comes up 5 s after the finish (when the finish banner has gone); until then the car can still be driven.
- Step 16: in the menu, pre-race and results screens the car takes no input; the world keeps ticking (signals, neon), the car stands on the middle junction in the menu and on the start line before the race.
- Step 16: the countdown starts when the pre-race screen is left with Enter, not when it opens.
- Step 16: regenerating the city from the dev menu goes back to the main menu.
- Step 16: the fly camera is switched only from the dev menu (the `C` key is gone) and works on every screen; the race restart key `R` is gone (restart comes back with unlimited's "again").
- Step 16: until the daily exists (step 17) the menu flies through the current city seed's city, not today's; the flight goes round a rectangle of roads two junctions out from the middle junction, 12 m up, at 8 m/s, and the parked car is hidden.
- Step 16: the menu selection wraps round at both ends; entries not built yet are shown dimmed and can be selected, but Enter or a click on them does nothing; the selection starts on the first built entry.
- Step 16: in the menu the mouse is not captured; pointing at an entry selects it and a click picks it.
- Step 16: `unlimited` goes from the menu straight to the countdown in a new random city (seed 1 to 1 000 000, default city settings, medium route with the route seed the city seed); no pre-race screen, that one is the daily's. A seed whose city can't hold a route is skipped for another, at most 10, then the game stays on the menu (from the finish screen's `next`: goes to the menu).
- Step 16: unlimited's finish screen shows the time in big digits where the menu has its title, and `again`, `next`, `menu` in a list like the menu's (keys and mouse the same way, the mouse released); `again` is selected first; Esc goes to the menu. `again` restarts the same route straight into a new countdown.
- Step 16: unlimited writes its seed into the city settings the dev menu edits, so the dev menu's info line shows it (the seed slider doesn't move); the other city settings are whatever the dev menu holds, the defaults for players.
- Step 16: volume is 11 steps, 0 to 10 (default 8), stored apart from mute; nothing plays until sound exists (step 18).
- Step 16: a nickname is typed as letters (A to Z, either case), digits and spaces, at most 12; on saving, spaces at the ends are dropped and runs of spaces become one, and it must then be 3 to 12 characters, else it stays being typed with the rule shown. Typing starts from the current name.
- Step 16: on the settings screen Esc cancels a nickname being typed, otherwise goes back to the menu with `settings` selected; while typing, no other key acts (the dev menu's backtick included) and the mouse does nothing.
- Step 16: glyph size is the dev menu's cell width (4 to 16 CSS px, default 6): both change the same value and both save it; the URL parameter `cell=` wins and is never saved. Fullscreen is shown and switched there but not saved (browsers only allow it on a key press or click).
- Step 16: settings are saved in `localStorage` as they change; a stored value that is missing, of the wrong type or out of range falls back to its default; without storage (private mode) the game runs with the defaults. Shots (`shot` or `tick` in the URL) neither read nor write it.
- Step 16: the garage offers five shapes, `coupe` (the old car, the default), `hatchback`, `pickup`, `van` and `wedge`, and twelve colours, `ember` (the old red, the default), `tangerine`, `gold`, `lime`, `jade`, `teal`, `sky`, `cobalt`, `violet`, `magenta`, `rose` and `silver`; they are stored by these names, which never change. All shapes fit the same collision box with their wheels in the same spots; nothing but the drawing knows the shape, so it never affects times.
- Step 16: the garage is its own small dark scene, not a spot in the city: the car turns slowly (one turn in 16 s) on a glowing floor disc under its own light, seen from a fixed camera a little above, headlights off; `GARAGE` at the top and the two rows (shape, colour) in a panel at the bottom, so the car stays clear in the middle. Left/Right or the `<` `>` arrows change a row, every change is saved at once and shows on the car straight away; Esc goes back to the menu with `garage` selected.
- Step 16: while a city builds (first load, `unlimited`, `next`) the screen is black with one line, `building city...`, in the middle; no percentage (generation is one blocking call). `again` builds nothing and shows no loading line.
- Step 16: Enter and Esc do nothing while the loading line is up; keys pressed while the city builds arrive once it is ready, where Enter does nothing in the countdown and Esc goes back to the menu. The countdown starts after the build, at its full 3 s.
- Step 17: the daily's city seed is `1 + blockSeed(day ^ salt, attempt) % 1 000 000` (the same range as unlimited), so neighbouring days give unrelated cities; its route seed is the city seed, medium length, default city settings.
- Step 17: a day whose city can't hold a route falls to attempt 1, 2... (up to 20, then an error); none of days 0 to 999 needs it.
- Step 17: days before 2026-01-01 UTC have negative numbers and work the same.
- Step 17: the game starts in today's city (read once from the clock), so the menu flies through it; after an unlimited race the menu keeps flying through the last loaded city instead of reloading today's.
- Step 17: a run's input log holds one input per tick from go (the first tick whose input is read) to the tick the finish is crossed in, so its length is the race time; the countdown is not in it.
- Step 17: inputs are logged as the keyboard makes them (throttle, brake, drift on or off, steer left, none or right: 24 combinations, all possible with the keys, so all accepted); a log can't hold anything analogue.
- Step 17: a run longer than the timer's 9:59.983 (35 999 ticks) is not valid; a packed log is then at most 36 003 bytes, 48 004 characters as base64url text.
- Step 17: the server's replay accepts a run only if the finish is crossed on the log's last tick: a log that ends before the finish, or goes on after it, is rejected.
- Step 17: a log has exactly one valid encoding (shortest lengths, no split runs, no padding); any other form is rejected, not repaired.
- Step 17: the simulation version counts changes to what a city seed, route seed and input log produce; it is a plain integer, and a test fingerprints the stored reference values (free-driving hashes with city digest, driven race, packed log and its format version, route digests, daily seeds and routes) against a table `version -> fingerprint` kept as history. A bump without changed values is refused, so every version has a distinct fingerprint.
- Step 17: the daily entry is the menu's first; the menu opens on it while today's try is open, on `unlimited` once it is used. Esc or `menu` from an unlimited screen comes back to the menu with `unlimited` selected, from a daily screen with `daily`.
- Step 17: the try is kept in `localStorage` (only the latest day's: day, status started / finished / did not finish, time, packed input log, simulation version) and written as started before the countdown's first tick; a started try found later (reload, closed tab, crash) did not finish. Without storage the daily still plays and the try lives in memory until the page closes; unreadable storage counts as no try.
- Step 17: Esc in the daily race does not end the try: it shows `give up? this is your one try   enter: give up   esc: keep driving` while the race keeps running (no pause, which would let a player stop the clock to plan); only Enter gives up. With the mouse captured, Chrome uses the first Esc to release it and may not pass it to the game, so it can take one more Esc. After the finish Esc goes straight to the results.
- Step 17: a daily race past the timer's 9:59.983 did not finish; the finish is stored at the finishing tick, so closing the tab during the finish banner keeps the time.
- Step 17: the day a daily race belongs to is fixed when its pre-race screen opens; finishing after midnight UTC counts for that day, and the next day's daily is open after it.
- Step 17: a stored try from a later day than the clock says (clock set back) stays the one shown, with its result and the countdown to the day after it; nothing is overwritten and no day gets a second try. A try from today stored with another simulation version still counts as used.
- Step 17: the daily is driven with the default car settings and built from the default city settings whatever the dev menu holds.
- Step 17: the pre-race screen shows `DAILY 330` and `ONE TRY` in big letters, a panel saying the try is used when the countdown starts and leaving counts as did not finish, the route's length and gate count, the keys, and the route on the minimap with a marker running it from start to finish at 240 m/s, waiting 1 s on the finish, looping; behind it the car on the start line from the chase camera.
- Step 17: the daily results show the time (or `DID NOT FINISH`) in big letters, the day, `leaderboard unavailable` and `next daily in hh:mm:ss` (whole seconds rounded up), with one entry, `menu`; when the countdown reaches zero the line says `new daily ready` and the entry becomes `play`, which opens the new daily. A did-not-finish or reopened result has the menu's flight behind it, a fresh finish the car rolling on.
- Step 17: a stored try more than 1 day (`MAX_DAYS_AHEAD`) ahead of the clock counts as no try, so the daily is open and the next start replaces it.
- Step 17: a write to the stored try never replaces a further one: a finished run is never overwritten by a start, a give-up or a second finish from any tab (the first stored finish wins).
- Step 17: Enter on the pre-race screen reads the stored try again; if another tab used today's try meanwhile, it goes to the results instead of the countdown. A tab still racing when another tab's finish is stored can drive on, but its results show the stored finish.
- Step 17: a page loaded with a daily `state` or any of the URL parameters `gate`, `car`, `tick`, `shot`, `drive`, `dnf`, `giveup`, `next` keeps the daily's try in memory only, never reading or writing storage.
- Step 17: the give-up question is drawn on every grid at least 8 columns wide (clipped on the top row if nothing else fits); narrower, or outside the glyph render modes, Esc doesn't ask. Enter gives up only after a frame has shown the question.
- Step 17: a hidden tab stops the race and its clock (the browser stops drawing frames, and time is counted in ticks); accepted, nothing detects it.
- Step 17: the database has three tables keyed by identity and day: `attempts` (the try is used), `runs` (a checked finish: ticks, nickname, simulation version) and `run_logs` (the inputs, apart so no browser can read and resend another player's). Only the service role writes; a signed-in browser reads its own attempts and the runs of days it has an attempt for; nobody else reads anything.
- Step 17: the database checks what it stores (ticks 1 to 35 999, the nickname rule, a log of base64url text up to 48 004 characters); a test keeps those numbers equal to the game's.
- Step 17: the local Supabase stack uses ports 544xx so it runs beside other local projects; sign-ups stay enabled because anonymous sign-ins count as sign-ups, email and phone sign-in are off.
- Step 17: the server decides the day: an attempt can be started only for the server's today, or for yesterday in the first 5 minutes after 00:00 UTC (a pre-race screen opened just before midnight); a run can be sent on its day or the day after, so a late finish or a dropped connection still counts.
- Step 17: a run is accepted only from the identity of a verified sign-in that has an attempt for that day, with the server's simulation version and a valid nickname (not corrected by the server); nothing in the request claims a time. A second send answers with the time already stored and changes nothing.
- Step 17: the server does not tie a run to its attempt in time: after starting, an identity can send any finishing log until the end of the next day. Accepted, since a new identity costs nothing either; what the server guarantees is that every time on the board was really driven on that day's route.
- Step 17: a run that doesn't finish on the server stores nothing and can be sent again; giving up or not finishing is recorded only in the browser.
- Step 17: the functions check tokens with the auth server (no gateway check, so the browser's preflight passes) and answer JSON with a reason for every refusal.
- Step 17: on a merge to `main` the backend deploys first (migrations, then the functions, then the auth settings the game needs: anonymous sign-ins on, email off, sign-ups on; then a check that creates nothing), and the site builds only if that succeeded, so the site is never newer than its server. Without all three secrets every backend step skips and the site deploys as before. A manual run on another branch does nothing.
- Step 17: the site gets the project's address and publishable key (else the legacy anon key) at build time; both are public by design. Pull requests run a read-only dry run of the migration push against the hosted project.
- Step 17: the browser signs in anonymously the first time the daily is opened (that is also when the backend library is loaded, never at startup), starts the attempt when the countdown starts and sends the run at the finish, all in the background: the game never waits for the network. Giving up or not finishing sends nothing.
- Step 17: a finished run that was not sent (offline, tab closed) is sent the next time the daily is opened, while the server still takes it (its day or the day after). A failure that may pass (no network, a server error) is tried again after 2, 5, 10, 20 and 40 s while the daily is open; a refusal is final and kept with the try.
- Step 17: the results show one status line of fixed width: `sending run...`, `run recorded`, `game updated: reload` (the server runs a newer simulation) or `leaderboard unavailable` (no backend, offline, did not finish, refused). Once stored, the time shown is the server's.
- Step 17: a build without the backend's address, and any page loaded with a dev URL parameter that changes races, makes no request and loads no backend code.
- Step 17: the results come from one database function, answered only to a signed-in player with an attempt for that day (nothing otherwise, not even the count): the number of finished runs, the player's time, rank and how many were slower, the ten fastest with nicknames, and a histogram. No identities or timestamps leave the database.
- Step 17: rank is one more than the number of strictly faster runs, so equal times share a rank; the top list is ordered by time, then by who finished first. Runs of every simulation version of a day share one board.
- Step 17: the histogram has 48 equal buckets from the fastest time to the 95th percentile (at least 48 ticks wide); slower runs are counted in the last bucket, so a few very slow runs don't flatten the curve.
- Step 17: "faster than N%" counts the other players: runs strictly slower over all runs but the player's own, rounded down; not shown when the player is the only one.
- Step 17: with a board, the results show the time, `daily #N`, `#114 of 300   faster than 62% of players`, the histogram and the top times side by side, the countdown and the entries; the player is pink everywhere (time, bar, `^ you`, row). A player alone gets `the first to finish`; an empty day `no finished runs yet`. Without a board the screen is the plain one with its status line.
- Step 17: the histogram's bars are glyph columns (`_`, `=`, `#` for a third, two thirds and a full cell), scaled to the tallest; under 1000 runs neighbouring buckets are drawn summed in pairs so a small day still reads as a curve. The axis says the fastest time and the cap with a `+` (it holds everything slower).
- Step 17: the top list shows ten rows (five on small grids); a player outside it gets their own row under `...`, with the nickname from the settings. Without a run of their own (did not finish) the board has no marker, rank or percentile.
- Step 17: the board is fetched when the results open, again when the run is stored, and every 60 s while the screen is open; a failed fetch keeps what is shown. Smaller windows drop the top list, then the histogram, then show rank and percentile as plain lines.
- Step 17: a finished daily's results have the entries `share` (selected first) and `menu` (`play` once the next daily is ready); a did-not-finish has only `menu`. Picking `share` copies the text and stays on the screen; the entry reads `copied` (or `copy failed`) for 2 s.
- Step 17: the shared text is `driftle #<day>`, the time, `faster than N% of players` (only with other players on the board), one line of 24 characters for the histogram (`.` empty, `:-=+#` by height, the player's bar in brackets) and the link, each on its own line; without a board only name, day, time and link. Plain ASCII, and none of the characters chat apps treat as formatting.
- Step 18: sound starts on the first key press or click (browsers allow nothing earlier); before that, and where Web Audio is missing, the game is silent. Nothing is queued for later.
- Step 18: the volume steps follow a curve (`(step / 10) ^ 1.5`), so they sound even; 0 and mute are true silence. Changing the volume or switching mute off plays a short blip at the new level.
- Step 18: everything goes through one master level and a limiter, so layered sounds can't clip.
- Step 18: the engine is heard whenever the player's car is on screen in the city (the daily's pre-race screen, the race from the countdown, the results while it rolls on) and is silent on the menu, in the settings, the garage and while loading; it idles while the game reads no pedals.
- Step 18: the engine has five gears in sound only (the pitch climbs within a gear and drops at a shift, from the share of top speed), plus one reverse gear; it is louder and brighter on the throttle, quieter coasting and braking, never under idle. Nothing in the driving depends on it.
- Step 18: a hidden tab fades all sound to silence and showing it brings it back.
- Step 18: the tires screech from the same sideways slide that throws the drift sparks (from 2 m/s, full at 9 m/s), so sound and sparks start together; gripping corners, braking and reversing are silent.
- Step 18: an impact thuds from 2 m/s into the wall, louder and brighter up to 16 m/s. Grinding along a wall or pushing into it gives one thud, not a rattle: a hit on the same wall soon after a thud is heard only if it is clearly harder, while a hit on another wall is heard.
- Step 18: the city hum is a quiet low rumble with slow movement and a faint mains tone, heard wherever the city is drawn (menu, settings, pre-race, races, results, while a city loads) and silent in the garage; it drops to 40% while the car is heard, and a little more with speed, so the engine sits on top.
- Step 18: the countdown beeps as each of `3`, `2`, `1` appears, with a higher, longer note at `GO`; a gate plays a short two-note rise; the finish a four-note rising figure instead of the gate's sound. Free driving plays none.
- Step 18: no sound is ever played late: one missed while the tab was hidden, or before the audio device had started (the first moments after the first key press), is dropped, not caught up.
- Step 19: the minimap has four scales (5 x 2, 3 x 1, 2 x 1 or 1 x 1 cells per block; a road line is always one cell) and takes the largest whose panel is at most 0.45 of the screen's rows (a third would have shrunk the default city's map, which is 0.43 at 1280 x 720); a 10 x 10 city gets 3 x 1 there. When none is that low it takes the largest that still leaves the race timer its place, and no map if none does: the map never costs the player the timer.
- Step 19: where things share a map cell the order is car, next gate, finish, start, other gates, route.
- Step 19: a lobby's settings are five plain choices: seed (random unless typed, 1 to 1 000 000), city size (6, 8 or 10 blocks a side), downtown (how far the mid-rise zone reaches: small, medium, large), avenues (few, some, many) and route length. All medium is exactly the default city of that seed.
- Step 19: the lobby code is six characters from letters and digits without look-alikes (no 0, O, 1, I, L), made in the host's browser; typed codes ignore case, spaces and dashes.
- Step 19: in a lobby everyone drives with the default car settings, as in the daily. Esc in the host's lobby closes it at once and goes back to the menu.
- Step 19: a random seed is picked when `create` is chosen; the screen remembers its choices for the session.
- Step 19: a lobby is one public Realtime channel named after its code; each player announces itself there (nickname, car, simulation version; the host also the settings) and everyone builds the member list from that. No sign-in is needed. A guest who types a code joins if a host is there with the same simulation version and fewer than 8 players; otherwise the join screen says why (`no lobby with that code` after 10 s, `lobby full`, `game updated: reload`).
- Step 19: a lobby's code is its key: the channel is not authenticated, so anyone who has the code is trusted like a friend in the room. With a hand-made client they could pose as the host, move the players to another city, fill the lobby or close it; the game does not try to prevent that (identity pinning was built, broke honest rejoins and reconnects, and was dropped). What the game guarantees is that nothing sent on the channel can crash, freeze or slow a player, and that honest reconnects and rejoins always work.
- Step 19: the host's clean leave closes the lobby for the guests at once; a host that vanishes closes it after a few seconds of grace, or about 16 to 19 s after its network goes (the guest asks, and closes only if the question arrives and gets no answer); a guest whose own network goes shows `reconnecting` and gives up after 30 s. A short blip closes nothing.
- Step 19: a changed setting in the host's announcement makes guests rebuild the city, at most once every 4 s. Without a backend `create lobby` works alone (`offline`) and `join lobby` says lobbies are unavailable.
- Step 19: every pair of players in a lobby connects directly (a full mesh, 7 connections each at 8 players); the one earlier in the lobby's order offers. Signalling is one offer and one answer per pair over the lobby channel, with the network candidates inside (no trickle). Two channels per pair: `inputs` (unordered, never retransmitted) and `control` (ordered, reliable).
- Step 19: connections use public STUN servers and no relay (TURN) server, so a pair behind strict firewalls may get no link: that player shows `no link` on the other's screen and is treated as absent there. Players in a lobby learn each other's IP addresses (inherent to direct connections).
- Step 19: an open link survives the lobby server going away and coming back; it ends when the other side closes it, when nothing is heard for 5 s, or with the lobby. A pair that keeps failing is retried with growing pauses (up to 10 minutes) and at once when the member list changes. The lobby panel shows each player's round-trip time, `...` while connecting or `no link`.
- Step 19: every browser runs the same lobby simulation: one world with a car per player slot, stepped from one input per car per tick. The host is the sequencer for who is in it: joins and leaves take effect at a tick it announces ahead of time, and a joiner starts from a snapshot the host sends. A pair of guests without a direct link gets each other's inputs relayed by the host, so everyone always simulates the same cars; a guest without a link to the host cannot play.
- Step 19: a car alone in a lobby drives bit for bit as in single player; with several cars each is stepped in slot order from one keyboard input per tick. Players start on eight fixed spots round the middle junction, two per road, facing away from it.
- Step 19: the lobby simulation has its own version (`LOBBY_VERSION`), apart from the simulation version the daily's server checks: lobby players are matched on both together, and changing how lobbies simulate never refuses anyone's daily run.
- Step 19: a state received from another player is accepted only if the simulation could have reached it (position inside the city, speed, heading and traction within bounds), so no one can be frozen by a made-up state.
- Step 19 (replaces "every pair connects directly" and "the host relays for pairs without a link" above): the lobby is a star. Only the host and each guest connect directly; guests send their inputs to the host, the host puts everyone's inputs for a tick into one frame, steps its world and sends the frame to every guest, and guests simulate the frames in order. The host's frames are the truth: a guest's input that arrives too late for its tick is replaced by its previous one, the same for everyone. Joins and leaves are part of the frames; a joiner starts from a snapshot of the host's state. Fewer connections have to succeed (7 instead of 28 at 8 players), and no pair of guests can disagree. Until rollback is built a guest's own car answers after the round trip to the host.
- Step 19: the host sends each guest the last 8 frames in every packet and guests send their last 8 inputs, so losing up to 7 packets in a row costs nothing; every 30 ticks a frame carries the hash of the host's state, and a guest whose state differs, or who has a hole in its frames, asks the host for a snapshot and carries on from it (at most 10 a minute).
- Step 19: guests aim their inputs a few ticks ahead of the newest frame, adapting to what the host reports, so the host almost never lacks one; the host's own input has no delay. The host keeps ticking while its tab is hidden, woken by its guests' packets.
- Step 19: a guest whose link to the host is gone for 5 s loses its car and gets a new one when it is back; with all 8 slots taken a ninth member watches. A guest without a link to the host sees `connecting to host...`, then `no link to host`.
- Step 19: other players' cars are drawn with their garage shape and colour; their lamps glow but only the player's own headlights light the road, and their brake lights stay dim. A nickname stands over each car within 90 m that is in view and not behind a building, in the car's colour; where two names would touch, the nearer car's is shown. On the minimap other players are `*` in their colour.
- Step 19: a player without a car (joining, resyncing, dropped) watches the middle junction from above with a line saying why, and cuts to behind its car when it arrives.
- Step 19: car against car contact never turns a car; equal masses swap their speed along the contact (restitution 0.2), walls win, and a hard side hit makes the hit car slide and lose that speed. Known bug, on the roadmap: two cars meeting in a 4 m alley can jam inside each other.
- Step 19: rollback in the star is prediction on the guest: beside the state confirmed by the host's frames a guest shows a predicted state at the tick its newest input is for (its own sent inputs, every other car on its last confirmed input), so its own car answers its keys at once at any delay; a frame that differs from what was predicted rewinds to the confirmed state and replays. The host needs none.
- Step 19: a guest's prediction runs at most 90 ticks (1.5 s) ahead of its confirmed state; a call steps it at most 30 ticks and replays get 6 steps per local tick (up to 30 saved); the shown prediction steps before any replay, and a running replay always finishes before the next starts. A link slower than the cap, or just resynced, answers late instead.
- Step 19: if the confirmed state passes the shown prediction, the screen shows the confirmed state.
- Step 19: debris and thuds come from the confirmed steps only, each once, where the confirmed state has the car, so a guest hears them late by its prediction horizon; drift sparks come from the prediction and the tyre sound follows the drawn car.
- Step 19: other cars' jumps after a replay are eased out on screen over 0.1 s (none above 10 m); the player's own car is never smoothed, so it can jump by up to about 0.8 m when a replay corrects a contact with another car.
- Step 19: a lobby race is part of the lobby simulation: started by an operation at a tick with a route seed (the route comes from the city, the seed and the lobby's route length; a seed without a route is refused), every car present then is a racer. A new race can be started at any time and replaces the one before.
- Step 19: the lobby start grid is two columns 3 m either side of the centre line with rows 7 m apart behind the start line, in slot order (the lowest slot front right); the last car's tail is 27.75 m behind the line.
- Step 19: in a lobby countdown racers are held still with their input ignored but can be pushed by a car that is not racing; a pushed racer stays where the push left it, standing.
- Step 19: a car that joins during a race, countdown included, drives freely and has no gates; a racer whose car leaves is out (did not finish, unless it had finished).
- Step 19: a lobby race ends when no racer still present is unfinished, 30 s after the first finish, 35 999 ticks after go, or when the host ends it; afterwards nobody is moved, everyone drives freely and the results stay until the next start. Lobby race time is ticks from go to the finish, as in single player.
- Step 19: the host's race start (with its route seed, up to 10 seeds tried for one with a route) and end ride in the frames next to joins and leaves, 6 ticks ahead; within a frame joins and leaves come first, then the race operation, then the step. The host has at most one scheduled at a time, so a scheduled start can't be cancelled, and starts are at least 3 s apart.
- Step 19: who raced (the player in each racer slot at the start) is recorded by every browser and carried in a joiner's snapshot, as slots are reused; a joiner starts from a snapshot with the race and its results.
- Step 19: a guest generates routes for seeds from the host at most 3 at once and one more per second of its clock; a start or snapshot beyond that waits without a resync, and a known seed costs nothing.
- Step 19: a guest's prediction steps the race; a race start or end it didn't have is a rewind like a join. Countdown, gate and finish reports for sounds and the HUD come from the shown state, each once per race; results, placings and the end come only from the confirmed state (also after a snapshot).
- Step 19: the host's Enter while driving in the lobby starts a race when none counts down or runs; during one it asks `end race?  enter: end  esc: keep racing` while the race goes on, a second Enter ends it and Esc only drops the question (the lobby stays open). Guests can do neither.
- Step 19: when a race ends by itself while the host's end-race question is up, the question goes and for 1 s the host's Enter does nothing, so an Enter meant as "yes, end it" never starts a new race; an Enter with no question before it starts one at once.
- Step 19: the host opens the lobby's settings with L; the screen is the create lobby screen titled LOBBY, holding the current settings with the seed, and `apply` in place of `create`; the car gets no input while it is open and a race goes on. Applying other settings keeps the lobby and its code and takes everyone through the city loading; a race running then ends with the old world. The same settings just close the screen.
- Step 19: the lobby panel has a hint row: host `enter: race   l: settings` or `enter: end race`, guest `the host starts races`; a start or end the lobby refuses shows `can't start yet` / `can't end yet` there for 2 s.
- Step 19: a racer in a lobby sees and hears what single player shows (gates, timer, gate count, guidance, the route on the minimap, countdown, finish banner; countdown, gate and finish sounds for its own car), from the shown state.
- Step 19: the results board is RESULTS with one row per racer (place, nickname in the car's colour, time, `did not finish`), the player's own row marked `>`, and a hint for who starts the next race; a racer this page never saw is `player N`; smaller grids get a compact board, then one line.
- Step 19: the board comes up at the end of the race, or after the player's own 5 s finish banner when that ends later (the last to finish); it stays 12 s over free driving, goes when a new race starts and can't be reopened; a page that first sees a race after its end shows no board.
- Step 19: a player with a car who isn't racing sees `race on: you join the next one` at the top and no gates, timer or route.
- Step 19: a gate or finish that only a guest's replay or the confirmed state found still sounds, once, a few ticks late; a race sound that falls while the tab is hidden is dropped, as in single player.
- Step 19: other players' cars are heard from where they are drawn: each has the player's own engine and tyre voices through one equal power `PannerNode` (inverse distance, reference 5 m) and a gate that fades to silence between 90 and 120 m, on a bus of their own, with the camera as the listener; no Doppler, buildings don't block, and the voices exist only while the car does. One car alongside is 8 dB under the player's own engine.
- Step 19: other cars' pedals aren't known on a page, so their engine's throttle is read from the car before and after the last tick: on unless its speed falls faster than 1 m/s² (coasting and braking do), off below 0.1 m/s, kept while it slides or across a snapshot, never a brake; their voices are spread per slot (start, noise offset, a few cents) so voices built together don't add in phase; their impacts are not heard, only the player's own.
- Step 20: the page's title is `driftle`; its description is "A daily timed race through a generated night city drawn in text characters. The same route for everyone, one try a day. Runs in desktop browsers with a keyboard." (link cards leave out the last sentence).
- Step 20: the social preview image (1200 × 630) is the real main menu in glyph mode over its flight, `DRIFTLE` large across the top; it is a checked-in file remade by a command, not made at deploy. The favicon is a yellow block `d` on a black rounded square, SVG only.
- Step 20: the site's address for link cards is one constant in the build configuration.
- Step 20: "60 fps on a normal laptop" is judged on the owner's Mac (Apple M3) by budgets: at most 1 % of frames more than 20 % over 16.7 ms in any situation, JavaScript under about 4 ms a frame at the 95th percentile, 60 fps held in single player with the CPU throttled 4×, a lobby never under 30; first load a usable menu within 3 s on a cold cache with the loading line within 1 s. No slower GPU was measured.
- Step 20: performance fixes never change the picture or the simulation; a gain that needs a visible change is left for the owner (open: drawing the glyph pass at CSS pixels on high-density screens; an HTML loading line while the script downloads).
- Step 20: a car never ends a tick inside anything (1 mm tolerance). Collisions still never turn the car, but a turn that doesn't fit is not made: in a gap too narrow to turn in, steering does nothing until there is room, and a move that can't fit stops at the last place that did. A car placed inside something is pushed out the old way, never frozen. Simulation version 2, lobby version 4.
- Step 20: a daily run the server refused for its version shows `game updated: reload` only while the page is no newer than the run; once the page is newer the try stays used and the board says the run was not recorded. Runs of every version stay on one board; a day's board is not wiped at a version change.
- Step 20: cars stay out of each other in narrow passages too (at most 1 cm at the end of a tick). The car whose own move pushes deeper into another gives way: first it loses only its turn and carries on straight, losing its sideways speed; only if that still pushes deeper does it stay where it was and lose that speed. A car going straight is not stopped by another's steering. Contact still never turns a car.
- Step 20: known limit: two cars wedged diagonally across an alley crossing can be left where neither gets out alone; the two players can work their way out together, or the host starts a race, which puts every car on the grid. No reset key and no passing through each other.
- Step 20: a URL parameter the game can't read (a mistyped or edited link) never stops the page: the game starts as if there were no parameters, with the reason on the console. A dev parameter that fits the parser but not the city built (a gate past the route's last, results without a finished race) is ignored with a warning.
- Step 20: known limit, two tabs of one player: a tab that opens the daily while another tab is still racing it shows did not finish (it can't tell a racing tab from a closed one). The racing tab's finish still wins, is stored and sent, and the other tab shows it when the daily is opened again.
- Step 21: Enter and a click that picks an entry act only on a screen a frame has drawn (the loading line is a screen of its own); one that arrives earlier, queued behind a city build, is dropped, not kept, so the daily's try is never used from a screen the player has not seen. The keypad's Enter is Enter everywhere. Esc is not held back: one queued behind a build still goes back.
- Step 21: the countdown and finish banner show wherever the race timer does. Where the large block letters have no room the banner never moves anything else (the minimap keeps its scale, the questions and lines their places): it takes the largest smaller form that fits under the timer around what is there (block letters at twice or at the timer's size, then one line such as `>>  G O  <<` or `> GO <`), else the word goes into the timer's top frame line. The pre-race screen always says that leaving counts as did not finish: its map steps down a scale before the text shortens, and the compact panel says `used when the countdown starts` and `leaving = did not finish` in place of the route's length and gate count.
- Step 21 (replaces "a signed-in browser reads ... the runs of days it has an attempt for" in step 17): the browser's roles have no privilege on `runs` (nor on `run_logs`); a signed-in browser reads only its own attempts. Results leave the database only through `daily_results`, which runs as the tables' owner with its own check of the caller and the attempt, so no identity or timestamp of another player can be read.
- Step 21 (replaces "that has an attempt for that day" in step 17's run rule): within its window (its day or the day after, by the server's clock) a run from a verified sign-in with no attempt for that day is checked like any other, and the attempt is made together with the stored run, so a run whose start never reached the server still counts. A refused run makes no attempt and so opens no day's results. `start-attempt` keeps its own rule (today, or yesterday in the first 5 minutes). The server no longer answers `noAttempt`; a try an older page kept with that refusal is sent again.
- Step 21: a time in the server's answer counts only from 1 to 35 999 ticks and a start only when the answer says so; anything else is tried again. The board's request renews the sign-in once when the server refuses the token.
- Step 21: of two guests taking the last place at once, the one the host saw first gets it: a guest is seated only once the host's beats list it among the guests it shows, and is told `lobby full` only when that list is full of members still there; a host that is listed but silent for 10 s reads as `no lobby with that code`. A peer link never lets an offer replace a link that is open, and forgets the offer it took when that attempt fails or the link is lost, so a forged offer can disturb a link only while it is down and the forger keeps sending; it always comes back afterwards (up to about 90 s, longer after a long attack).
- Step 21: the canvas, the cells, the glyph atlas, the text grid and the mouse follow the device pixel ratio as it changes (a browser zoom, a move between screens), so a changed ratio draws exactly what a fresh load at it does; glyph size stays CSS pixels of cell width.
- Step 21: a page that can't draw says why in one plain HTML line and then stops (no frames, input, sound or lobby): a second HTML exception beside the dev menu, for a dead page only, since the glyph grid can't draw without WebGL. Without WebGL2: `driftle needs WebGL2 and this browser has none. turn on graphics acceleration, or try another browser.`; an error of the game's own while starting: `driftle couldn't start. try reloading, or another browser.`; a lost WebGL context (not restored): `the graphics were lost. reload the page.` A daily race the page dies in reads as did not finish after the reload, as a closed tab does. An error inside a frame costs that frame and the game goes on, as before.
- Step 21: an impact from a step taken while the tab is hidden gives no thud and no debris when the player comes back (lobbies keep stepping while hidden); the same rule as for race sounds.
- Step 22: a host's settings changes are sent at most once every 4 s (the first at once, the newest after), because the lobby server stops answering a client after about 5 presence updates in a short window; a guest can see the newest of several quick changes up to about 8 s late. A presence entry that is oversized or malformed is dropped before the Realtime library handles it, so its member is not in the lobby.
- Step 22: a guest whose own connection has been gone 30 s reads `connection lost`, not `lobby closed`. A guest whose connection to the lobby server alone drops keeps its car for as long as its link to the host holds: only the link counts towards the 5 s after which a silent player's car is taken.
- Step 22: a lobby guest that missed up to half a second of frames gets them sent again from the 4.3 s the host keeps; a longer gap gets a whole snapshot while the guest's allowance of snapshots lasts (10 a minute, as before) and is sent again frame by frame after that. A guest that has waited a second for an answer reads `syncing...`. Pages before and after this change can't share a lobby (`LOBBY_NET_VERSION` 3): the older one reads `game updated: reload`.
- Step 22: a paste goes into the field being typed (the lobby code, the nickname, the seed) character by character through that field's typing rule, at most 64 characters read, a line break at its end left out. A nickname character that is dropped shows the rule at once, and Enter on a code shorter than 6 says `a code has 6 characters`. The later clicks of a double-click do nothing on a screen the first click opened, neither pick nor capture the mouse. `F`, the dev menu's key and the settings' switches act once per press. A lobby's results board takes the first place along the top, from the centre to the right, where it fits whole.
- Step 22: a stop sign's face glows a little (emission 0.5, like a reflective sign) and draws as dense red glyphs, so it reads from 60 m; it stays dimmer than a red lamp. The random squares of scattered surfaces cover at least 4 cells on walls, 2 on pavements and 1.5 on grass, foliage and gravel roofs: less shimmer in motion for coarser walls (the owner's look question in `docs/improvements.md`).
- Step 22: a finished daily run is sent without waiting for `start-attempt`: the start is sent at the countdown and again beside each send of the run until it gets through, and after a run refused for good it is retried on the retry waits while the daily is open, because the server makes the attempt only with a stored run and the board needs it. A sign-in session that `localStorage` can't take is kept in memory for the page's life; a reload then signs up a new anonymous identity, as clearing the site's data does.
- Step 23: the garage never shows less across than the turning car needs: in a window narrower than about its height the view widens upwards and downwards instead (the car gets smaller), down to a window half as wide as tall; the race's and the menu's view are not changed. The park's four paths end at the pond's shore. Crash debris starts where the car touched the wall (its nose or tail, the middle for a scrape along its side) and lands on the pavement where there is pavement.
- Step 23 (adds to "giving up or not finishing sends nothing" in step 17): a used try that has no run to send (started, did not finish, a run refused for good) has its start sent when the daily is opened, if none got through on this page and the try is of this browser's day or the day before; it is tried again on the run's retry waits while the daily stays open, one series a day, and again at the next open. Only the function's own answers end it (`started`, `alreadyStarted`, `dayOver`, `malformed`, `bodyTooLarge`); any other refusal, a gateway's included, is tried again. Every start that gets through fetches the open board at once. A run the server stored needs no start.
- Step 23: a sign-in whose refresh the auth server refuses (not a network failure, a timeout, a rate limit or a server error) is dropped on the page, and the next request signs in as a new anonymous identity, as clearing the site's data does: a dead session with a token that has not run out no longer blocks the board for up to an hour.
- Step 23: a day's count in the server's answer is at most 2^31 − 1 (what the database can hold); a larger one is a bad answer. A player alone on the board reads `the first to finish`, whatever day it is.
- Step 23: a page that comes back from the browser's back/forward cache after leaving its lobby is not in a lobby: the host is on the menu with `create lobby` selected, a guest on the join screen with its code and `lobby closed`, a join that was on its way on the menu. A page that can't draw stops its lobby simulation too.
- Step 23: a host's settings change made while its connect's or reconnect's presence is still on its way is sent as soon as that is answered, as the first of its 4 s pacing. A host out of seat tokens sends the seat list once more when the next token is back (0.25 s), as it is then, so a joiner never waits for the regular 5 s beat.
- Step 23 (replaces "the backend deploys first ... and the site builds only if that succeeded" in step 17): on a merge to `main` the site is checked, built and kept as an artifact first, then the backend deploys, then the site is published, only if the backend succeeded. A failing check deploys nothing, and the site is still never newer than its server.
