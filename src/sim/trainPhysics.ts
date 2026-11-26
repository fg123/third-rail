import type {
  AssistSettings,
  DoorSide,
  MasterNotch,
  TrainState,
  TripReason,
} from './types.ts';

export const R160_SPEC = {
  carLengthM: 18.35,
  carWidthM: 2.98,
  carHeightM: 3.665,
  consistLength10M: 183.52,
  maxAccelMps2: 1.118, // 2.5 mph/s
  fullServiceDecelMps2: 1.341, // 3.0 mph/s
  emergencyDecelMps2: 1.431, // 3.2 mph/s
  maxServiceSpeedMps: 24.587, // 55 mph
  massKg: 386_000, // 10-car R160 tare + avg pax (~38.6t/car)
} as const;

export const MPS_TO_MPH = 2.23693629;
export const MPH_TO_MPS = 1 / MPS_TO_MPH;

export function mpsToMph(mps: number): number {
  return mps * MPS_TO_MPH;
}

export function mphToMps(mph: number): number {
  return mph * MPH_TO_MPS;
}

export function formatNotch(notch: MasterNotch): string {
  switch (notch) {
    case -5:
      return 'EMER';
    case -4:
      return 'B4';
    case -3:
      return 'B3';
    case -2:
      return 'B2';
    case -1:
      return 'B1';
    case 0:
      return 'COAST';
    case 1:
      return 'P1';
    case 2:
      return 'P2';
    case 3:
      return 'P3';
    case 4:
      return 'P4';
  }
}

export function createInitialTrainState(startS = 0): TrainState {
  return {
    s: startS,
    speedMps: 0,
    accelMps2: 0,
    jerkMps3: 0,
    notch: -2,
    deadmanHeld: true,
    deadmanTimerSec: 0,
    deadmanWarning: false,
    tripped: false,
    tripReason: 'NONE',
    resetHoldSec: 0,
    mainReservoirPsi: 136,
    brakePipePsi: 110,
    brakeCylinderPsi: 26,
    doorState: 'CLOSED',
    openSide: null,
    doorProgress: 0,
    headlightsOn: true,
    wiperOn: false,
    hornActive: false,
    speedLimitMps: mphToMps(35),
    grade: 0,
    portalExposure: 0,
  };
}

export function triggerEmergencyTrip(state: TrainState, reason: TripReason): void {
  state.tripped = true;
  if (state.tripReason === 'NONE') {
    state.tripReason = reason;
  }
  state.notch = -5;
  state.brakePipePsi = 0;
  state.resetHoldSec = 0;
}

export interface PhysicsStepInput {
  dt: number;
  grade: number;
  portalExposure: number;
  speedLimitMph: number;
  deadmanInputHeld: boolean;
  resetInputHeld: boolean;
  assists: AssistSettings;
}

const POWER_FRACTION: Record<1 | 2 | 3 | 4, number> = {
  1: 0.28,
  2: 0.54,
  3: 0.78,
  4: 1.0,
};

const BRAKE_FRACTION: Record<-1 | -2 | -3 | -4 | -5, number> = {
  [-1]: 0.25,
  [-2]: 0.5,
  [-3]: 0.75,
  [-4]: 1.0,
  [-5]: 1.067, // 3.2 / 3.0 = 1.067
};

export function stepTrainPhysics(state: TrainState, input: PhysicsStepInput): void {
  const { dt, grade, portalExposure, speedLimitMph, deadmanInputHeld, resetInputHeld, assists } =
    input;
  if (dt <= 0) return;

  state.grade = grade;
  state.portalExposure = portalExposure;
  state.speedLimitMps = mphToMps(speedLimitMph);
  state.deadmanHeld = deadmanInputHeld || assists.deadmanBypass;

  // Handle operator emergency notch immediately
  if (state.notch === -5 && !state.tripped && state.speedMps > 0.1) {
    triggerEmergencyTrip(state, 'OPERATOR_EMERGENCY');
  }

  // Deadman switch enforcement (only when moving with handle > B3 and not bypassed)
  if (!assists.deadmanBypass && !state.tripped && state.speedMps > 0.45 && state.notch > -3) {
    if (!deadmanInputHeld) {
      state.deadmanTimerSec += dt;
      state.deadmanWarning = state.deadmanTimerSec >= 0.8;
      if (state.deadmanTimerSec >= 2.5) {
        triggerEmergencyTrip(state, 'DEADMAN');
      }
    } else {
      state.deadmanTimerSec = Math.max(0, state.deadmanTimerSec - dt * 3);
      state.deadmanWarning = false;
    }
  } else {
    state.deadmanTimerSec = 0;
    state.deadmanWarning = false;
  }

  // Emergency trip recovery sequence: stopped, controller at B4 or EMER, hold Reset 3.5s
  if (state.tripped) {
    const canRecover = state.speedMps < 0.05 && state.notch <= -4;
    if (canRecover && resetInputHeld) {
      state.resetHoldSec = Math.min(3.5, state.resetHoldSec + dt);
      state.brakePipePsi = Math.min(110, (state.resetHoldSec / 3.5) * 110);
      if (state.resetHoldSec >= 3.5) {
        state.tripped = false;
        state.tripReason = 'NONE';
        state.brakePipePsi = 110;
        state.notch = -4;
        state.resetHoldSec = 0;
      }
    } else {
      state.resetHoldSec = Math.max(0, state.resetHoldSec - dt * 1.5);
      if (state.resetHoldSec === 0) {
        state.brakePipePsi = Math.max(0, state.brakePipePsi - dt * 40);
      }
    }
  } else {
    // Normal Brake Pipe & Main Reservoir compressor cycle
    state.brakePipePsi += (110 - state.brakePipePsi) * Math.min(1, dt * 3.5);
    if (state.mainReservoirPsi < 130) {
      state.mainReservoirPsi += dt * 3.5;
    } else {
      state.mainReservoirPsi = Math.max(130, state.mainReservoirPsi - dt * 0.08);
    }
  }

  // Compute longitudinal forces -> acceleration
  const doorInterlockClear = state.doorState === 'CLOSED';
  let tractionAccel = 0;
  let brakeAccel = 0;

  if (state.tripped) {
    brakeAccel = R160_SPEC.emergencyDecelMps2;
  } else if (state.notch > 0 && doorInterlockClear) {
    const notchFrac = POWER_FRACTION[state.notch as 1 | 2 | 3 | 4];
    // Constant-acceleration up to ~22 mph (9.8 m/s), then constant-power taper down to 55 mph
    const baseSpeed = 9.8;
    const speedTaper =
      state.speedMps <= baseSpeed
        ? 1.0
        : Math.max(
            0,
            (baseSpeed / state.speedMps) *
              (1 - Math.pow(state.speedMps / (R160_SPEC.maxServiceSpeedMps + 1.0), 4))
          );
    const governor =
      state.speedMps >= R160_SPEC.maxServiceSpeedMps
        ? 0
        : state.speedMps > R160_SPEC.maxServiceSpeedMps - 0.8
          ? Math.max(0, (R160_SPEC.maxServiceSpeedMps - state.speedMps) / 0.8)
          : 1.0;
    tractionAccel = R160_SPEC.maxAccelMps2 * notchFrac * speedTaper * governor;
  } else if (state.notch < 0) {
    const brakeFrac = BRAKE_FRACTION[state.notch as -1 | -2 | -3 | -4 | -5];
    brakeAccel = R160_SPEC.fullServiceDecelMps2 * brakeFrac;
  }

  // Smooth Brake Cylinder PSI gauge (blended dynamic + pneumatic feel)
  const targetBcPsi = state.tripped
    ? 68
    : state.notch < 0
      ? Math.abs(state.notch) * 14.5
      : 0;
  state.brakeCylinderPsi += (targetBcPsi - state.brakeCylinderPsi) * Math.min(1, dt * 6);

  // Gravity component along grade (-g * sin(theta) ≈ -g * grade)
  const gradeAccel = -9.81 * grade;

  // Davis rolling resistance + tunnel aerodynamic piston drag (1.8x in tunnel vs 1.0x open bridge)
  const tunnelFactor = 1.8 - 0.8 * portalExposure;
  const rollingResist = state.speedMps > 0.01 ? 0.018 : 0;
  const aeroDrag = 0.00042 * tunnelFactor * state.speedMps * state.speedMps;

  const prevAccel = state.accelMps2;
  let netAccel = 0;

  if (state.speedMps <= 0.001 && tractionAccel + gradeAccel <= brakeAccel + 0.02) {
    // Held stationary at stop (either by brakes or insufficient grade force against holding brake)
    if (state.notch < 0 || state.tripped || !doorInterlockClear) {
      state.speedMps = 0;
      netAccel = 0;
    } else {
      netAccel = tractionAccel + gradeAccel;
      if (netAccel < 0) {
        // Prevent rolling backwards unintentionally in coast/light notch if stopped at station
        netAccel = 0;
        state.speedMps = 0;
      }
    }
  } else {
    netAccel = tractionAccel + gradeAccel - brakeAccel - rollingResist - aeroDrag;
  }

  const nextSpeed = Math.max(0, state.speedMps + netAccel * dt);
  const actualAccel = (nextSpeed - state.speedMps) / dt;
  state.jerkMps3 = (actualAccel - prevAccel) / dt;
  state.accelMps2 = actualAccel;
  state.speedMps = nextSpeed;
  state.s += state.speedMps * dt;
}

export function stepDoors(state: TrainState, dt: number): void {
  const doorSpeed = 1 / 1.8; // 1.8s smooth slide
  if (state.doorState === 'OPENING') {
    state.doorProgress = Math.min(1, state.doorProgress + dt * doorSpeed);
    if (state.doorProgress >= 1) {
      state.doorState = 'OPEN';
    }
  } else if (state.doorState === 'CLOSING') {
    state.doorProgress = Math.max(0, state.doorProgress - dt * (1 / 2.2));
    if (state.doorProgress <= 0) {
      state.doorState = 'CLOSED';
      state.openSide = null;
    }
  }
}

export function canOpenDoors(state: TrainState): boolean {
  return state.speedMps < 0.25 && state.notch <= -1;
}

export function commandOpenDoors(state: TrainState, side: DoorSide): boolean {
  if (!canOpenDoors(state)) return false;
  if (state.doorState === 'OPEN' && state.openSide === side) return true;
  if (state.doorState !== 'CLOSED' && state.openSide !== side) return false;
  state.openSide = side;
  state.doorState = 'OPENING';
  state.mainReservoirPsi = Math.max(122, state.mainReservoirPsi - 1.2);
  return true;
}

export function commandCloseDoors(state: TrainState): boolean {
  if (state.doorState === 'CLOSED') return false;
  state.doorState = 'CLOSING';
  state.mainReservoirPsi = Math.max(122, state.mainReservoirPsi - 0.8);
  return true;
}
