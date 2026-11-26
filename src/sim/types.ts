export type StructureType =
  | 'cut_and_cover'
  | 'portal'
  | 'bridge_approach'
  | 'bridge_manhattan'
  | 'bored_tube'
  | 'elevated'
  | 'open_cut'
  | 'at_grade';

export type SignalAspect = 'GREEN' | 'YELLOW' | 'DIVERGING' | 'RED';

export type SignalTimerType = 'NONE' | 'GT' | 'ST';

export type MasterNotch = -5 | -4 | -3 | -2 | -1 | 0 | 1 | 2 | 3 | 4;

export type DoorSide = 'left' | 'right';

export type DoorState = 'CLOSED' | 'OPENING' | 'OPEN' | 'CLOSING';

export type TimeOfDay = 'am_rush' | 'day' | 'pm_rush' | 'night';

export type RealismPreset = 'authentic' | 'hardcore' | 'relaxed';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface TrackPoint {
  x: number;
  y: number;
  z: number;
  s: number;
  maxSpeedMph?: number;
}

export interface TrackEdge {
  id: string;
  bundleId: string;
  name: string;
  laneIndex: number;
  laneCount: number;
  structure: StructureType;
  maxSpeedMph: number;
  length: number;
  points: TrackPoint[];
  nextEdgeIds: string[];
  prevEdgeIds: string[];
}

export interface PlatformDef {
  id: string;
  name: string;
  type: 'island' | 'side';
  width: number;
  height: number;
  length: number;
  centerPoints: Vec3[];
  wallSide?: 'left' | 'right' | 'none';
}

export interface StationStopBinding {
  edgeId: string;
  stopS: number;
  platformSide: DoorSide;
  markerPos: Vec3;
  markerTangent: Vec3;
  zebraBoardPos: Vec3;
  zebraBoardNormal: Vec3;
  stopWindowHalfM: number;
}

export type StationVisualStyle =
  | 'herald_gold'
  | 'union_green'
  | 'canal_bmt'
  | 'grand_ind'
  | 'dekalb_6track'
  | 'atlantic_modern'
  | 'bmt_local'
  | 'ind_local';

export interface StationDef {
  id: string;
  gtfsStopId: string;
  name: string;
  division: 'A' | 'B';
  line: string;
  routes: string[];
  tileTrimColor: string;
  columnColor: string;
  style: StationVisualStyle;
  busyness: number; // 0.3 to 1.0
  center: Vec3;
  platforms: PlatformDef[];
  stops: StationStopBinding[];
  hasWestBellmouthStubs?: boolean;
  hasSecondAveFalseWalls?: boolean;
  isElevated?: boolean;
  structureKind?: 'subway' | 'elevated' | 'open_cut' | 'at_grade';
}

export interface SignalDef {
  id: string;
  edgeId: string;
  s: number;
  position: Vec3;
  tangent: Vec3;
  right: Vec3;
  timerType: SignalTimerType;
  timerSpeedMph: number;
  timerApproachDist: number;
  isHomeSignal: boolean;
  label: string;
  speedLimitAfterMph?: number;
}

export interface SpeedZoneDef {
  edgeId: string;
  startS: number;
  endS: number;
  limitMph: number;
  reason: string;
}

export interface ScheduledStop {
  stationId: string;
  stationName: string;
  edgeId: string;
  stopS: number;
  pathS: number;
  platformSide: DoorSide;
  scheduledArrivalSec: number;
  scheduledDepartureSec: number;
  dwellMinSec: number;
  isTerminal?: boolean;
}

export interface ShiftDef {
  id: string;
  routeId: string;
  routeColor: string;
  routeTextColor: string;
  direction: 'SB' | 'NB' | 'EB' | 'WB';
  directionLabel: string;
  headsign: string;
  carCount: number;
  division?: 'A' | 'B';
  carLengthM?: number;
  carWidthM?: number;
  edgeIds: string[];
  totalLength: number;
  scheduledStops: ScheduledStop[];
  totalDurationSec: number;
  description: string;
}

export interface AiSpawnDef {
  id: string;
  routeId: string;
  routeColor: string;
  routeTextColor: string;
  edgeIds: string[];
  initialS: number;
  carCount: number;
  maxSpeedMph: number;
  stopStationIds: string[];
  loop: boolean;
  isCrossing?: boolean;
}

export interface CrossingTunnelDef {
  id: string;
  name: string;
  routes: string[];
  points: Vec3[];
  width: number;
  height: number;
}

export interface BridgeSpec {
  manhattanAnchorage: Vec3;
  manhattanTower: Vec3;
  midSpan: Vec3;
  brooklynTower: Vec3;
  brooklynAnchorage: Vec3;
  axisTangent: Vec3;
  axisRight: Vec3;
  totalLength: number;
  mainSpanLength: number;
  sideSpanLength: number;
  deckWidth: number;
  towerHeightAboveWater: number;
  crownElevation: number;
  brooklynBridgeAnchorNorth: Vec3;
  brooklynBridgeAnchorSouth: Vec3;
}

export interface SkylineBuilding {
  id: string;
  footprint: [number, number][]; // [x, z]
  height: number;
  color: string;
}

export interface TerminalTurnaroundDef {
  fromShiftId: string;
  toShiftId: string;
  terminalStationId: string;
  switchEdgeId: string;
  arrivalEdgeId: string;
  stubFromS: number;
  stubToS: number;
  mergeEdgeId: string;
  mergeLocalS: number;
  terminalPlatformSide: DoorSide;
}

export interface CorridorNetwork {
  meta: {
    corridorId: string;
    name: string;
    generatedAt: string;
    originLat: number;
    originLon: number;
    trackCount: number;
    totalTrackMeters: number;
    stationCount: number;
    signalCount: number;
    buildingCount: number;
  };
  bridgeSpec: BridgeSpec;
  edges: TrackEdge[];
  stations: StationDef[];
  signals: SignalDef[];
  speedZones: SpeedZoneDef[];
  shifts: ShiftDef[];
  turnarounds?: TerminalTurnaroundDef[];
  aiSpawns: AiSpawnDef[];
  crossingTunnels: CrossingTunnelDef[];
  skylineBuildings: SkylineBuilding[];
}

export interface SystemRouteOverview {
  id: string;
  shortName: string;
  longName: string;
  color: string;
  textColor: string;
  division: 'A' | 'B' | 'SIR';
  shapes: [number, number][][];
}

export interface SystemStationOverview {
  gtfsStopId: string;
  stationId: string;
  complexId: string;
  name: string;
  division: 'A' | 'B' | 'SIR';
  line: string;
  borough: string;
  routes: string[];
  structure: string;
  x: number;
  z: number;
  lat: number;
  lon: number;
  corridorId: 'manhattan-bridge' | 'planned';
}

export interface SystemOverview {
  meta: {
    originLat: number;
    originLon: number;
    stationCount: number;
    routeCount: number;
    generatedAt: string;
  };
  routes: SystemRouteOverview[];
  stations: SystemStationOverview[];
}

export interface TrackPose {
  x: number;
  y: number;
  z: number;
  tangent: Vec3;
  right: Vec3;
  up: Vec3;
  grade: number;
  curvature: number;
  structure: StructureType;
  portalExposure: number; // 0 = deep tunnel, 1 = open sky/bridge
  edgeId: string;
  localS: number;
  pathS: number;
  maxSpeedMph: number;
}

export interface CarTransform {
  carIndex: number;
  center: Vec3;
  tangent: Vec3;
  right: Vec3;
  up: Vec3;
  frontBogie: Vec3;
  rearBogie: Vec3;
}

export interface AssistSettings {
  deadmanBypass: boolean;
  stopMarkerGuide: boolean;
  signalHudOverlay: boolean;
  autoCloseWarning: boolean;
  paAnnouncements: boolean;
  forgivingTimers: boolean;
}

export type TripReason =
  | 'NONE'
  | 'DEADMAN'
  | 'SIGNAL_OVERRUN'
  | 'OPERATOR_EMERGENCY'
  | 'OVERSPEED';

export interface TrainState {
  s: number; // distance along active shift path (meters)
  speedMps: number;
  accelMps2: number;
  jerkMps3: number;
  notch: MasterNotch;
  deadmanHeld: boolean;
  deadmanTimerSec: number;
  deadmanWarning: boolean;
  tripped: boolean;
  tripReason: TripReason;
  resetHoldSec: number;
  mainReservoirPsi: number;
  brakePipePsi: number;
  brakeCylinderPsi: number;
  doorState: DoorState;
  openSide: DoorSide | null;
  doorProgress: number; // 0 = closed, 1 = open
  headlightsOn: boolean;
  wiperOn: boolean;
  hornActive: boolean;
  speedLimitMps: number;
  grade: number;
  portalExposure: number;
}

export interface SignalRuntimeState {
  def: SignalDef;
  aspect: SignalAspect;
  tripArmAngleRad: number; // 0 = down/clear, PI/2 = upright/tripping
  timerRemainingSec: number;
  timerActive: boolean;
  timerCleared: boolean;
  occupiedBy: string | null;
}

export interface StopScoreEntry {
  stationId: string;
  stationName: string;
  stopErrorM: number;
  stopPoints: number;
  zebraBonus: number;
  scheduleDeltaSec: number;
  wrongDoorCount: number;
  passengersServed: number;
}

export interface ShiftProgress {
  elapsedSec: number;
  currentStopIndex: number;
  phase:
    | 'DRIVING'
    | 'AT_STATION_ALIGNED'
    | 'BOARDING'
    | 'READY_TO_DEPART'
    | 'COMPLETED';
  boardingProgress: number; // 0..1
  boardingRequiredSec: number;
  boardingElapsedSec: number;
  boardingCount: number;
  alightingCount: number;
  zebraCheckedThisStop: boolean;
  doorsOpenedThisStop: boolean;
  wrongDoorWarningSec: number;
  score: number;
  signalViolations: number;
  speedingSeconds: number;
  harshBrakeEvents: number;
  passengersMoved: number;
  stopHistory: StopScoreEntry[];
  statusBanner: string;
  bannerTone: 'info' | 'good' | 'warn' | 'alert';
}

export interface ShiftReport {
  shift: ShiftDef;
  totalScore: number;
  grade: 'S' | 'A' | 'B' | 'C' | 'D';
  totalElapsedSec: number;
  finalScheduleDeltaSec: number;
  signalViolations: number;
  speedingSeconds: number;
  harshBrakeEvents: number;
  passengersMoved: number;
  avgStopErrorM: number;
  stops: StopScoreEntry[];
}
