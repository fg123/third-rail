# NYC Subway 3D Simulator — Engineering & Geometry Design Standards

Permanent reference specification and pre-merge checklist for adding new NYC Subway routes, track segments, multi-level interlockings, portals, stations, cab improvements, and audio systems without reintroducing visual, structural, or physics regressions.

---

## 1. Data Sources & Track Geometry Standards

1. **Authoritative Datasets (`data/`)**
   - Always derive station coordinates and route memberships from MTA Stations CSV + GTFS (`routes.txt`, `trips.txt`, `stop_times.txt`, `shapes.txt`) inside `scripts/compile-network.mjs` and `scripts/compile-irt-lines.mjs`.
   - Use **exact GTFS shapes** (e.g., `6..S01R`, `7..N35R`) resampled uniformly via `buildUniformResampledSpine(..., stepM = 8)` rather than straight point-to-point polylines between stations so curves and superelevation/curvature cues match real-world track alignment.

2. **Grade, Curvature & Edge Join Tolerances**
   - **Maximum grade**: `<= 3.65%` across every segment (`Math.abs(p1.y - p0.y) / horiz <= 0.0365`). Use C1 trapezoidal ramps (`rampScalar` with `e = 0.15` parabolic fillets) so vertical acceleration transitions smoothly.
   - **Zero-grade station envelopes**: Station platforms (`183.5 m` standard IRT/BMT full-length) must sit outside vertical grade ramps; start/end ramps `>= 110 m` before/after station center `s`.
   - **Edge join continuity**: Adjacent edges in any route chain must satisfy `< 0.05 m` 3D endpoint gap and tangent dot product `>= 0.985`. Always split opposing or branching edges at the exact same spine sample index (`findIndexAtS`) using the exact same offset/elevation functions.

3. **Multi-Level Splits, Crossovers & Stacked Corridors (Two-Phase Clearance)**
   - **Never ramp vertically AND cross laterally over/under another track in the same zone.**
     - *Diverging / Merging vertically* (e.g., **Queensboro Plaza** `718` double-deck approach/exit): complete `>= 4.5 m` vertical separation FIRST while keeping lateral offsets clear, or flare laterally BEFORE ramping vertically.
     - *51 St / 86 St Lexington Ave Local–Express Stack* (`626–630`): keep upper local tracks tight side-by-side (`±2.4 m`, `Y = +3.5 m`, `LEX_LOC_UP_SB`/`NB`) directly above lower express tracks (`±2.4 m`, `Y = -4.0 m`, `LEX_EXP_LOW_SB`/`NB`). South of `51 St`, flare upper local tracks laterally out to `±9.2 m` (`s630+130 .. s630+300`) **before** raising express tracks (`s630+280 .. s631-115`) up to `Grand Central` (`631`).
   - **Car & Platform Clearance Envelopes**:
     - Division B (`B/D/N/Q`): car width `~3.05 m` (`halfW = 1.48 m`), length `18.35 m`.
     - Division A (`4/5/6/7`): car width `2.72 m` (`halfW = 1.36 m`), length `15.65 m`.
     - Minimum non-switch track center-to-center spacing: `>= 2.8 m` horizontally when `|dy| <= 4.2 m`.
     - Platform edge clearance: `distance(trackCenter, platCenter) >= plat.width * 0.5 + carHalfW - 0.15`.
     - Automated enforcement in `tests/network.test.ts` checks every edge and platform across the entire network on every `npm test`.

---

## 2. Tunnel, Portal & Elevated Viaduct Standards (`trackGeometry.ts`, `trackMath.ts`)

1. **Sealed Concrete Invert Floors (`tunnelFloorAcc`)**
   - Every non-bored underground edge (and stations) must emit wall-to-wall concrete invert floors so perpendicular multi-level crossing tunnels (`L`, `6`, `J/Z`, `A/C/E`, `7`) never show through beneath the roadbed.
   - Stagger `yOffset` (`-0.26 m` inner express, `-0.28 m` / `-0.31 m` 2-track, `-0.30 m` 4-track outer, `-0.42 m` station floor center with `0.20 m` thickness) so coplanar strips never z-fight.
   - On grade-separated split edges (`BW_CANAL_UP_SB_LOC` / `NB_LOC`), emit downward concrete retaining skirts (`-0.16 .. -3.2 m`) guarded by `isNearTrack` so upper local ties never float above the diving express cut.

2. **Vertical Steel I-Beam Bents & Overhead Roof Girders EVERYWHERE**
   - Use true merged flanged I-beam geometry (`createIBeamColumnGeometry(5.0)`) spaced every `3.5 m` in cut-and-cover tunnels and every `7.0 m` (`stepCount % 2 === 0`) between open station trackways, paired with overhead steel roof girders (`tunnelBeamTransforms`) every `3.5 m`.
   - Maintain **`1.78 m`** horizontal clearance (`isNearTrack(..., 1.78, 0.8, 4.9)`) — safe past `1.48 m` Div B + `0.15 m` half-flange = `1.63 m`, while ensuring `±1.98 m` 4-track center dividers render everywhere (`1.98 > 1.78`).
   - Station track-divider columns must additionally pass `!isNearPlatform(x, y, z, 0.55)` so columns never intrude into island or side platforms.

3. **Dark Inter-Station Tunnels & Persistent Headlights**
   - Do **not** place continuous bright fluorescent lights between stations. Use sparse dim amber wall bulbs (`0x8a6d3b`, `~73 m` wall spacing / `~60 m` bored-tube spacing) plus emergency blue callboxes (`~150 m`).
   - Underground ambient (`worldRenderer.ts`) stays dark (`hemiLight = 0.055 + stationLightFactor * 0.38`) and `leapLights` activate strictly near stations matching the train's vertical level (`Math.abs(pose.y - platY) < 4.5`) so double-deck lines don't leak station light across decks.
   - Keep `headlightLeft` & `headlightRight` `SpotLight`s directly on `cab.group` (toggle only `cabShellGroup.visible` per camera mode) so headlights illuminate tunnels in Cab, Window, Windshield, and Chase views.

4. **Portal Ramps & Ground Slabs (Zero Ground Slicing)**
   - In `src/sim/trackMath.ts`, `sampleExposureAtPathS()` for `structure === 'portal'` must compute exposure from elevation `Math.max(0, Math.min(1, (pos.y - 0.6) / 3.0))` — never a flat `0.55` constant! That keeps sky/daylight/ground slabs off until the train emerges above ground.
   - In `src/render/trackGeometry.ts`, `tunnelCutoffCheck(s)` on `isPortal` switches at **`pointYAtS(s) >= 0.8 m`**:
     - `y < 0.8 m`: full underground cut-and-cover tunnel enclosure.
     - `y = 0.8 m`: concrete portal mouth headwall lintel beam across the emergence opening.
     - `0.8 m <= y < 4.8 m`: continuous open-cut concrete retaining parapet walls (`2.35 m` tall) + sealed ramp floor.
     - `y >= 4.2 m`: transition onto elevated longitudinal girders & clear viaduct cross-bents.
   - Shoreline/ground slabs in `manhattanBridge.ts` must top out at `Y <= +0.05 m` (`manhLand`, `bkLand` centered at `-1.45` for `3.0 m` thickness) so portal ramps emerge above them unobstructed.

5. **Elevated Viaduct Cross-Beams & Piers**
   - Before placing wide multi-track elevated cross-beams, check 5 lateral sample points (`isCrossBeamClear`) against crossing/lower tracks (`isNearTrack(..., 2.2, 4.4, 0.8)`), falling back to compact `3.8–4.8 m` single-track cross-beams in diverging ramp zones (`IRT_7_CSQ`, `IRT_7_QBP_OUT`).
   - Every vertical pier in `elColumnTransforms` must both directly connect beneath an emitted cross-beam (`effCols` chosen alongside `effCenter`/`effWidth` — **never orphan piers**) AND pass vertical shaft clearance (`[0 .. pos.y - 1.25]`) via `isNearTrack(cPos.x, checkMidY, cPos.z, null, 2.15, checkHalfH, checkHalfH)`.

---

## 3. Station Platform Architecture Standards (`stations.ts`, `textures.ts`)

1. **IRL Platform Side, Door Side & Multi-Level Clearances**
   - Always check real-world island vs side platform layout and left/right door side (e.g., Queensboro Plaza `718` Upper EB = `LEFT`, Lower WB = `RIGHT`; Lexington `4/5` at `86 St`/`59 St` lower side platforms & `Grand Central`/`Union Sq`/`Brooklyn Bridge` islands = all `RIGHT`).
   - On lower-level decks under upper tracks (`*_EXP_*` at `Y = -4.0 m` below `Y = +3.5 m`, or `718_P_LO` at `+9.5 m` below `+16.0 m`), keep `roofY` compact (`4.10 m` for `_EXP_`, `4.22 m` for `718_P_LO`) and station walls capped (`4.4 m`) so upper decks never clip into upper tracks.
   - Widen underground side station ceilings (`plat.width + 8.0`) so tight 2-track stations (`51 St`, `86 St`, `Vernon Blvd`) seal cleanly at track centerline.

2. **Platform End Safety Barriers & Zero Floating Signage**
   - Every platform (`pts[0]` and `pts[pts.length - 1]`) gets 3 vertical steel end posts (`1.12 m`), mid steel crossbar, and yellow top safety bar (`endRailYellowTransforms`).
   - **Zero floating boards**: every station name sign (`stSignTransforms`), Zebra Board, 10/11-Car Stop Marker, Exit sign, and Countdown Clock requires a solid backing plate plus vertical ceiling hanger rods (underground/lower deck) or trackside steel stanchions anchored to the deck (elevated). Any reverse-facing double-sided plane must negate its right vector (`right.clone().negate(), up, tan`) to preserve right-handed front-face winding and unmirrored text.

3. **Vertical I-Beams, Staircases, ADA Elevators, Tiles & Station-to-Tunnel Seams (`stations.ts`, `trackGeometry.ts`, `textures.ts`)**
   - **5 m Painted Flanged Steel I-Beams**: `createUnitIBeamGeometry()` at `t = 0.16, 0.50, 0.84` per `15 m` segment (`colH` up to ceiling girder), with dark plinth bases and overhead steel cross-girders. Wide islands (`>= 5.2 m`) use twin column rows (`±0.33 * width`); narrow islands skip center `t = 0.50` in staircase/elevator segments.
   - **Wall Brick & ADA Tactile Aspect Ratios + Zero Z-Fighting**: `getWallTileTexture(..., repeatX = 3)` on `512 × 512` (`24 × 12` bricks) gives true `~2:1` horizontal subway bricks across `14.5 m` segments; `getAdaStripTexture(1, 14)` renders true circular raised yellow domes; platform skirts (`plat.height - 0.20`) sit strictly below concrete decks with `0.002 m` even/odd deck/wall stagger; overhead platform signs hang singly (`right, up, back`) without orthogonal crossings.
   - **Seamless Station-to-Tunnel Transitions**: Exclude only the true platform span (`[stopS - 0.96*platLen + 1.5, stopS + 0.04*platLen - 1.5]`), extend underground wall/ceiling runs by 1 boundary vertex (`extStart .. extEnd`), gate tunnel walls via `!isNearPlatform(..., 0.25)`, widen underground side-platform roofs inward (`plat.width + 11.4`), and cap both platform ends (`pts[0]` / `pts[last]`) with matte concrete wing bulkheads + overhead apron beams (`bulkheadTransforms`).
   - **Matte Cut-and-Cover Tunnels & Stacked Ceiling Continuity**: Render `roofMat` (`getTunnelCeilingTexture`) and `tunnelMat` as `MeshLambertMaterial` (zero headlight specular glare), overlap twin 2-track ceilings (`[-5.6, 2.45]` / `[-2.65, 2.45]`) and 4-track outer ceilings (`[-9.8, 2.45]`) across `51 St – 59 St` and deck splits, and add downward concrete retaining skirts on `LEX_SB_LOC` / `LEX_NB_LOC` above diving express tunnels.
   - **Exterior Car Detailing, Opposing Twin Door Leaves, 3D Vestibule & Flanged Wheelsets (`trainMesh.ts`, `textures.ts`)**: `getCarSideTexture` + `getCarDoorTexture` + `getCarInteriorDoorwayTexture` render brushed silver stainless fluting, MTA blue stripe, rounded dark-gasketed passenger windows with cabin interiors, illuminated LED side route signs, and overhead stainless door headers (`doorTopY = 66`, with red door-ajar indicator lens) with calibrated low-metalness stainless PBR (`metalness: 0.28, roughness: 0.44` + subtle `emissiveMap`). Each doorway splits into **2 independent opposing sliding door leaves** (`0.62 m` wide each, `carCount * 16` instances) that part by `±0.52 m` in opposite directions without covering adjacent windows, revealing a 3D recessed interior vestibule frame (`getDoorwayFrameGeometry`: jambs, threshold sill, central vertical stainless grab stanchion pole, overhead handrail, and MTA blue longitudinal bench seats). Every car rides on two detailed 3D bogie frames (`getBogieFrameGeometry`: equalizing side frames, bolster, 4 coil-spring journal housings, 2 axles, third-rail collector shoe beam) and 4 flanged steel wheels per bogie (`getWheelsetGeometry` at `X = ±0.72 m`, `Y = 0.42 m` touching `Y = 0` rail top).
   - **Underground Station Lighting (`worldRenderer.ts`, `stations.ts`)**: Underground stations use `4` warm leapfrogging `PointLight`s (`intensity = 52`, `distance = 92`, `decay = 1.15`), boosted station hemisphere fill (`0.055 + stationLightFactor * 0.88`), reduced in-station fog density (`0.0085 - stationLightFactor * 0.0038`), continuous overhead fluorescent light strips along every platform segment (twin rows on wide island platforms `>= 5.2 m`), and subtle self-lit `emissiveMap` fill on tiled station walls, concrete platform decks, and yellow ADA strips so stations are brightly illuminated while tunnels between stations stay genuinely dark.
   - **Staircases (`stairSegs`)**: concrete stepped flight (`12` steps rising to `roofY` underground; `10`-step enclosed descending stairwell under elevated decks), side parapet cheek walls, stainless handrails, and illuminated `"Exit ↗"` overhead sign (`getExitSignTexture`).
   - **ADA Glass & Stainless Elevators (`elevSeg`)**: 4 brushed stainless corner posts + transoms, translucent blue safety-glass shaft panels, split sliding stainless doors (`getElevatorDoorTexture`), and illuminated blue ADA `"ELEVATOR"` header lintel (`getElevatorHeaderTexture`).
   - **Props**: Digital MTA countdown clocks (`getCountdownClockTexture`), textured Help Point intercom pylons (`getHelpPointTexture`) + cyan beacon, and cylindrical trash bins — always skip benches/commuters inside `stairSegs` and `elevSeg`.

---

## 4. Terminal Turnback Crossover Switches, Camera, HUD & Audio Standards

1. **Terminal Turnback Crossover Switches (`ILK_TURN_*`, `trackMath.ts`, `shiftManager.ts`)**
   - Every bidirectional shift pair (`16` shifts across `10` unique physical crossovers) has a compiled Hermite S-curve switch (`ILK_TURN_*`) connecting the arrival throat behind the rear cab (`lastStop.pathS - trainLen - 28 m`) to the opposing return track (`dot >= 0.99`, grade `<= 3.65%`, `0` platform overlap).
   - Each crossover enforces a `15 MPH` speed zone and an `X-OVER` home signal automatically displaying **`DIVERGING`** when clear.
   - `trackGeometry.ts` skips emitting tunnel walls, ceilings, and bay columns on `ILK_TURN_*` edges (`isTurnSwitch`) while keeping running rails, ties, third rail, and invert floors so the interlocking chamber stays completely open.
   - Changing ends (`ShiftSimulation.createTurnaround`, key **`T`**, HUD button **`⇄ Change Ends (T)`**, or report modal button) uses `buildTurnaroundTrackPath` (`sliceEdge` reversed stub + `ILK_TURN_*` switch + forward `localSOffset` sliced merge edge) so the operator transitions seamlessly to the opposite cab without teleporting and physically drives across the switch onto the return mainline.

2. **Monotonic Car-Stop Alignment Bar, Route Minimap & Cameras (`stationOps.ts`, `hud.ts`, `cabInterior.ts`)**
   - **Stop alignment bar**: `computeStopMarkerNeedlePct` (`K = 16 m` continuous hyperbolic mapping) guarantees strictly monotonic needle progression across `[-150 m .. +25 m]` with zero piecewise scale jumps and pixel-matched `±1.5 m`, `±4.5 m`, and `±10.0 m` tolerance bands.
   - **Live Route Strip Minimap**: Collapsible right-side strip (`route-minimap`) renders all scheduled stops from origin/switch to final terminal with live interpolated train marker position and per-stop distances.
   - **Camera Views (`1..5`)**: `cab` (`1`), `window` (`2`), `windshield` (`3`), `chase` (`4`), and **`rear_peek` (`5:Back`)**, positioning outside the platform-side cab window looking backward along the full 10/11-car consist and illuminated open doorways (`doorwayBackingInst`).

3. **3D Platform Commuters (`stations.ts`)**
   - Populate every platform of all `52` stations with waiting commuters plus an alighting pool inside 5 shared `InstancedMesh`es (left/right animated stride legs, torso, head, backpack).
   - Strictly filter boarding/alighting agents via perpendicular (`sideDot` within `[carHalfW - 0.35 .. carHalfW + platWidth + 0.85]`) and longitudinal (`|tanDot| <= 14`) bounds against open train doorways on `openSide`, and safely abort `BOARDING_TO_DOOR` back to `WAITING` if doors close early.

4. **Cab Geometry & Textures (`cabInterior.ts`, `textures.ts`)**
   - Use industrial worn textures (`getCabPanelTexture`, `getCabBulkheadTexture`, `getCabControllerPlateTexture`, `getCabPlacardTexture`) with subtle `emissiveMap` so cab controls stay legible in dark tunnels with 0 extra lights.
   - House `aduScreen` and circular **MR/BP duplex + BC** `airPanel` inside the angled glare-shield `binnacleGroup` (`y = 0.295, z = -0.18`) clear above `slopedTop` so no bottom bezel or status pill clips.

5. **HUD Banners & PA Timing (`shiftManager.ts`, `paFormat.ts`)**
   - Only trigger `"Crossing Manhattan Bridge — Maintain 25 MPH"` on `bridge_manhattan` / `bridge_approach` segments (never on generic `elevated` Queens/Brooklyn viaducts!).
   - Expand street abbreviations (`St` -> `Street`, `Av` -> `Avenue`, `Sq` -> `Square`, etc.) via `formatStationNameForSpeech`.
   - Approach PA (`15..160 m`) announces only `"This is <station>."`; `'Stand clear of the closing doors, please.'` triggers exclusively in `closeDoors()`.

6. **Hybrid Real + Procedural Audio (`soundEngine.ts`)**
   - Combine decoded real `public/audio/` stems with 4-layer AC propulsion (stepped IGBT-VVVF sine/triangle inverter through resonant bandpass, continuous low-noise helical gearbox growl during coasting & traction, low-pass `< 95 Hz` sub-bass bogie rumble, subtle `60/120 Hz` cab HVAC hum), warm low-mid steel-wheel-on-rail rolling resonance (`175–390 Hz` & `390–780 Hz`, avoiding high-frequency white-noise static hiss), prominent rhythmic **4-axle bogie rail-joint `"ka-CHUNK ... ka-chunk"`** cadence every `10.2 m` (`4` layered strikes per rail joint across front and rear/coupler bogie trucks: `132 -> 36 Hz` bogie thump + `245 -> 62 Hz` wheel rim impact + `760 -> 310 Hz` metallic rail ring + `490–620 Hz` tight percussive steel joint knock), and multi-band stick-slip resonant curve flange squeal (`2180 / 3420 / 4750 Hz`, soft waveshaper).

---

## 5. Performance Budgets & Verification Checklist

- **Render budgets**: `< 600` WebGL draw calls across every camera view, `<= 8` dynamic lights (`1` hemi + `1` sun + `2` cab SpotLights + `4` station `leapLights`), `frustumCulled = false` on batched `InstancedMesh` instances.
- **Simulation isolation**: zero `three` imports inside `src/sim/` (`Vitest` runs pure Node math/physics tests).
- **Mandatory check pipeline before finishing any change**:
  1. `node scripts/compile-network.mjs` (if network/stations changed)
  2. `npm test && npx tsc --noEmit && npm run build` (`0` errors, all invariants passing)
  3. `node scripts/verify-browser.mjs` (`0` uncaught JS/WebGL errors, `4/4` real audio stems, max draw calls `< 600`)
  4. Visually inspect affected `screenshots/*.png` via `read_file` (station clearance, cab display unclipped, portal emergence, elevated piers, tunnels).
