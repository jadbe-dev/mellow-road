# Mellow Road

A zen 3D driving game in the browser: an endless, procedurally generated road, with no timer and no game over. Four modes on the same engine:

- **Highway**: four lanes, AI traffic, realistic road-car physics, collisions.
- **F1**: aero downforce, lots of grip, around 330 km/h, a winding track with kerbs.
- **Drift**: rear-wheel drive, tight forest bends, long controlled slides.
- **Crawler**: a four-wheel-drive off-roader on a narrow, steep dirt trail strewn with rocks, with a low range and lockable differentials.

You can also drive **40 real F1 circuits** (Monaco, Monza, Spa, Silverstone, Suzuka, Interlagos…) with any of the cars. Just pick the track in the menu. On a circuit, a lap timer is shown.

TypeScript, Vite and Three.js only. Models and textures are generated in code. Engines and tyre squeal play real recordings (CC0 / public domain loops in `public/sounds/`, credited in `public/sounds/CREDITS.md`), the engines pitched to the simulated rpm; wind and impacts are synthesised (from a six-second noise that loops without a seam). The F1 bank is five loops cut from two trackside recordings of racing engines, a V6 formula car low in the rev range and a 2012 Formula 1 V8 high up; `scripts/build-engine-loops.cjs` rebuilds them (it tracks the firing frequency through each stretch, resamples it to a steady pitch, cuts whole engine cycles and evens out the level cycle by cycle), and the loudest loop never plays below 0.8× or above 1.25× its recorded speed. Two F1 loops pitched to the same note beat against each other, so they crossfade over a narrow band only, and no gearshift sweeps through a crossfade: the top loop alone covers the upshifts (12 300 down to ~10 400 rpm), the one below it the downshifts under braking (8 800 to 9 900 rpm). At a steady rpm no loop is heard repeating (`src/core/engineLoops.ts`): each recording is re-seamed once decoded (decoder padding trimmed, tail blended over head in whole engine cycles, loudness evened out cycle by cycle), then played as three copies at offsets where they sound least alike, hopping from one to another at irregular moments where they match, with a crossfade normalised by how well they match. So is the rhythm of the drivetrain, in WebAudio: a crack and a dip of the engine on each upshift, a throttle blip on downshifts, pops and crackles when you lift off at high revs, and the chop of the rev limiter. Each mode sets their strength and how much load the note loses while an upshift cuts the drive: none on the F1 (a seamless gearbox, a slight dip under a brief low "tac"), a lift on the road and drift cars; loud pops on the drift car, soft on the road car.

What the wheels roll on is heard too, synthesised from the same noise buffers (nothing to download): the **kerbs** rumble at the rate their ridges pass under the tyres (speed ÷ ridge pitch: 92 Hz on a standard kerb at 100 km/h, 185 Hz at 200), left and right apart, as loud as the number of wheels on them; **gravel** crunches, **grass** rustles, **sand** hisses, on the side of the wheels in it; the floor's **plank** scrapes when an F1 sinks into gravel or sand or bottoms out; a **locked wheel** howls, lower and harsher than the squeal; and the tyres **groan** softly near the limit of grip, the squeal staying for real slides. Each car has its own `RollingFx` (`src/core/rollingFx.ts`), fed what is under its wheels and playing into that car's output, next to its `EngineFx`; which wheel is on what, the lock-ups and the levels come from a pure function (`src/core/rollingLevels.ts`), tested without WebAudio. The **gamepad vibrates** with the player's car (`src/core/padRumble.ts`, dual rumble where the browser and pad allow it): the light motor pulses at the kerb's rhythm folded down into 7–14 Hz (it keeps getting faster with speed within an octave), loose ground and the plank shake both motors, locked wheels judder the heavy one, and a wall impact jolts it as hard as the thud is loud.

## Commands

```bash
npm install
npm run dev      # runs the game at http://localhost:5173
npm run build    # type-checks, then builds dist/
npm run preview  # serves the build
npm test         # tests of the pure functions (tyres, vehicle, four-wheel drive, crawler and rocks, IDM, SAT, impulses, road, kerbs, engine and rolling sound events)
npm run lint
```

## Controls

| Action | Keyboard | Gamepad |
| --- | --- | --- |
| Throttle / brake | ↑ / ↓ or W / S | RT / LT (or right stick up / down) |
| Steer | ← / → or A / D | left stick (analogue) or D-pad |
| Handbrake | Space | A or X |
| Chase / cockpit camera | C | Y |
| Ease back onto the road | R | B |
| Gear up / down (manual gearbox) | E / Q | RB / LB |
| Hide the HUD | H | Back / View |
| Pit limiter (circuits with a pit lane in play) | L | left stick press |
| Low / high range (four-wheel drive, at a crawl) | G | D-pad up |
| Lock the differentials: rear, front + rear, open (four-wheel drive) | X | D-pad down |
| Settings | Esc | Start / Menu |
| Developer mode (see Trackside data) | ` (² on AZERTY) | |

The gamepad also drives the menu and the settings. The D-pad or left stick moves the selection, left/right adjusts a slider or a list, A confirms. In the settings, B or Start closes them. The menu shows which gamepad is detected; the browser only sees it once one of its buttons has been pressed.

Keys map to physical positions: on an AZERTY keyboard, you drive with Z/Q/S/D.

With the automatic gearbox, holding the brake at a standstill selects reverse, and the pedals swap while reverse is engaged. On a touch screen, drag a finger on the left half to steer; the gas, brake and handbrake buttons are on the right.

Sound starts on the first click, key press or gamepad button. Some browsers require a click or a key press to allow sound.

The gamepad vibrates on kerbs, loose ground, locked wheels and impacts (setting "Gamepad vibration", on by default). Browsers without the Gamepad haptics API (or pads without motors) simply don't vibrate.

## Minimap

In the top right, a small map aligned with the direction of travel shows the road about 40 m behind and 150 to 450 m ahead depending on speed. It fades out towards its edges. The line ahead of the car is tinted by how much braking is needed to reach each point at its cornering speed (grip limit, aero included): white if it's fine, amber if you need to brake, red if you need to brake hard. It hides with the rest of the HUD (H or Back) or from the settings.

## Settings (Esc)

Road seed, time (slow cycle or fixed hour), fog, weather (clear, mist, light rain), traffic density, driving aid, ABS, automatic gearbox, gamepad vibration, racing line on circuits (off, corners only, full), camera, volume, ambient music, graphics quality, near-miss and distance counters, drift score, minimap, tyre indicator, ghost of the best lap.

Settings are saved in `localStorage`. If storage is unavailable (private browsing, blocked storage), the game works normally and the panel says so.

## Physics model

The simulation runs at a fixed 120 Hz step (two 240 Hz sub-steps for the player's car) with an accumulator. Rendering interpolates between the last two states.

**Vehicle** (`src/vehicle/carPhysics.ts`): a planar 4-wheel model in the car's frame (longitudinal speed, lateral speed, yaw rate), integrated with semi-implicit Euler in the rotating frame. Each wheel has its own spin rate, and the body is sprung. At each step:

1. **Suspension and loads**: the body has three motions (heave, pitch, roll), with a spring and damper per wheel set by a natural frequency, plus an anti-roll bar per axle. Acceleration, braking and cornering create m·a·h moments that the springs take up: load transfer builds over a few tenths of a second instead of being instant, and that delay is what creates the pendulum effect in a lane change. The bars are sized to give the desired roll (degrees per g) and front/rear split. Aero downforce compresses the springs. In a dip the car is pressed down, over a crest it goes light: the road's vertical curvature adds v²·κ to the felt gravity (+46 % load in a 200 m radius dip at 108 km/h, −46 % over a crest). The body stops at 12 cm of heave, 5.7° of pitch and 8° of roll, a road car's; a mode can give its car more (`suspension.stops`), and draw its wheels further up and down to meet the ground (`suspension.wheelTravel`, 15 cm by default). `tests/suspension.test.ts`: a soft off-roader (15°/g) rolls 9.2° in a 0.85 g corner on its own stops, against 8° on a road car's, and its body rises 13.9 cm when its front wheels climb a 30 cm step, against the road car's 12.
2. **Tyres** (`src/vehicle/tyre.ts`): a simplified Pacejka formula. Grip μ drops with load. The slip angle is filtered by a **relaxation length**, the time the tyre takes to build its force. **Combined slip** uses the similarity method: the slip ratio κ (wheel spinning or locking) and the slip angle α are each divided by their peak value, and the length of that vector goes through the lateral curve. A spinning wheel therefore naturally loses its lateral grip, and pure cornering follows the lateral curve exactly. In a full slide, the force points against the true slip velocity, without dropping below a sliding-friction floor: a locked wheel brakes in a straight line whatever the steering angle.
3. **Wheel spin and differential**: each wheel's speed is advanced by an implicit step (backward Euler linearised around the tyre force), which stays stable despite a tiny wheel inertia against the tyre stiffness. The two wheels of an axle are solved together with the differential coupling: open (the unloaded wheel spins up), clutch-type limited-slip (transfer capped at preload + ratio × torque) or locked. Engine inertia, reflected to the wheels through the gearing, slows wheelspin in the low gears. The brakes pull wheel speed towards zero: when their torque exceeds what the tyre can return, the wheel locks.

   **Four-wheel drive** (`drive: 'awd'`): a centre differential splits the torque between the axles (`centreDiff.split`, 40 % front by default). Open, each axle keeps its share whatever the other does, so an axle on ice spins up and takes the revs to the limiter while the other loses its drive; limited slip, up to preload + ratio × torque moves to the slower axle; locked, both axles turn together (a part-time 4x4). It is solved like the axles: once each axle has taken its step, the coupling torque that brings their mean speeds together is found from each wheel's compliance (inertia and tyre stiffness), then capped for a limited slip. The front axle can have its own differential (`diffFront`), and the driver can lock the front, centre and rear differentials (`CarPhysics.lockers`). A **transfer case** with a low range (`lowRange`, e.g. 2.72) multiplies every gear, reverse included; it changes range only at a crawl (under 1.5 m/s). `tests/drivetrain.test.ts` checks it on an off-roader: with the left wheels on ice, 20 % up, open differentials slide back (−3.6 km/h after 6 s) and lockers climb (7 km/h); with the front axle on ice, an open centre spins the front wheels at the limiter and rolls back, a locked or limited-slip centre climbs (17 km/h); down a 30 % slope off the throttle, low range holds 10 km/h on engine braking, high range runs away past 50 km/h.
4. **Aids**: ABS releases a wheel that starts to lock, then reapplies, which produces a natural cycle. Traction control (F1, highway) cuts engine torque when the driven wheels exceed their optimal slip. The **Driving aid** setting (70 % by default, multiplied by 0.6 on the highway, 1 in F1 and 1.3 in drift) drives three aids designed for keyboard and gamepad, inspired by [AC Advanced Gamepad Assist](https://github.com/adam10603/AC-Advanced-Gamepad-Assist) and the stability aids of rally and drift games:
   - *target slip angle steering*: the input asks for a front-tyre slip angle, measured from the front axle's direction of travel, up to 95 % of their peak. With no input, the wheels line up with the path, like the caster of a real car, which counter-steers on its own. The front can no longer be overloaded, whatever the speed;
   - *stability*: a yaw torque slows the growth of the slip angle and pulls it back beyond a mode-specific angle (about 5° in F1, 7° on the highway, 37° in drift);
   - *drift throttle*: in drift, the throttle sets a target rear slip ratio (0.1 to 0.4) instead of releasing all the torque. Full throttle on a keyboard gives a usable slide, not wheels smoking on the spot.

   An aid at 0 gives the raw physics. It is still drivable by an expert with analogue inputs (tested), but very demanding on a keyboard.
5. **Engine and gearbox** (`src/vehicle/gearbox.ts`): torque by rpm, rpm computed from the driven wheels (it shoots up when they spin), a clutch that slips at take-off, a cut during shifts, engine braking, kick-down. A minimum delay after each automatic shift keeps the gearbox from hunting during wheelspin: no downshift for 0.9 s after an upshift, and no upshift for 0.9 s after a downshift. A shift in the same direction as the last one is never held back: upshifts chain, so the F1 car does not sit on the rev limiter in its short low gears, and downshifts chain under braking as long as the lower gear stays under the redline, so a stop from 300 to 90 km/h takes seven downshifts in 1.4 s with the engine above 8 800 rpm instead of sagging towards idle. Reverse is chosen from the car's actual speed, not the wheels', so that locked wheels don't engage it.
6. **Aero**: drag ½ρ·Cd·A·v², rolling resistance, road slope.
   **Ground contact**: each wheel reads the ground height beneath it. On the road, that's the road's slope and camber; off the road, it's the exact facets of the displayed terrain mesh, not the smoothed surface used to compute the hills. The chassis and wheels take the tilt of the plane through the four contact points, and that plane's slope feeds gravity in the physics. Each wheel moves up or down to touch its own point, and the body adds its roll, pitch and suspension heave on top. The tilt is smoothed over about 80 ms so it doesn't jump at facet edges.
   **Kerbs** are not part of that plane: their relief pushes each wheel up through its tyre, a 250 kN/m spring in series with the corner's spring and damper (solved implicitly; its ~10 ms time constant is the wheel's), so it compresses that corner and loads that tyre. A wheel whose load falls to zero is off the ground: a sausage kerb launches one. The ridges reach the suspension only as fast as the 240 Hz steps can follow them: averaged over a 20 cm contact patch, and faded out between 30 and 60 Hz (from 32 to 65 km/h on a standard kerb); beyond, the buzz is the sound's and the gamepad's.
7. **Steering**: the steering angle decreases with speed (proportional to 1/(1+(v/v_ref)²)) to calm steering into the corner. Counter-steer, on the other hand, can go up to the angle of the path as soon as the car really slides, as a driver catching a slide would. Keyboard inputs ramp up gradually and return to centre faster.

Each mode's parameters are in `src/modes/{highway,f1,drift,crawler}.ts`.

- **Highway**: 1400 kg, 2.7 m wheelbase, front-wheel drive, 60 % of the weight on the front and front-biased roll stiffness, hence natural understeer. The rear tyre loses grip past its peak more sharply than the front. At 180 km/h, a sharp uncorrected left-right flick makes the rear let go into a spin. With a quick counter-steer (0.2 s reaction), the same manoeuvre at 165 km/h reaches about 30° of slide and then recovers. At 90 km/h, it stays under 6° of slip, and a calm lane change at 180 km/h stays under 1°. Brakes are 82 % on the front: without ABS, the front wheels lock and the car goes straight on; with ABS, it keeps turning while braking.
- **F1**: 800 kg, Cl·A of 4.2. At 250 km/h, downforce almost doubles the load on the tyres: about 3.2 g against 2 g at 100 km/h. Traction control holds rear slip around 0.08 at launch, against 1 without it, and the car accelerates harder.
- **Drift**: 480 N·m rear-wheel drive, **40 % front / 60 % rear weight distribution** like a rear-engined car, rear tyres with less grip and a progressive drop past the peak. The overhanging rear mass creates a pendulum effect: lifting off mid-corner, the centrifugal force on the heavy rear wins and the car pivots (about 80° of slip without aid, against 17° with a 52/48 split). The same weight loads the driven wheels and helps drive out of the slide. The limited-slip differential keeps both rear wheels together; at full throttle from a standstill, they spin (slip ratio of 1.6) and the revs shoot up. The tests hold a slide always above 30° for more than 8 seconds, without dropping below 45 km/h.
- **Crawler**: 2.1 t, 2.45 m wheelbase, 35-inch tyres, 600 N·m. A part-time transfer case: four-wheel drive with the centre locked, a 4:1 low range (84:1 overall in first) and open axle differentials that the driver locks (X), the rear first. Soft, long suspension (1.2 Hz, 12°/g, body stops at 30 cm and 17°), a quick automatic (a 0.35 s cut in low range halfway up a steep climb rolls the car back) and traction control. It drives a 5 m dirt trail (82 % grip) with grades up to 50 % and rocks up to 38 cm tall, about one every 9 m (`src/world/rocks.ts`): each is a smooth hump the wheels climb (`CarPhysics.relief`) and push against (`CarPhysics.climb`: the face holds a wheel back by its load × the rock's slope, and pushes it on coming down), drawn with the road at the heights the wheels feel (within 2 cm). `tests/crawler.test.ts`: from a standstill it climbs the trail's steepest grade in either range without rolling back; coasting into a rock at 6 km/h, its face stops the car and rolls it back, where the relief alone would let it roll 2.8 m on; a touch of throttle (5 %) in low range takes it over at a walk (6 km/h); crossed up 25 % uphill, with a wheel unloaded, open differentials crawl at 3.4 km/h and lockers climb out (46 km/h after 6 s).

These figures are checked by `tests/vehicle.test.ts`.

`tests/assists.test.ts` runs a **simulated keyboard driver** (`tests/bot.ts`) on the real roads of each mode: all-or-nothing keys, the same ramps as the game, braking only for corners it sees coming, late reactions. On three road seeds, with the default aid:

| Mode | Scenario | No aid | With aid |
| --- | --- | --- | --- |
| F1 | 1 minute entering corners 50 % too fast | 2 to 3 spins | 0 spins, max slip 7 to 11° |
| Drift | 1 minute at full throttle, a tug of handbrake at corner entry | 15 to 17 spins | 0 spins, 43 to 50 s of sliding |
| Highway | sharp flick at 90 / 150 / 180 / 200 km/h | spins from 180 | progressive slide of 6 / 9 / 14 / 17° |

### Tyres

`src/vehicle/tyreWear.ts` gives each tyre a **surface** and a **carcass** temperature and a **wear** level. It is plain simulation code (no three, no DOM, no randomness) stepped at the 240 Hz physics rate, so it is deterministic and frame-rate independent.

- **Heat**: the sliding power of the contact patch, P = |Fx·v_slip,x| + |Fy·v_slip,y|, heats the surface (a share a); carcass flexing adds b·Fz·v. Surface and carcass exchange heat by conduction; the surface loses heat to the air (h0 + h1·v^0.8, so tyres cool on long straights) and to the track (air 25 °C, track 35 °C). Capacities and conductances scale with tread width (F1: 305 mm front, 405 mm rear).
- **Grip**: useful temperature T = 0.6·T_surface + 0.4·T_carcass. Full grip inside the compound window, smooth Gaussian loss outside (−10 % 40 °C below, −8 % 25 °C above, capped at −25 %). Wear costs 4 % linearly up to the cliff (70 %), then drops to −20 % at 100 %. tyreGrip = compound × temperature × wear, applied in one place: each wheel's μ·Fz in `CarPhysics`.
- **Wear**: du = k·P·dt·f(T), with f doubling 20 °C above the window: sliding, locking and spinning wear the tyres far more than clean driving.
- **Sets**: a `TyreSet` (compound + 4 states) belongs to the car (`Player`), not to the physics; `Player.fitTyres(compound)` fits a new set out of the blankets (70 °C), ready for pit stops. It serialises to a few dozen numbers and keeps a per-lap history (mean temperature, wear).

Calibrated values: surface/carcass capacity 320 / 6000 J/K, conduction 1400 W/K, air 6 + 2·v^0.8 W/K, track 12 W/K, a = 0.52, b = 0.0112 (for a 0.3 m tread).

| Compound | Grip | Window | Heat | Thermal inertia | Wear (1/J) |
| --- | --- | --- | --- | --- | --- |
| Soft (S, red) | 1.000 | 90–110 °C | 0.96 | 0.9 | 3.4e-8 |
| Medium (M, yellow) | 0.988 | 95–115 °C | 1.00 | 1.0 | 2.3e-8 |
| Hard (H, white) | 0.977 | 100–120 °C | 1.04 | 1.5 | 1.6e-8 |
| Road (highway, drift) | 1 | −100–400 °C | 1 | 1 | 0 |

Measured at Silverstone by `tests/tyreStint.test.ts` (bot of `tests/lapBot.ts` on the ideal line at 95 % of its speeds, slowing with √grip, medium wear):

| Compound | In window after | Cliff (70 % wear) on lap | Early-stint gap |
| --- | --- | --- | --- |
| Soft | 0.73 lap | 18 | — |
| Medium | 1.05 laps | 27 | +0.54 s vs soft |
| Hard | 1.87 laps | 41 | +0.55 s vs medium |

No surface passes 140 °C in normal driving (about 135 °C peaks); a lock-up passes it within a second. Past the cliff, laps are 2.5 to 4 s off the stint's best.

**Race rules** (`src/core/raceRules.ts`): settings chosen by the host, the same for every car, kept apart from the player's local settings. The first one is **tyre wear**: off, low ×0.5, medium ×1 (default), high ×2, very high ×3. Solo, the player is the host: the start menu shows a **Tyres** section for the F1 (starting compound and tyre wear). On circuits the F1 HUD shows the **tyre indicator** (bottom right): the car from above, each tyre coloured by temperature (blue cold, green in the window, orange then red when overheating), its wear, and the compound letter. It hides with the HUD (H) or from the settings.

## Traffic and collisions (highway mode)

- **IDM** (`src/traffic/idm.ts`): each car follows the one ahead in its lane, including the player. The desired speed depends on the lane: the rightmost is the slowest, and that's where most trucks drive.
- **Lane changes**, simplified MOBIL style: a car overtakes a slow vehicle or moves back right if the lane is clear. It checks the gaps ahead and behind in the target lane, signals for 1.6 s, then moves over in 3 s. It aborts if the gap closes.
- **Detection** (`src/traffic/sat.ts`): oriented boxes tested with the separating axis theorem. The axis of least overlap gives the normal and the depth; the deepest corner gives the contact point.
- **Response** (`src/traffic/impulse.ts`): a normal impulse with rotation and restitution, then tangential Coulomb friction. Linear and angular momentum are conserved (tested). Cars that are hit become free bodies that slide and spin, then ease back into a lane and rejoin the flow. The bodywork dents locally, the camera shakes slightly and a dull thud plays. Guardrails are contacts against a fixed wall.
- **Near misses**: passing within 0.8 m sideways, without contact, is counted.

## Motorway (highway mode)

`src/world/highway.ts` turns the endless highway into a proper motorway, laid out deterministically from the seed in 1 km blocks:

- **Cross-section**: hard shoulder on the right only, a narrow verge on the left, a central reservation with a concrete barrier and double-armed lamps, and the **opposite carriageway** with its own traffic coming the other way.
- **Twin-tube tunnels** (about one block in four, 300 to 720 m): tiled walls, ceiling lights, a concrete head wall at each portal and a hill over the top whose slopes come down beside the road in front of the portals. No rain falls inside.
- **Overpasses** crossing both carriageways on piers, with their approach roads on embankments.
- **Junctions**: a blue sign 700 m before the exit, 300/200/100 m countdown markers, the hard shoulder as a deceleration lane (dashed edge line), then an exit slip road that tapers off the shoulder's edge, climbs once clear of it and runs onto the overpass deck through a gap in its parapet; across the deck an entry slip road comes down, reaches the shoulder level with it and becomes an acceleration lane. Cars in lane 0 sometimes signal and leave; others join from the slip road, signal and merge when there is a gap (IDM gap check). The barrier opens on the 2 m segment where the exit starts to leave the shoulder and closes where the entry is back on it, so you can take the exit too, drive over the overpass and come back down.
- **Roadside life**: orange emergency phones every 2 km and, now and then, a broken-down car on the hard shoulder with its hazard lights flashing.

The ground is shaped through a hook in the terrain (`Terrain.shape`): flat under the opposite carriageway, embankments under the raised slip roads and the overpass approaches. Raised ground gives way to the motorway's flat strip, and cuttings stay down for a terrain cell's diagonal beside the slip roads and around the decks, so no triangle of the terrain grid ever covers the asphalt.

**Slip road joins** (`src/world/sideCorridor.ts`): a slip road is a *side corridor* described in the motorway's coordinates (a band [u0, u1] and a height at each s), not a second road. `CorridorJoin` clips it to beyond the road's paved edge, so nothing is drawn twice; its surface is flush with the road's outer strip (the shoulder, `SHOULDER_DY`); `breaks()` finds where its clipped band changes shape (starts to reach beyond the edge, comes off it), and the mesh puts a row there so its edge follows the physics exactly. The wheels stand on exactly what is drawn: `HighwayLayout.pavedHeight` gives the slip road, its link to the deck or the deck itself under each wheel's own arc length (`Player` no longer takes the car centre's), and the carriageway's strips keep their drawn heights (`RoadPath.surfaceDy`: kerbs +5 cm, shoulders −2 cm). `tests/slipJunction.test.ts` probes the real vertex buffers at three junctions: no gap, step or physics/drawing difference above 2 cm, no flicker, no grass over asphalt; and a car drives the exit, the overpass and the entry without leaving its ground by more than 1.1 cm. The pit lane will join the circuits through the same `CorridorJoin`.

## Procedural world

- **Road** (`src/world/road.ts`): the curvature κ(s) is a smoothed noise of the arc length, with a dead zone that creates straights. The heading is the integral of the curvature, which gives a sequence of clothoid-like arcs. A slight restoring force on the heading keeps the road from turning back on itself. Elevation follows a gentle noise. Everything is deterministic for a given seed, and the samples are indexed in a spatial grid for world → road projections.
- **Road chunks** of 100 m, built ahead and removed behind: markings as colour bands (no decals, so no z-fighting), kerbs, guardrails, street lights and signs.
- **Terrain tiles** of 256 m around the car: fBm hills, flattened under the road with a gentle embankment. Trees and rocks are instanced per tile. Each tile or chunk is built in local coordinates, which keeps float32 precision good however far you drive. Everything outside the view radius is freed (geometries and instance buffers).
- **Sky**: a gradient dome (shader) with sun, clouds and stars, a slow day/night cycle (one game hour every two minutes) or a fixed hour. The fog takes the colour of the horizon. Headlights and street lights come on at night. Mist and light rain are optional; rain slightly reduces grip.

## Real circuits

The menu offers "Endless road" or a circuit: the 24 on the F1 calendar, then 16 historic circuits (Paul Ricard, Magny-Cours, Imola, Hockenheim…). The scripts that generate the data are in `scripts/` (see each one's header). The layouts come from [bacinger/f1-circuits](https://github.com/bacinger/f1-circuits) (MIT licence, © Tomislav Bacinger). They are GPS centrelines converted to metres in `src/world/circuitData.ts` (x = east, z = south, so the corners aren't mirrored).

- **OpenStreetMap layouts** (`scripts/fetch-osm-tracks.cjs` then `scripts/build-osm-trace.cjs`, output in `scripts/traces/`): 34 of the 40 circuits follow the track as OpenStreetMap draws it on the real tarmac (`highway=raceway` ways, often grouped in a `type=circuit` relation), instead of the coarse survey.
  - **Matching**: the old survey is walked every 2 m, and each step is snapped onto the nearest raceway segment going the same way. The matcher sticks to the same way unless another is 5 m closer, so it does not hop between layouts drawn side by side. When one circuit relation holds most of the matched ways and covers the whole lap, the matching is redone with that relation alone (Bahrain's GP layout rather than its Outer and Oval circuits).
  - **Clean-up**: wobbles under 1 m, or sideways jogs under 2.5 m with no net change of direction, are flattened (real chicanes shift the car well over 3 m); points where the line turns back are removed; straights are simplified within 15 cm. The loop starts on the relation's start-finish point when there is one near the surveyed start. Real widths are taken when tagged (between 10 and 20 m: Hungaroring 15 m, Portimão 14 m, Zandvoort 10 m). The traces are smoothed at σ = 4 m instead of 5.
  - **Checks**: a trace is only kept if its length is within 5 % of the official one, it never strays more than 30 m from the survey, it never turns back and it covers at least 92 % of the lap. Lengths come out within about 1 %, except Estoril (−4 %) and Indianapolis (−2 %).
  - **Six circuits keep the survey**: Madring and Jacarepaguá (nothing in OSM), and Albert Park, Singapore, Las Vegas and Sochi, whose public roads are not drawn as a track.
  - **Monaco** (a relation with a start-finish point): the line is exactly in place (it was 36 m off) and the tight corners keep their true radius. Its profile starts at 8 m on the line and climbs to 44 m at Casino; at Sainte-Dévote, a wider filter removes a bump caused by the buildings and the bridge.
  - The elevation profiles are recomputed along the new layouts.
- **Layout** (`src/world/circuit.ts`): a centripetal Catmull-Rom spline is passed through the surveyed points, then smoothed (Gaussian, σ = 5 m) to remove the survey's corners. It is finally resampled every 2 m. The length is adjusted to an integer number of samples, i.e. less than 0.1 % scale difference. The resulting lengths are within 1.5 % of the official lengths, except Indianapolis (3 % shorter) and Estoril (4.5 % shorter), whose surveys are shorter.
- **Loop**: a circuit's road is one lap repeated forever. The arc length keeps increasing lap after lap and the heading stays continuous across the line, so physics, camera and projection work with no special case. The whole track is built on load, which lets you see the other side of the circuit; only the terrain is loaded around the car.
- **Crossings**: where the layout crosses itself (Suzuka's figure eight), the second branch rises onto an 8 m bridge with 220 m ramps. The terrain stays at the level of the lower branch, and pillars hold up the bridge.
- **Dressing**: kerbs in corners (see below), a chequered start line, a gantry, a grandstand and pits along the main straight. Street circuits (Monaco, Singapore, Baku, Jeddah, Las Vegas) are narrower and lined with barriers. Night races are lit, and the scenery is desert in Bahrain, Qatar, Abu Dhabi, Jeddah and Las Vegas.
  - **Brake marker boards** (`src/world/brakeBoards.ts`): white panels with 3, 2 and 1 slanted black bars stand 150, 100 and 50 m before the turn-in point of every heavy braking zone (where the F1's target speed drops by more than 60 km/h: at Monza T1, Roggia, both Lesmos, Ascari and Parabolica), on the outside of the corner ahead. They are placed from the F1's speed profile whatever car is driven, so they never move. Where corners come too close together (chicanes), only the boards past the exit of the previous corner are kept, and none stands on another part of the track. The panel's inner edge is 1 m past the outer edge of the shoulder (`road.halfWidth + 1` from the centreline: half the track, the kerb and the 7 m shoulder, about 9 m from the edge of the tarmac); on street circuits it stands just behind the barrier, its inner edge flush with the barrier's face. The boards are merged into the trackside mesh (no extra draw call). Placements (`s` along the lap, side) are plain data in `src/world/trackside.ts`, apart from the geometry, for the rest of the trackside dressing to reuse.
- **Kerbs** (`src/world/kerbs.ts`, pure): one decision, `RoadPath.kerbAt(i, side)`, says which kerb lines each 2 m sample on each side, and both the road mesh and the wheels read it; `RoadPath.kerbDy(s, u)` is the height the mesh draws and the wheels feel (`surfaceDy(s, u)` adds the shoulders). The band is 1.2 m wide beside the asphalt. Through corners (curvature tighter than 260 m radius, 45 m on street circuits, 24 m either side), the rules lay a **standard** kerb at the inside and a **flat** painted one at the outside, the nearest apex deciding in a chicane; along the straights the band is a flat strip of tarmac run-off (grip 0.92). Four types, each a profile across the band (`u` from the asphalt edge) and along it:

  | Type | Profile | Ridges | Rumble |
  |---|---|---|---|
  | Flat | 1 cm, painted, 1 m blocks | none | joints every 1 m, soft |
  | Standard | ramps up over 30 cm to a 3 cm body, back down over the outer 30 cm | 2 cm sawtooth every 30 cm (5 cm at the crest) | speed ÷ 0.3 m |
  | High | the same at 5 cm | 3 cm every 50 cm | speed ÷ 0.5 m |
  | Sausage | flat, with a 12 cm rounded hump on its outer half (yellow) | none | 1 m segments |

  The 30 cm pitch is what onboard footage sounds like: a 150–250 Hz buzz at 160–270 km/h. Grip 0.95 on every kerb in the dry; wet paint holds 0.6 of the rain's grip on top. The mesh draws each kerb's mean profile in pieces between its breakpoints, red and white blocks, and where a kerb starts or ends the wheels follow the very triangles of the mesh. No rule ever lays a high kerb or a sausage: only kerbs laid by hand in the trackside data (`kerbs`, see below) do, over the rules. An F1 crosses a standard kerb at 100, 200 and 300 km/h with all four wheels on the ground (tested), and a sausage at 100 km/h throws a wheel in the air.
- **Timer**: lap and sector times, live delta and ghost (see [Timer](#timer) below).

- **Real elevation and landscape** (`src/world/circuitElevation.ts`): altitudes come from a digital elevation model (EU-DEM 25 m in Europe, SRTM 30 m elsewhere), queried through the [OpenTopoData](https://www.opentopodata.org/) API. There is a point every 20 m along the track and a 150 m grid extending 1.2 km around the circuit.
  - These models see the tops of buildings, trees and bridges. The track profile therefore goes through a morphological opening (which flattens bumps shorter than 200 m, like the buildings along street circuits), then a sliding median (180 m) and smoothing. The gradient is then capped at 18 %, like Raidillon.
  - The grid around the circuit goes through a morphological opening (minimum then maximum over 3×3 cells), which flattens the buildings without touching the hills. A light noise adds the detail the grid doesn't carry.
  - On circuits built on flat ground (Singapore, Mexico City, Buenos Aires, Montreal, Albert Park, Indianapolis, Miami), lines of trees and buildings are too long for this filter. The profile there goes through a much wider opening (≈ 800 m), and the grid around it through a 5×5 cell opening.
  - On coastal circuits, everything at sea level becomes water. A 40 m grid covers the 300 m around the track, which brings out harbours and seafronts, and the bank down to the water is short. Sea level is set per circuit (the Caspian, at Baku, is at −28 m).
  - At the Suzuka crossing, the upper branch is raised to pass at least 8 m above the other.
  - Where another part of the track passes just below (the Suzuka bridge, the Monaco hairpin above the tunnel) or very close and lower, the terrain follows the lower road. It therefore never covers a track. The track edge drops to the ground like a retaining wall, except above another road, and pillars hold up anything floating more than 4 m above the ground.
- **Real Monaco scenery** (`src/world/cityScenery.ts`, data in `src/world/city/monaco.ts`): taken from [OpenStreetMap](https://www.openstreetmap.org/copyright) (© OpenStreetMap contributors, ODbL licence) with `scripts/build-city.cjs`. The data is only downloaded if you choose Monaco (27 KB compressed).
  - **Buildings**: the 803 buildings within 350 m of the track are extruded to their real height (number of floors × 3.2 m when OSM gives it, otherwise estimated from the footprint). The façades are in Riviera colours, with a band of windows per floor (12 at most), and low buildings have tiled roofs. Any building that would encroach on the track is removed, except above the tunnel, where it rests on the roof.
  - **Tunnel**: where the track runs along an OSM road tunnel (the one on Boulevard Louis II), it is covered, with walls, a ceiling and a row of lamps. A 7-storey hotel block, like the Fairmont, sits on the entrance: it starts 16 m before and goes 140 m inside. It widens on the sea side and stops dead if it touches another part of the track.
  - **Harbour**: the OSM coastline (land on the left, sea on the right) decides what is sea or quay within 150 m. The basins of Port Hercule are therefore in place, with a short bank down to the water. Yachts of 18 to 52 m, with one to three decks or under sail, are moored stern-to along the pontoons and quays visible from the track: they stick out past the barriers, as in real life. Monaco's data is preloaded as soon as the circuit is chosen in the menu.
  - **Around**: swimming pools (including the Stade Nautique) and palm trees where OSM has trees replace the generic pines and rocks.
  - **Ground**: it is paved and in light stone, and gives way to scrubland above 95 m. The tall retaining walls are stone.
- **Street circuits** (Monaco, Singapore, Baku, Jeddah, Las Vegas): kerbs only in corners tighter than 45 m radius, plain-coloured advertising boards (no brands) on the barriers, and semi-transparent catch fences on posts, leaning towards the track at the top.
- **Banked corners**: Hugenholtz (19°) and Arie Luyendyk (18°) at Zandvoort, and the oval turn at Indianapolis (9°). The track, terrain and car follow the banking. In the physics, gravity pulls down the banking, and tyre load increases when turning into the slope (a·tanθ): you go faster than on the flat, which the tests check.

- **Racing line** (`src/world/racingLine.ts`, "Racing line" setting: off, corners only, or full):
  - **The line** has minimum curvature: each point is moved to where the bend through its neighbours is most even (bi-Laplacian target (−P[i−2k] + 4P[i−k] + 4P[i+k] − P[i+2k]) / 6, from far neighbours to near ones). It stays inside the track, minus half the car and a margin (40 cm, 90 cm along barriers). So it swings wide before a corner, clips the apex and runs wide again. A first version flattened lengths instead of curvature: that is the shortest path, which hugs every inside and made hairpins impossible to take.
  - **The speed profile** combines three limits:
    - tyre grip, with downforce and some μ lost as the load rises;
    - the steering lock, which shrinks with speed in the car model (that is what limits quick chicanes; hairpins tighter than full lock are taken by rotating the car on its tyres);
    - how fast the lateral load can change (v³·|dκ/ds| ≤ 60 m/s³, for S-bends).
    A forward pass then limits it by power and traction, and a backward pass by braking.
  - **Margin**: the targets are 95 % of the computed limit. A bot following the line with the game's physics and default driving aid stays on track at Monaco, Monza, Silverstone and Spa at 95 %, but runs wide here and there at 100 %. Monaco's Loews hairpin comes out at about 45 km/h (about 48 in reality).
  - **The markers** are dashes every 6 m over the 190 m ahead of the car. Their colour compares your speed with the target: green, you can keep the pace; yellow, lift; red, brake now (the deceleration needed exceeds 55 % of what the brakes can give). In "corners only" mode, the dashes are hidden on the straights.
- **Night on circuits**: every circuit has street lights, switched on at dusk, and warm overall lighting that rises with the night, like the floodlights of night races (Singapore has about 1,500). The F1 car has no headlights, like the real ones, which never had any: only its red rear light. Road cars keep theirs.
- **Race time**: with the slow cycle, a circuit starts at its Grand Prix start time (3 pm in Europe, 5:12 pm in Abu Dhabi, 8:30 pm for night races). A fixed hour chosen in the settings is respected.

### Timer

Pure logic with no three.js or DOM (`src/world/lapTimer.ts`, `sectors.ts`, `ghost.ts`, `lapTiming.ts`), fed every simulation step with the car's arc length and pose, so a game server can time a race with the same code. The HUD (`src/ui/hud.ts`) and the ghost's mesh (`src/vehicle/ghostCar.ts`) only read it.

- **Laps**: you start with a flying lap, 260 m before the line. The line crossing is interpolated within the simulation step. A lap is invalid if you leave the paved area, cross the line backwards, cut the track or use R. The best lap is saved for each circuit and each car.
- **Sectors**: three per circuit, a third of the lap each unless `SECTOR_OVERRIDES` (`src/world/sectors.ts`, empty for now) gives the real boundaries. Each sector time is interpolated at its boundary like the line. Colours as on an F1 timing screen, adapted to solo play: **purple** for the best time ever set in that sector on this circuit with this car (saved), **green** for the best of the session, **yellow** for slower. A sector gets its colour when it closes; the lap just completed stays on screen for 4 s. An invalid lap shows its sectors in yellow and sets no record (sector records are only committed at the line, for a valid lap).
- **Live delta**: next to the sectors, the gap to the reference lap at the same point of the track (`−0.214` in green when ahead, `+0.388` in red when behind), from the lap time the reference reached every 5 m from the line (interpolated). No delta until a reference lap exists.
- **Reference lap and ghost**: the best valid lap with a recording. It drives the delta and the ghost, a translucent copy of your car (no shadow, no collision) that replays it in phase with your lap in progress. In cockpit view it fades out within 12 m and disappears within 4 m. "Ghost (best lap)" in the settings hides it (on by default). A best lap saved before ghosts existed has no recording: the first valid lap of the session becomes the reference, then any faster one.
- **Ghost format** (`src/world/ghost.ts`, `version: 1`): replay data independent of rendering. A pose every 6 simulation steps (20 per second): position (1 cm), heading (1e-4 rad, unwrapped), steering, body roll and pitch, ground roll and pitch (0.005 rad), plus the lap time every 5 m (1 ms). Values are quantised when recorded, so a ghost replays the same whether just driven or loaded. Stored as JSON whose two streams are base64 varints of the 2nd differences (position, heading) or 1st differences (the rest): about 34 KB for a lap of Spa (7 km, 2:10) and 24 KB for Monaco. Replay uses Catmull-Rom on position and heading.
- **Storage**: in `localStorage`, per circuit and car, next to the best lap: one key per ghost (`route-douce-ghost-v1:<circuit>:<car>`) and the sector records. If storage is unavailable or full, they just last for the session. A ghost recorded on a lap of another length (a circuit whose layout changed) is dropped.

### Trackside data

What lines each circuit (ground surfaces, barriers, grandstands, pit lane), in track coordinates: `s` along the lap, `u` from the centreline on each side. Types and lookups (`surfaceAt`, `barriersNear`, `loadTrackside`) are in `src/world/tracksideData.ts`, with no three.js or DOM so a game server can share them. The full details are in the header of `scripts/build-trackside.ts`.

- **In game**: the ground surfaces, the barriers, the grandstands, kerbs laid by hand and the pit lane (below). The menu starts downloading a circuit's data as soon as it is picked; `World` exposes it as `world.trackside` (null on the endless road, and until it arrives: the game then plays as before and switches over when it lands). Beyond the kerbs, `Player.surface(s, u)` takes the zone under each wheel, else the circuit's natural ground (grass, or sand on the desert circuits; street circuits keep their pavements). The track and kerbs are the road's own (see Kerbs above), and the rain still scales the grip.

  | Surface | Grip | Rolling drag | Wheels sink |
  |---|---|---|---|
  | Tarmac run-off | 0.92 | 0.005 | |
  | Painted stripes | 0.85 | 0.005 | |
  | Grass | 0.55 | 0.04 | |
  | Gravel | 0.45 | 0.8 | 5 cm |
  | Sand | 0.40 | 1.0 | 7 cm |

  Values in `src/vehicle/surfaceGrip.ts`. Gravel drags far more than the spec's starting 0.30 so that an F1 coasting into a trap at 150 km/h, wheels straight, stops in about 72 m (60 to 80 m, tested; measured 71 m in Monza's Rettifilo trap in game).
- **Drawn on the ground** (`src/world/tracksideGround.ts`): exactly the zones the physics reads, in the lap's 2 m rows, over the shoulder and draped on the terrain's facets, with a polygon offset so nothing flickers: beige gravel with a light variation, pale sand, a run-off asphalt lighter than the track, green paint (blue and red stripes at Paul Ricard), and grass where the landscape is not already grass. The natural ground is left to the terrain, and street circuits draw nothing beyond their barriers. One mesh for the whole lap, one extra draw call, rebuilt when the quality changes the terrain's grid.

- **Barriers** (`src/world/barriers.ts`, no three.js): `buildBarrierSet` chains the data's pieces of one barrier (same kind and side, end to start) into runs, follows the curves every 2 m, and lays them out in world space once per circuit (`world.barriers`). Short OpenStreetMap pieces that leave the track at an angle, cut into steps of about 2 m, become one slanted line. Each kind has a depth across its line: wall 0.5 m, guard rail 0.3, tyres 0.7, Tecpro 1, fence 0.15. `Player` collides with them like the street circuits' rails (same impulse, camera shake and thud): each body corner past a barrier's face, each barrier end inside the body (hit end-on or side-on), the deepest first, up to four contacts a step. Which side of a barrier the car is on comes from where its centre was the step before, so even at 300 km/h (0.7 m per 120 Hz step, physics in 240 Hz substeps) nothing goes through a wall, whatever the angle (tested at Monza on every kind, 10° to 90°); walls hold from both sides, and barriers on another level (a bridge) are ignored. A car at 100 km/h hitting a wall at 15° is turned along it.
  **Street circuits** keep the walls of their road profile (`RoadParams.rails`, drawn with the advertising boards and catch fences by `roadMesh.ts`): OpenStreetMap knows only a small part of them (628 m of walls for Monaco's 3.3 km lap, none at Jeddah), so their data barriers are left out. One source per circuit, never two walls in one another. Without data (endless road, motorway, data still loading) nothing changes.
- **Drawn** (`src/world/barrierMesh.ts`) from the very same runs, each body exactly its depth: concrete walls, metal guard rails on posts, blue and red Tecpro blocks of 1.5 m, tyre walls (instanced stacks of four black tyres with a red or white band on top, 40 triangles each), catch fences in the street circuits' see-through material on dark posts. Three draw calls for the whole lap (solid bodies, fences, tyres); measured +3 to +4 in game with the stands (Monza, Silverstone, Bahrain).
- **Grandstands** (`src/world/standMesh.ts`): the footprints of the data that stay clear of every part of the track (tested on the 40 circuits), extruded into tiers that rise away from the nearest part of the track, cut from the footprint itself; stands of 8 m or more get a back wall and a roof on front posts. They share the barriers' draw call, and the cars hit them as solid blocks. The generic grandstand of the start straight (`circuitDecor.ts`) is only built when the data has no stand within 80 m of it.
- **Brake marker boards** that a barrier of the data would cut through (a catch fence, a wall under the post) move just behind it (`behindBarriers`).
- **Pit lane** (data: `scripts/pitLane.ts`): `entryS` → `exitS`, its centreline, its side and its `source`. 36 circuits of 40 have one; how it is driven is under "Pit lane in game" below.
  - **By name or tag** (`source: 'osm'`): OpenStreetMap lines named, in any case, pit, pits, pitlane, pit lane, pit road, box, boxes, boxen, Boxengasse, Boxenstraße, corsia box, calle de boxes, stand, stands, voie / sortie / entrée des stands or Bokszutca (whole words: not "Spitzkehre", not "Grandstand"), or tagged `raceway=pit_lane`, `service=pit_lane` or `pitlane=yes`. Excluded: areas, buildings, the straights that carry one of those words ("Ligne droite des stands", "Pit Straight") and other layouts' lanes (Indianapolis' oval pit lane and warm-up lanes). Every path through these lines that join end to end is tried; the longest that passes the guards wins.
  - **By shape** (`source: 'osm-shape'`, to be checked by eye), only when no named lane passes: unnamed raceways off the track (alone or joined end to end), with both ends within 20 m of the centreline, 80 % of their length off the track, 250 to 900 m long, past the start/finish line 8 to 40 m from the centreline and that far over 100 m of the start straight at least. Taken only when every passing path shares a line with the longest one (two different lanes would be a guess). Montréal, Shanghai and Jeddah.
  - **Guards**, on every candidate: the exit after the entry in the race direction, less than a third of a lap later, past the line; a length 0.7 to 1.4 times the lap distance it covers (200 to 1500 m by name); each point, projected on the stretch of lap between entry and exit, moving forwards (15 m back at most); beside the start straight at the line (5 to 60 m by name). The build prints why each candidate was turned down.
  - **Crossing the track**: Yas Marina's lane passes under the track on its way out (the exit tunnel, at s ≈ 282); the build flags any lane crossing the centreline away from its ends, and the game turns that one down.
  - **No pit lane**: Albert Park, Jacarepaguá and Madring (no raceway in OpenStreetMap), Sochi (an unnamed raceway beside the straight passes every guard but is 1069 m long, beyond the 900 m allowed by shape: a manual correction can confirm it). A manual `pitLane` gives any circuit one (`source: 'manual'`).

- **Sources**, by priority: manual corrections > OpenStreetMap (© OpenStreetMap contributors, ODbL) > default rules. The rules depend on the circuit's style (classic, modern or street): gravel or painted run-off outside the fast corners, a tarmac run-off at the end of the heavy braking zones, grass (sand in the desert) elsewhere. No data comes from Google, Bing or Esri imagery.
- **Regenerate**: `node scripts/fetch-trackside-osm.cjs` downloads what is missing into `scripts/trackside/osm/` (versioned, so the build runs offline; delete a file to fetch it again), then `npx vite-node scripts/build-trackside.ts [ids…]` projects everything onto the game's own centreline and writes `src/world/tracksides/<id>.ts`. Regenerate whenever a circuit's centreline changes (a test checks the lap length).
- **Manual corrections**: `scripts/trackside/manual/<id>.json`, never overwritten (template: `_example.json`). Zones (`surface: "none"` clears one), barriers, stands, removals of OSM or rule items over an `s` range, the pit lane, the style.
- **Kerbs laid by hand** (`kerbs` in the manual file: `[{ "s0", "s1", "side", "type" }]`, packed `[s0, s1, side, type]`): a type (`flat`, `standard`, `high`, `sausage`) over a stretch of one side, replacing the rules there (a range wrapping past the line is cut in two; an unknown type stops the build). When the data arrives, `World` hands them to the road and rebuilds its mesh. No circuit has any yet. The build's manual rules are in `scripts/tracksideManual.ts` (tested): a manual pit lane or kerb beats OpenStreetMap and the rules.
- **Developer mode** (` key, ² on AZERTY; nothing is saved, nothing changes in the game): a panel in the top left corner shows `s`, `u`, the speed, what lies under the car and where it comes from (track, kerb and its type with `rule` / `manual` / `pit lane junction`, a zone with `osm` / `rule` / `manual`, the circuit's ground, the pit lane with its source), and whether the circuit's pit lane is in play or why not. While it is shown:
  - **K**: marks a zone corner where the car's centre is; drive to the opposite corner and press K again: the zone line (`{ "s0", "s1", "side", "u0", "u1", "surface" },`, the surface under the first mark or gravel) is copied to the clipboard and printed in the console, ready for `"zones"`.
  - **P**: starts recording a pit lane; drive it from where it leaves the track to where it joins it again (an aerial photo beside, as a visual reference only), press P again: the `"pitLane": {…}` entry (`entryS`, `exitS`, `side`, the path kept to 30 cm) is copied, as from OpenStreetMap. It needs 100 m at least.
  - **O**: copies the circuit's pit lane, whatever its source, as a manual entry: an `osm-shape` lane checked by eye becomes `manual`, hence in play, once pasted and rebuilt.
  The tools' logic is pure (`src/world/devProbe.ts`), the panel is `src/ui/devPanel.ts`. Paste into `scripts/trackside/manual/<id>.json`, then `npx vite-node scripts/build-trackside.ts <id>`.
- **Size**: one chunk per circuit, downloaded when it is chosen: 0.9 to 32.7 KB gzipped (Silverstone is the largest).
- **Coverage**: OSM is rich at Monza, Spa and Silverstone (38 to 52 % of the first 10 m past the kerbs) but has little next to the kerbs on most modern circuits (Bahrain, Abu Dhabi, Austin, Shanghai, Lusail…: their run-offs are not mapped), on the street circuits, and at Albert Park, Magny-Cours, Mugello, Estoril, Jacarepaguá, Buenos Aires and Watkins Glen. The rules fill the gaps.

### Pit lane in game

Simulation in `src/world/pitLane.ts` (no three.js or DOM, per car state serialisable: what a game server will decide), drawing in `src/world/pitLaneMesh.ts`, specification in `docs/specs/voie-des-stands.md` (session 1 of §7 done: lane and rules; the stop itself comes next).

- **Which lanes play**: one named or tagged in OpenStreetMap, or written by hand; one found by its shape alone (`osm-shape`: Montréal, Shanghai, Jeddah) waits to be checked by eye and copied into the manual file (developer mode, O). A lane that does not project cleanly on the lap is turned down with the reason, and the circuit plays exactly as before; the start hint and the L key then say "Pit lane unavailable on this circuit". In play: 29 circuits. Beside the track, a lane OpenStreetMap puts too close for the pit wall, even over the kerbs, moves out by up to 5 m and eases back onto the data at 27° towards its junctions (Baku, Marina Bay). Turned down: Yas Marina (its exit passes under the track, in a tunnel the game does not build), Indianapolis (its entry stops 20 m short of the track: another layout's), the three shapes, and two held back by hand (`HELD` in `pitLane.ts`, until one is recorded): Spa (a car following the lane leaves it round the inside of La Source) and Paul Ricard (its entry overlaps itself inside the corner). No data: Albert Park, Jacarepaguá, Madring, Sochi. The data test lists every reason.
- **A corridor of the track**: the data's line projected on the lap looking ahead only (up to 160 m on: a lane inside a hairpin belongs to the leg after it), one row per lap sample (2 m), the fast lane (6 m) centred on the data's line and a working lane (5 m) along the garages (Monaco: 5 + 3.5 m), clipped to the kerbs' outer edge where it meets the track (`CorridorJoin`, `sideCorridor.ts`), flush with the shoulder it replaces. Where it lies over the road's shoulder the road mesh draws it (`RoadHooks.corridor`), beyond the lane's mesh; the physics reads the very triangles drawn (`PitLaneLayout.locate`), so wheels and paint agree exactly. Inside a tight corner, or where the data's line and the lap's rows drift apart (a lane cutting inside a corner while the lap's samples sweep round it: Monaco's inside Antony Noghes, Austin's inside turn 1), the lane follows its own centreline as a ribbon, eased onto the rows at both ends. Over the shoulder inside a corner, it narrows to what lap coordinates hold (3.5 m at least).
- **Rules**: asphalt (grip 1), heard as asphalt; leaving the paved area does not void the lap in the lane, and the timer accepts the jumps of `s` where the lane cuts inside a corner. White lines along the kerbs' edge at the entry and the exit, from where the whole fast lane is across: crossing one, either way, voids the lap ("Pit entry line crossed"). Speed limit 80 km/h, 60 at Monaco (the only override, with its source in the code), from 60 m before the garages to 60 m after them within the walled part: one excess voids the lap once ("Speeding in the pit lane"). The **limiter** (L) cuts the throttle back to hold the car just under the limit (HUD "pit limiter · 80 km/h"). No kerb where the lane meets the track.
- **Walls**: the pit wall (0.5 m concrete) along the lane's inner edge where it is clear of the track, a data barrier like the others (the data's barriers between the track and the back of the garages make way for it, as do zones and stands over the lane). Street circuits keep their road wall as the pit wall: it opens over the lane's mouth and 8 m either side, per 2 m segment, collisions included.
- **Garages** along the straightest stretch of the lane (or `boxS`), one per 14 m slot, open fronts in team colours, solid for the cars; they replace the generic grey boxes of the start straight where a lane is in play. The slots are a list (`PitLaneLayout.slots`, the middle one marked in yellow on the ground) for the stop to come. Speed limit lines across the lane and boards (80 / 60, struck through at the end).
- **Around it**: the terrain lies 8 cm under the lane and its garages (no causeway, no facet through the asphalt), trees and rocks keep off it, light posts and the generic grandstand too; Monaco's buildings, yachts and palms keep off it, and it never lies over water.
- **Cost** (measured in game): 2 draw calls and 3 804 triangles at Silverstone, 2 and 1 456 at Monaco (the pit wall shares the barriers' call). Main bundle 1,134.74 kB (gzip 353.61) → 1,167.87 kB (gzip 366.99).

## Architecture

```
src/
  core/      fixed-step loop, input (keyboard, gamepad, touch, rumble), WebAudio audio, engine loop playback (seams, copies), per-car engine sound events (gearshifts, pops, limiter) and rolling sounds (kerbs, loose ground, plank, lock-ups), RNG/noise, maths, settings, race rules
  world/     road, chunk meshes, terrain, tiles and scenery, sky, rain, streaming
  vehicle/   tyres, gearbox, physics, player car, low-poly models, camera, skid marks and smoke
  traffic/   IDM, SAT, impulses, traffic system
  modes/     one config per mode (road, car and its sound, traffic, camera)
  world/circuit*.ts   real circuits: data, lap building, dressing
  world/kerbs.ts   kerb types and profiles (pure)
  world/trackside*.ts   what lines the circuits: data (on demand), lookups, ground surfaces
  world/barriers.ts, barrierMesh.ts, standMesh.ts   barriers and grandstands: collision layout (pure), meshes
  world/lapTimer.ts, sectors.ts, ghost.ts, lapTiming.ts   timer: laps, sectors, delta, ghost recording (pure)
  ui/        menu, HUD, settings panel, touch controls, styles
  game.ts    orchestration
tests/       Vitest tests of the pure functions
```

## Performance

At medium quality, measured in the development browser:

- a steady 60 fps;
- about 60 to 190 draw calls;
- a JavaScript heap stable between 40 and 65 MB over a drive of several kilometres;
- the same number of geometries after six mode changes, so no leak.

Low quality reduces view distance and tree density, and turns off shadows.

For debugging, `window.__game.debug()` returns fps, speed, position on the road, draw calls and geometry count, and `soundEvents`: the upshifts, downshifts, high-rev lift-offs (`overrun`) and rev-limiter hits detected since the drive started, plus the exhaust pops actually played (none when the sound is muted). `engineLoop` gives the engine rpm, the loudest recorded loop and its playback rate (1 = as recorded). `rolling` gives the rolling sound levels of the last frame: kerb rumble on the left and right and its frequency (`kerbHz`), gravel, grass, sand and where they are heard (`loosePan`), plank, lock and scrub (computed with the sound muted too).
