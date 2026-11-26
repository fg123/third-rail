export type FleetClass = 'smee' | 'ntt' | 'r211';

export interface FleetSpec {
  fleetClass: FleetClass;
  modelCode: string;
  label: string;
  isIrt: boolean;
  bulkheadTintHex: number;
  consoleTintHex: number;
  frontMaskHex: number;
  interiorEmissiveHex: number;
  headlightColorHex: number;
  hasR211FrontBand: boolean;
}

const IRT_ROUTES = new Set(['1', '2', '3', '4', '5', '6', '6X', '7', '7X']);
const R211_ROUTES = new Set(['A', 'C', 'G', 'SIR']);
const SMEE_IRT_ROUTES = new Set(['1', '3', '6', '6X']);
const SMEE_B_ROUTES = new Set(['B', 'D', 'N', 'Q', 'W']);

export function getFleetSpecForRoute(routeId: string, shiftId?: string): FleetSpec {
  const is42Shuttle = shiftId?.startsWith('S_42') ?? false;
  const isIrt = IRT_ROUTES.has(routeId) || is42Shuttle;

  if (R211_ROUTES.has(routeId)) {
    const modelCode = routeId === 'SIR' ? 'R211S' : 'R211A';
    return {
      fleetClass: 'r211',
      modelCode,
      label: `${modelCode} Next-Gen CBTC`,
      isIrt: false,
      bulkheadTintHex: 0x1e2636,
      consoleTintHex: 0x1a2232,
      frontMaskHex: 0x0b101b,
      interiorEmissiveHex: 0xa4b4c8,
      headlightColorHex: 0xe0f4ff,
      hasR211FrontBand: true,
    };
  }

  if (SMEE_IRT_ROUTES.has(routeId) || is42Shuttle) {
    return {
      fleetClass: 'smee',
      modelCode: 'R62A',
      label: 'R62A Classic IRT SMEE',
      isIrt: true,
      bulkheadTintHex: 0x3b4e47,
      consoleTintHex: 0x2b3632,
      frontMaskHex: 0x14171a,
      interiorEmissiveHex: 0xb59c78,
      headlightColorHex: 0xffe4b5,
      hasR211FrontBand: false,
    };
  }

  if (SMEE_B_ROUTES.has(routeId) || routeId === 'S') {
    const modelCode = routeId === 'N' || routeId === 'Q' || routeId === 'W' ? 'R46' : 'R68';
    return {
      fleetClass: 'smee',
      modelCode,
      label: `${modelCode} Classic SMEE`,
      isIrt: false,
      bulkheadTintHex: 0x3f504a,
      consoleTintHex: 0x2e3834,
      frontMaskHex: 0x141619,
      interiorEmissiveHex: 0xb89b74,
      headlightColorHex: 0xffe4b5,
      hasR211FrontBand: false,
    };
  }

  // Modern NTT Fleet (R142/R142A on 2/4/5, R188 on 7, R160/R179 on E/F/J/L/M/R/Z)
  const modelCode =
    routeId === '7' || routeId === '7X'
      ? 'R188'
      : isIrt
        ? 'R142'
        : routeId === 'J' || routeId === 'Z' || routeId === 'L'
          ? 'R179'
          : 'R160';
  return {
    fleetClass: 'ntt',
    modelCode,
    label: `${modelCode} New Tech Train`,
    isIrt,
    bulkheadTintHex: 0x454d5a,
    consoleTintHex: 0x4c5464,
    frontMaskHex: 0x111317,
    interiorEmissiveHex: 0x9a9484,
    headlightColorHex: 0xfff6e0,
    hasR211FrontBand: false,
  };
}
