/**
 * Pure hand kinematics & clinical biomechanics module (NO DOM, NO Three.js).
 * Real 3D computations from MediaPipe worldLandmarks (meters):
 *   - MCP, PIP, DIP flexion angles per finger via dot products
 *   - Wehbe & Hunter (1985) 5-position tendon gliding classifier
 *   - Kapandji (1986) 0-10 clinical thumb opposition anatomical targets & scorer
 *   - ASSH Total Active Motion (TAM) formula with extension deficit & bilateral rating
 *   - Visuomotor sinusoidal tracking metrics (RMSE, Time-in-Zone, Smoothness/Jerk)
 *   - Interdigital abduction/fan angles (dorsal & palmar interossei)
 *   - Forearm pronation/supination (0..180 deg) from palm normal cross product
 */

export type HandSide = 'left' | 'right';
export type FingerId = 'index' | 'middle' | 'ring' | 'pinky';
export type StabilityZone = 'green' | 'yellow' | 'red';

/** Official 5 clinical positions of Wehbe & Hunter (1985). */
export type WehbeHunterPoseId =
  | 'straight'
  | 'hook'
  | 'full_fist'
  | 'tabletop'
  | 'straight_fist';

export type AsshRating = 'Excelente' | 'Bom' | 'Razoável' | 'Baixo';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface NormalizedLandmark2D {
  x: number;
  y: number;
  z?: number;
}

export const LANDMARK_INDEX = {
  WRIST: 0,
  THUMB_CMC: 1,
  THUMB_MCP: 2,
  THUMB_IP: 3,
  THUMB_TIP: 4,
  INDEX_MCP: 5,
  INDEX_PIP: 6,
  INDEX_DIP: 7,
  INDEX_TIP: 8,
  MIDDLE_MCP: 9,
  MIDDLE_PIP: 10,
  MIDDLE_DIP: 11,
  MIDDLE_TIP: 12,
  RING_MCP: 13,
  RING_PIP: 14,
  RING_DIP: 15,
  RING_TIP: 16,
  PINKY_MCP: 17,
  PINKY_PIP: 18,
  PINKY_DIP: 19,
  PINKY_TIP: 20,
} as const;

export const FINGER_IDS: readonly FingerId[] = ['index', 'middle', 'ring', 'pinky'];

export const FINGER_CHAINS: Record<
  FingerId,
  { mcp: number; pip: number; dip: number; tip: number }
> = {
  index: { mcp: 5, pip: 6, dip: 7, tip: 8 },
  middle: { mcp: 9, pip: 10, dip: 11, tip: 12 },
  ring: { mcp: 13, pip: 14, dip: 15, tip: 16 },
  pinky: { mcp: 17, pip: 18, dip: 19, tip: 20 },
};

export const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

/** True anatomical 3D flexion angles for a finger (0 deg = straight, positive = flexion). */
export interface FingerAngles {
  /** MCP flexion: angle(wrist -> MCP, MCP -> PIP). */
  mcpDeg: number;
  /** PIP flexion: angle(MCP -> PIP, PIP -> DIP). */
  pipDeg: number;
  /** DIP flexion: angle(PIP -> DIP, DIP -> TIP). */
  dipDeg: number;
  /** Composite distal curvature: angle(MCP -> PIP, PIP -> TIP). */
  pipToTipDeg: number;
}

export interface FingerExtensionMap {
  thumb: number;
  index: number;
  middle: number;
  ring: number;
  pinky: number;
}

export interface OppositionDistances {
  index: number;
  middle: number;
  ring: number;
  pinky: number;
}

/** Kapandji (1986) anatomical target point in 3D hand coordinates. */
export interface KapandjiTargetPoint {
  level: number; // 1..10
  label: string;
  shortLabel: string;
  position: Vec3;
}

/** Interdigital abduction angles projected onto the palm plane. */
export interface InterdigitalFanAngles {
  indexMiddleDeg: number;
  middleRingDeg: number;
  ringPinkyDeg: number;
  totalFanDeg: number;
}

/** ASSH Total Active Motion result for a single finger. */
export interface FingerTamResult {
  finger: FingerId;
  maxFlexMcpDeg: number;
  maxFlexPipDeg: number;
  maxFlexDipDeg: number;
  extDeficitMcpDeg: number;
  extDeficitPipDeg: number;
  extDeficitDipDeg: number;
  totalFlexionDeg: number;
  totalExtDeficitDeg: number;
  /** TAM = (MCP+PIP+DIP max flex) - (MCP+PIP+DIP ext deficit). */
  tamDeg: number;
  /** Percentage vs reference (contralateral hand or normative 260 deg). */
  pctOfReference: number;
  rating: AsshRating;
}

export const NORMATIVE_FINGER_TAM_DEG = 260;

export interface StabilityMetrics {
  tremorStdDev: number;
  pinchStdDev: number;
  stabilityScore: number;
  zone: StabilityZone;
  sampleCount: number;
}

export type QualityIssueCode =
  | 'no_hand'
  | 'low_confidence'
  | 'too_far'
  | 'too_close'
  | 'profile_view'
  | 'wrong_hand';

export interface QualityIssue {
  code: QualityIssueCode;
  message: string;
}

export interface QualityStatus {
  status: 'ok' | 'warning';
  shouldPauseMetrics: boolean;
  issues: QualityIssue[];
  message: string | null;
}

export interface HandKinematicsFrame {
  timestampMs: number;
  handSide: HandSide;
  detectedHandedness: HandSide | null;
  confidence: number;
  usingWorld3D: boolean;
  handScale: number;
  worldHandScale: number;
  openness: number;
  extensions: FingerExtensionMap;
  fingerAngles: Record<FingerId, FingerAngles>;
  avgMcpDeg: number;
  avgPipDeg: number;
  avgDipDeg: number;
  opposition: OppositionDistances;
  pinchRatio: number;
  /** Smooth 0..1 pinch closure (0 = wide open, 1 = touching). */
  pinchClosure: number;
  closestOppositionFinger: FingerId;
  /** Kapandji (1986) 1..10 anatomical target points & normalized thumb-tip distances. */
  kapandjiTargets: KapandjiTargetPoint[];
  kapandjiDistances: Record<number, number>;
  closestKapandjiLevel: number;
  /** Interdigital abduction angles (Intrinsics). */
  fanAngles: InterdigitalFanAngles;
  /** Unit normal vector of the palm (-z faces camera). */
  palmNormal: Vec3;
  /** -palmNormal.z in [-1..+1]: +1 palm facing camera, 0 edge, -1 dorsum facing camera. */
  palmFacingScore: number;
  /** Continuous roll in [-90..+90] deg: +90 palm, 0 neutral, -90 dorsum. */
  wristRollDeg: number;
  /** Goniometric forearm arc in [0..180] deg: 0 = full pronation (dorsum), 90 = neutral, 180 = full supination (palm). */
  wristArcDeg: number;
  /** Best matching official Wehbe & Hunter (1985) position. */
  detectedWehbePose: WehbeHunterPoseId | null;
  indexTipNormalized: { x: number; y: number };
  stability: StabilityMetrics;
  quality: QualityStatus;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
  };
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function scale3(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function len3(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

export function normalize3(v: Vec3): Vec3 {
  const m = len3(v);
  if (m < 1e-8) return { x: 0, y: 0, z: -1 };
  return { x: v.x / m, y: v.y / m, z: v.z / m };
}

export function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function projectOntoPlane(v: Vec3, unitNormal: Vec3): Vec3 {
  const d = dot3(v, unitNormal);
  return sub3(v, scale3(unitNormal, d));
}

export function isoDist(
  a: NormalizedLandmark2D,
  b: NormalizedLandmark2D,
  aspect: number,
): number {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 4 / 3;
  return Math.hypot((a.x - b.x) * safeAspect, a.y - b.y);
}

export function angleBetweenVectorsDeg(u: Vec3, v: Vec3): number {
  const magU = len3(u);
  const magV = len3(v);
  if (magU < 1e-8 || magV < 1e-8) return 0;
  const cosTheta = clamp(dot3(u, v) / (magU * magV), -1, 1);
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

export function landmarks2DToIso3D(
  landmarks: readonly NormalizedLandmark2D[],
  aspect: number,
): Vec3[] {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 4 / 3;
  return landmarks.map((lm) => ({
    x: lm.x * safeAspect,
    y: lm.y,
    z: (lm.z ?? 0) * safeAspect,
  }));
}

/**
 * True anatomical 3D flexion angles (MCP, PIP, DIP) via dot product on worldLandmarks.
 */
export function computeFingerAngles(
  points: readonly Vec3[],
  finger: FingerId,
): FingerAngles {
  const wrist = points[LANDMARK_INDEX.WRIST]!;
  const chain = FINGER_CHAINS[finger];
  const mcp = points[chain.mcp]!;
  const pip = points[chain.pip]!;
  const dip = points[chain.dip]!;
  const tip = points[chain.tip]!;

  const vWristToMcp = sub3(mcp, wrist);
  const vMcpToPip = sub3(pip, mcp);
  const vPipToDip = sub3(dip, pip);
  const vDipToTip = sub3(tip, dip);
  const vPipToTip = sub3(tip, pip);

  return {
    mcpDeg: angleBetweenVectorsDeg(vWristToMcp, vMcpToPip),
    pipDeg: angleBetweenVectorsDeg(vMcpToPip, vPipToDip),
    dipDeg: angleBetweenVectorsDeg(vPipToDip, vDipToTip),
    pipToTipDeg: angleBetweenVectorsDeg(vMcpToPip, vPipToTip),
  };
}

/**
 * Classifies the 5 official Wehbe & Hunter (1985) tendon gliding positions.
 * Pass `toleranceDeg = 0` for strict clinical checks or positive value for forgiving live tracking.
 */
export function classifyWehbeHunterPose(
  mcpDeg: number,
  pipDeg: number,
  dipDeg: number,
  toleranceDeg = 0,
): WehbeHunterPoseId | null {
  const tol = Math.max(0, toleranceDeg);

  // 1. Straight Hand: MCP, PIP, DIP < 15 deg
  if (mcpDeg < 15 + tol && pipDeg < 15 + tol && dipDeg < 15 + tol) {
    return 'straight';
  }
  // 4. Tabletop / Intrinsic-Plus: MCP ~75-90 (60..115), PIP & DIP < 20 deg
  if (
    mcpDeg >= Math.max(52, 68 - tol) &&
    mcpDeg <= 115 + tol &&
    pipDeg < 20 + tol &&
    dipDeg < 20 + tol
  ) {
    return 'tabletop';
  }
  // 2. Hook Fist (FDP glide): MCP < 25 deg, PIP & DIP > 55 deg
  if (
    mcpDeg < 25 + tol &&
    pipDeg > Math.max(40, 55 - tol) &&
    dipDeg > Math.max(40, 55 - tol)
  ) {
    return 'hook';
  }
  // 5. Straight Fist (FDS excursion): MCP & PIP > 65 deg, DIP < 30 deg
  if (
    mcpDeg > Math.max(48, 65 - tol) &&
    pipDeg > Math.max(48, 65 - tol) &&
    dipDeg < 30 + tol
  ) {
    return 'straight_fist';
  }
  // 3. Full Fist: MCP, PIP, DIP > 65 deg
  if (
    mcpDeg > Math.max(48, 65 - tol) &&
    pipDeg > Math.max(48, 65 - tol) &&
    dipDeg > Math.max(45, 65 - tol)
  ) {
    return 'full_fist';
  }

  return null;
}

export function matchWehbeHunterPose(
  target: WehbeHunterPoseId,
  mcpDeg: number,
  pipDeg: number,
  dipDeg: number,
  toleranceDeg = 8,
): boolean {
  const tol = Math.max(0, toleranceDeg);
  switch (target) {
    case 'straight':
      return mcpDeg <= 15 + tol && pipDeg <= 15 + tol && dipDeg <= 15 + tol;
    case 'hook':
      return mcpDeg <= 25 + tol && pipDeg >= 55 - tol && dipDeg >= 55 - tol;
    case 'full_fist':
      return mcpDeg >= 65 - tol && pipDeg >= 65 - tol && dipDeg >= 65 - tol;
    case 'tabletop':
      return (
        mcpDeg >= 65 - tol &&
        mcpDeg <= 115 + tol &&
        pipDeg <= 20 + tol &&
        dipDeg <= 20 + tol
      );
    case 'straight_fist':
      return mcpDeg >= 65 - tol && pipDeg >= 65 - tol && dipDeg <= 30 + tol;
  }
}

/**
 * Computes unit palm normal from cross((indexMcp - wrist), (pinkyMcp - wrist)).
 * Oriented consistently so palmNormal.z < 0 points toward the camera when the
 * palm faces the camera for both left and right hands (unmirrored input coords).
 */
export function computePalmNormal(
  points: readonly Vec3[],
  handSide: HandSide,
  mirroredInput = false,
): Vec3 {
  const wrist = points[LANDMARK_INDEX.WRIST]!;
  const indexMcp = points[LANDMARK_INDEX.INDEX_MCP]!;
  const pinkyMcp = points[LANDMARK_INDEX.PINKY_MCP]!;

  const vIndex = sub3(indexMcp, wrist);
  const vPinky = sub3(pinkyMcp, wrist);
  const raw = cross3(vIndex, vPinky);

  let sign = handSide === 'right' ? -1 : 1;
  if (mirroredInput) sign *= -1;

  return normalize3(scale3(raw, sign));
}

/**
 * Continuous wrist roll in [-90..+90] deg (+90 palm, 0 neutral, -90 dorsum).
 */
export function computeWristRollDeg(palmNormal: Vec3): number {
  const facing = clamp(-palmNormal.z, -1, 1);
  return (Math.asin(facing) * 180) / Math.PI;
}

/**
 * Goniometric forearm pronation/supination arc in [0..180] deg.
 *   0 deg = full pronation (dorsum facing camera)
 *  90 deg = neutral (thumb edge / handshake)
 * 180 deg = full supination (palm facing camera)
 */
export function computeWristArcDeg(palmNormal: Vec3): number {
  return clamp(computeWristRollDeg(palmNormal) + 90, 0, 180);
}

/**
 * Normalized opposition distances from thumb tip (4) to fingertips (8, 12, 16, 20).
 */
export function computeOppositionDistances(
  points: readonly Vec3[],
  scale: number,
): OppositionDistances {
  const safeScale = Math.max(scale, 1e-4);
  const thumbTip = points[LANDMARK_INDEX.THUMB_TIP]!;
  return {
    index: dist3(thumbTip, points[LANDMARK_INDEX.INDEX_TIP]!) / safeScale,
    middle: dist3(thumbTip, points[LANDMARK_INDEX.MIDDLE_TIP]!) / safeScale,
    ring: dist3(thumbTip, points[LANDMARK_INDEX.RING_TIP]!) / safeScale,
    pinky: dist3(thumbTip, points[LANDMARK_INDEX.PINKY_TIP]!) / safeScale,
  };
}

/**
 * Generates the 10 standardized anatomical Kapandji (1986) thumb opposition points in 3D:
 *   1: radial side of proximal phalanx of index (5->6)
 *   2: radial side of middle phalanx of index (6->7)
 *   3: index tip (8)
 *   4: middle tip (12)
 *   5: ring tip (16)
 *   6: pinky tip (20)
 *   7: pinky DIP crease (19)
 *   8: pinky PIP crease (18)
 *   9: pinky MCP crease (17)
 *  10: distal palmar crease (interpolated below 17 toward wrist 0)
 */
export function computeKapandjiTargets(
  points: readonly Vec3[],
  palmNormal: Vec3,
): KapandjiTargetPoint[] {
  const indexMcp = points[LANDMARK_INDEX.INDEX_MCP]!;
  const indexPip = points[LANDMARK_INDEX.INDEX_PIP]!;
  const indexDip = points[LANDMARK_INDEX.INDEX_DIP]!;
  const middleMcp = points[LANDMARK_INDEX.MIDDLE_MCP]!;
  const wrist = points[LANDMARK_INDEX.WRIST]!;
  const pinkyMcp = points[LANDMARK_INDEX.PINKY_MCP]!;

  // Radial direction points from middle MCP toward index MCP (thumb side).
  const radialDir = normalize3(sub3(indexMcp, middleMcp));
  const palmScale = Math.max(dist3(wrist, middleMcp), 0.05);
  const radialOffset = scale3(radialDir, palmScale * 0.09);
  const volarOffset = scale3(palmNormal, palmScale * 0.06);

  return [
    {
      level: 1,
      label: 'Nível 1 — Falange proximal do indicador',
      shortLabel: 'Ind. Prox.',
      position: add3(lerp3(indexMcp, indexPip, 0.5), radialOffset),
    },
    {
      level: 2,
      label: 'Nível 2 — Falange média do indicador',
      shortLabel: 'Ind. Méd.',
      position: add3(lerp3(indexPip, indexDip, 0.5), radialOffset),
    },
    {
      level: 3,
      label: 'Nível 3 — Ponta do indicador',
      shortLabel: 'Indicador',
      position: { ...points[LANDMARK_INDEX.INDEX_TIP]! },
    },
    {
      level: 4,
      label: 'Nível 4 — Ponta do médio',
      shortLabel: 'Médio',
      position: { ...points[LANDMARK_INDEX.MIDDLE_TIP]! },
    },
    {
      level: 5,
      label: 'Nível 5 — Ponta do anelar',
      shortLabel: 'Anelar',
      position: { ...points[LANDMARK_INDEX.RING_TIP]! },
    },
    {
      level: 6,
      label: 'Nível 6 — Ponta do mindinho',
      shortLabel: 'Mindinho',
      position: { ...points[LANDMARK_INDEX.PINKY_TIP]! },
    },
    {
      level: 7,
      label: 'Nível 7 — Prega DIP do mindinho',
      shortLabel: 'Mind. DIP',
      position: { ...points[LANDMARK_INDEX.PINKY_DIP]! },
    },
    {
      level: 8,
      label: 'Nível 8 — Prega PIP do mindinho',
      shortLabel: 'Mind. PIP',
      position: { ...points[LANDMARK_INDEX.PINKY_PIP]! },
    },
    {
      level: 9,
      label: 'Nível 9 — Prega MCP do mindinho',
      shortLabel: 'Mind. MCP',
      position: { ...pinkyMcp },
    },
    {
      level: 10,
      label: 'Nível 10 — Prega palmar distal',
      shortLabel: 'Palma Dist.',
      position: add3(lerp3(pinkyMcp, wrist, 0.42), volarOffset),
    },
  ];
}

export function computeKapandjiDistances(
  points: readonly Vec3[],
  targets: readonly KapandjiTargetPoint[],
  scale: number,
): Record<number, number> {
  const safeScale = Math.max(scale, 1e-4);
  const thumbTip = points[LANDMARK_INDEX.THUMB_TIP]!;
  const out: Record<number, number> = {};
  for (const t of targets) {
    out[t.level] = dist3(thumbTip, t.position) / safeScale;
  }
  return out;
}

/**
 * Returns highest contiguous clinical Kapandji score achieved (0..10).
 * Accepts either a list of reached levels or a Set.
 */
export function computeKapandjiScore(reachedLevels: Iterable<number>): number {
  const reached = new Set<number>();
  for (const lvl of reachedLevels) {
    if (lvl >= 1 && lvl <= 10) reached.add(Math.round(lvl));
  }
  let highest = 0;
  for (let lvl = 1; lvl <= 10; lvl++) {
    if (reached.has(lvl)) highest = lvl;
  }
  return highest;
}

/**
 * Computes 3D interdigital abduction/fan angles projected onto the palm plane.
 * Driven by dorsal (abduction) and palmar (adduction) interossei muscles.
 */
export function computeInterdigitalFanAngles(
  points: readonly Vec3[],
  palmNormal: Vec3,
): InterdigitalFanAngles {
  const fingerVec = (finger: FingerId): Vec3 => {
    const chain = FINGER_CHAINS[finger];
    const mcp = points[chain.mcp]!;
    const pip = points[chain.pip]!;
    return projectOntoPlane(sub3(pip, mcp), palmNormal);
  };

  const vIndex = fingerVec('index');
  const vMiddle = fingerVec('middle');
  const vRing = fingerVec('ring');
  const vPinky = fingerVec('pinky');

  const indexMiddleDeg = angleBetweenVectorsDeg(vIndex, vMiddle);
  const middleRingDeg = angleBetweenVectorsDeg(vMiddle, vRing);
  const ringPinkyDeg = angleBetweenVectorsDeg(vRing, vPinky);

  return {
    indexMiddleDeg: Number(indexMiddleDeg.toFixed(1)),
    middleRingDeg: Number(middleRingDeg.toFixed(1)),
    ringPinkyDeg: Number(ringPinkyDeg.toFixed(1)),
    totalFanDeg: Number((indexMiddleDeg + middleRingDeg + ringPinkyDeg).toFixed(1)),
  };
}

/**
 * ASSH Total Active Motion (TAM) formula for one finger:
 * TAM = (MCP_max + PIP_max + DIP_max) - (MCP_extDef + PIP_extDef + DIP_extDef)
 */
export function computeFingerTam(params: {
  finger: FingerId;
  maxFlexMcpDeg: number;
  maxFlexPipDeg: number;
  maxFlexDipDeg: number;
  /** Active extension lag / deficit above 0 deg (min angle reached at extension). */
  extDeficitMcpDeg: number;
  extDeficitPipDeg: number;
  extDeficitDipDeg: number;
  referenceTamDeg?: number;
}): FingerTamResult {
  const maxM = Math.max(0, params.maxFlexMcpDeg);
  const maxP = Math.max(0, params.maxFlexPipDeg);
  const maxD = Math.max(0, params.maxFlexDipDeg);
  const defM = Math.max(0, params.extDeficitMcpDeg);
  const defP = Math.max(0, params.extDeficitPipDeg);
  const defD = Math.max(0, params.extDeficitDipDeg);

  const totalFlexionDeg = Number((maxM + maxP + maxD).toFixed(1));
  const totalExtDeficitDeg = Number((defM + defP + defD).toFixed(1));
  const tamDeg = Number(Math.max(0, totalFlexionDeg - totalExtDeficitDeg).toFixed(1));

  const ref = Math.max(params.referenceTamDeg ?? NORMATIVE_FINGER_TAM_DEG, 1);
  const pctOfReference = Math.round((tamDeg / ref) * 100);

  let rating: AsshRating = 'Baixo';
  if (pctOfReference >= 95) {
    rating = 'Excelente';
  } else if (pctOfReference > 75) {
    rating = 'Bom';
  } else if (pctOfReference >= 50) {
    rating = 'Razoável';
  }

  return {
    finger: params.finger,
    maxFlexMcpDeg: Number(maxM.toFixed(1)),
    maxFlexPipDeg: Number(maxP.toFixed(1)),
    maxFlexDipDeg: Number(maxD.toFixed(1)),
    extDeficitMcpDeg: Number(defM.toFixed(1)),
    extDeficitPipDeg: Number(defP.toFixed(1)),
    extDeficitDipDeg: Number(defD.toFixed(1)),
    totalFlexionDeg,
    totalExtDeficitDeg,
    tamDeg,
    pctOfReference,
    rating,
  };
}

/**
 * Global openness in [0..1] averaging normalized extension of the 4 long fingers + thumb.
 */
export function computeOpenness(
  points: readonly Vec3[],
  scale: number,
): { openness: number; extensions: FingerExtensionMap } {
  const safeScale = Math.max(scale, 1e-4);
  const wrist = points[LANDMARK_INDEX.WRIST]!;
  const pinkyMcp = points[LANDMARK_INDEX.PINKY_MCP]!;
  const indexMcp = points[LANDMARK_INDEX.INDEX_MCP]!;

  const fingerExt = (tipIdx: number): number => {
    const ratio = dist3(wrist, points[tipIdx]!) / safeScale;
    return clamp((ratio - 0.85) / 0.98, 0, 1);
  };

  const thumbToPinky = dist3(points[LANDMARK_INDEX.THUMB_TIP]!, pinkyMcp) / safeScale;
  const thumbToIndexMcp = dist3(points[LANDMARK_INDEX.THUMB_TIP]!, indexMcp) / safeScale;
  const thumbExt = clamp(
    ((thumbToPinky - 0.55) / 0.78) * 0.65 + ((thumbToIndexMcp - 0.25) / 0.65) * 0.35,
    0,
    1,
  );

  const extensions: FingerExtensionMap = {
    thumb: thumbExt,
    index: fingerExt(LANDMARK_INDEX.INDEX_TIP),
    middle: fingerExt(LANDMARK_INDEX.MIDDLE_TIP),
    ring: fingerExt(LANDMARK_INDEX.RING_TIP),
    pinky: fingerExt(LANDMARK_INDEX.PINKY_TIP),
  };

  const openness = clamp(
    (extensions.thumb + extensions.index + extensions.middle + extensions.ring + extensions.pinky) / 5,
    0,
    1,
  );

  return { openness, extensions };
}

export function stdDev(values: readonly number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / n;
  let sqSum = 0;
  for (const v of values) {
    const d = v - mean;
    sqSum += d * d;
  }
  return Math.sqrt(sqSum / n);
}

/**
 * Computes Root Mean Square Error (RMSE) between user values and target wave values.
 */
export function computeRmse(errors: readonly number[]): number {
  if (errors.length === 0) return 0;
  let sumSq = 0;
  for (const e of errors) sumSq += e * e;
  return Math.sqrt(sumSq / errors.length);
}

/**
 * Computes smoothness score [0..100] from normalized jerk / velocity variance.
 */
export function computeSmoothnessScore(samples: readonly { tSec: number; y: number }[]): number {
  if (samples.length < 5) return 100;
  const velocities: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i]!.tSec - samples[i - 1]!.tSec;
    if (dt > 0.005) {
      velocities.push((samples[i]!.y - samples[i - 1]!.y) / dt);
    }
  }
  if (velocities.length < 4) return 100;
  const accels: number[] = [];
  for (let i = 1; i < velocities.length; i++) {
    const dt = samples[i + 1] ? samples[i + 1]!.tSec - samples[i]!.tSec : 0.05;
    accels.push((velocities[i]! - velocities[i - 1]!) / Math.max(dt, 0.01));
  }
  const accelStd = stdDev(accels);
  return clamp(Math.round(100 - accelStd * 6.5), 0, 100);
}

interface StabilitySample {
  timestampMs: number;
  x: number;
  y: number;
  pinchRatio: number;
}

export class StabilityTracker {
  private readonly windowMs: number;
  private samples: StabilitySample[] = [];

  constructor(windowMs = 1000) {
    this.windowMs = windowMs;
  }

  public reset(): void {
    this.samples = [];
  }

  public push(
    timestampMs: number,
    indexTipNorm: { x: number; y: number },
    pinchRatio: number,
  ): StabilityMetrics {
    this.samples.push({
      timestampMs,
      x: indexTipNorm.x,
      y: indexTipNorm.y,
      pinchRatio,
    });

    const cutoff = timestampMs - this.windowMs;
    while (this.samples.length > 0 && this.samples[0]!.timestampMs < cutoff) {
      this.samples.shift();
    }

    return this.compute();
  }

  public compute(): StabilityMetrics {
    const n = this.samples.length;
    if (n < 3) {
      return {
        tremorStdDev: 0,
        pinchStdDev: 0,
        stabilityScore: 100,
        zone: 'green',
        sampleCount: n,
      };
    }

    const xs = this.samples.map((s) => s.x);
    const ys = this.samples.map((s) => s.y);
    const pinches = this.samples.map((s) => s.pinchRatio);

    const tremorStdDev = Math.hypot(stdDev(xs), stdDev(ys));
    const pinchStdDev = stdDev(pinches);
    const combinedJitter = tremorStdDev * 0.65 + pinchStdDev * 0.9;
    const stabilityScore = clamp(Math.round(100 - combinedJitter * 420), 0, 100);

    let zone: StabilityZone = 'green';
    if (combinedJitter > 0.085) {
      zone = 'red';
    } else if (combinedJitter > 0.036) {
      zone = 'yellow';
    }

    return {
      tremorStdDev,
      pinchStdDev,
      stabilityScore,
      zone,
      sampleCount: n,
    };
  }
}

export interface QualityCheckParams {
  hasHand: boolean;
  handScale: number;
  confidence: number;
  selectedHand: HandSide;
  detectedHandedness: HandSide | null;
  palmFacingScore: number;
  allowProfileView?: boolean;
  wrongHandStreak?: number;
  minScale?: number;
  maxScale?: number;
  minConfidence?: number;
}

export function evaluateTrackingQuality(params: QualityCheckParams): QualityStatus {
  if (!params.hasHand) {
    return {
      status: 'warning',
      shouldPauseMetrics: true,
      issues: [{ code: 'no_hand', message: 'Coloca a mão visível à frente da câmara.' }],
      message: 'Coloca a mão visível à frente da câmara.',
    };
  }

  const issues: QualityIssue[] = [];
  const minScale = params.minScale ?? 0.12;
  const maxScale = params.maxScale ?? 0.65;
  const minConf = params.minConfidence ?? 0.5;

  if (params.confidence < minConf) {
    issues.push({
      code: 'low_confidence',
      message: 'Pouca nitidez — melhora a iluminação e mantém a mão estável.',
    });
  }
  if (params.handScale < minScale) {
    issues.push({
      code: 'too_far',
      message: 'Mão demasiado longe — aproxima ligeiramente.',
    });
  } else if (params.handScale > maxScale) {
    issues.push({
      code: 'too_close',
      message: 'Mão demasiado perto — afasta ligeiramente.',
    });
  }
  if (!params.allowProfileView && Math.abs(params.palmFacingScore) < 0.24) {
    issues.push({
      code: 'profile_view',
      message: 'Mão muito de perfil — orienta a palma para a câmara.',
    });
  }

  const wrongHandStreak = params.wrongHandStreak ?? 99;
  if (
    params.detectedHandedness !== null &&
    params.detectedHandedness !== params.selectedHand &&
    wrongHandStreak >= 5
  ) {
    const labelSelected = params.selectedHand === 'left' ? 'Esquerda' : 'Direita';
    const labelDetected = params.detectedHandedness === 'left' ? 'Esquerda' : 'Direita';
    issues.push({
      code: 'wrong_hand',
      message: `Detetada mão ${labelDetected}. Mostra a mão ${labelSelected} ou alterna a seleção.`,
    });
  }

  if (issues.length === 0) {
    return {
      status: 'ok',
      shouldPauseMetrics: false,
      issues: [],
      message: null,
    };
  }

  return {
    status: 'warning',
    shouldPauseMetrics: true,
    issues,
    message: issues[0]!.message,
  };
}

export interface ComputeKinematicsInput {
  landmarks2D: readonly NormalizedLandmark2D[];
  worldLandmarks3D?: readonly Vec3[] | null;
  aspect: number;
  timestampMs: number;
  selectedHand: HandSide;
  detectedHandedness: HandSide | null;
  confidence: number;
  tracker: StabilityTracker;
  allowProfileView?: boolean;
  wrongHandStreak?: number;
  mirroredInput?: boolean;
}

export function computeHandKinematics(input: ComputeKinematicsInput): HandKinematicsFrame {
  const {
    landmarks2D,
    worldLandmarks3D,
    aspect,
    timestampMs,
    selectedHand,
    detectedHandedness,
    confidence,
    tracker,
    allowProfileView = false,
    wrongHandStreak = 0,
    mirroredInput = false,
  } = input;

  const handScale = Math.max(
    isoDist(landmarks2D[LANDMARK_INDEX.WRIST]!, landmarks2D[LANDMARK_INDEX.MIDDLE_MCP]!, aspect),
    1e-4,
  );

  const usingWorld3D = Array.isArray(worldLandmarks3D) && worldLandmarks3D.length === 21;
  const points3D: readonly Vec3[] = usingWorld3D
    ? worldLandmarks3D
    : landmarks2DToIso3D(landmarks2D, aspect);

  const worldHandScale = Math.max(
    dist3(points3D[LANDMARK_INDEX.WRIST]!, points3D[LANDMARK_INDEX.MIDDLE_MCP]!),
    1e-4,
  );

  const { openness, extensions } = computeOpenness(points3D, worldHandScale);

  const fingerAngles: Record<FingerId, FingerAngles> = {
    index: computeFingerAngles(points3D, 'index'),
    middle: computeFingerAngles(points3D, 'middle'),
    ring: computeFingerAngles(points3D, 'ring'),
    pinky: computeFingerAngles(points3D, 'pinky'),
  };

  const avgMcpDeg =
    (fingerAngles.index.mcpDeg +
      fingerAngles.middle.mcpDeg +
      fingerAngles.ring.mcpDeg +
      fingerAngles.pinky.mcpDeg) /
    4;
  const avgPipDeg =
    (fingerAngles.index.pipDeg +
      fingerAngles.middle.pipDeg +
      fingerAngles.ring.pipDeg +
      fingerAngles.pinky.pipDeg) /
    4;
  const avgDipDeg =
    (fingerAngles.index.dipDeg +
      fingerAngles.middle.dipDeg +
      fingerAngles.ring.dipDeg +
      fingerAngles.pinky.dipDeg) /
    4;

  const opposition = computeOppositionDistances(points3D, worldHandScale);
  const pinchRatio = opposition.index;
  const pinchClosure = clamp(1 - (pinchRatio - 0.12) / 1.15, 0, 1);

  const oppEntries: Array<[FingerId, number]> = [
    ['index', opposition.index],
    ['middle', opposition.middle],
    ['ring', opposition.ring],
    ['pinky', opposition.pinky],
  ];
  oppEntries.sort((a, b) => a[1] - b[1]);
  const closestOppositionFinger = oppEntries[0]![0];

  const palmNormal = computePalmNormal(points3D, selectedHand, mirroredInput);
  const palmFacingScore = clamp(-palmNormal.z, -1, 1);
  const wristRollDeg = computeWristRollDeg(palmNormal);
  const wristArcDeg = computeWristArcDeg(palmNormal);

  const kapandjiTargets = computeKapandjiTargets(points3D, palmNormal);
  const kapandjiDistances = computeKapandjiDistances(points3D, kapandjiTargets, worldHandScale);
  let closestKapandjiLevel = 1;
  let bestKapDist = Infinity;
  for (let lvl = 1; lvl <= 10; lvl++) {
    const d = kapandjiDistances[lvl] ?? Infinity;
    if (d < bestKapDist) {
      bestKapDist = d;
      closestKapandjiLevel = lvl;
    }
  }

  const fanAngles = computeInterdigitalFanAngles(points3D, palmNormal);
  const detectedWehbePose = classifyWehbeHunterPose(avgMcpDeg, avgPipDeg, avgDipDeg, 6);

  const wrist2D = landmarks2D[LANDMARK_INDEX.WRIST]!;
  const indexTip2D = landmarks2D[LANDMARK_INDEX.INDEX_TIP]!;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 4 / 3;
  const indexTipNormalized = {
    x: ((indexTip2D.x - wrist2D.x) * safeAspect) / handScale,
    y: (indexTip2D.y - wrist2D.y) / handScale,
  };

  const quality = evaluateTrackingQuality({
    hasHand: true,
    handScale,
    confidence,
    selectedHand,
    detectedHandedness,
    palmFacingScore,
    allowProfileView,
    wrongHandStreak,
  });

  const stability = quality.shouldPauseMetrics
    ? tracker.compute()
    : tracker.push(timestampMs, indexTipNormalized, pinchRatio);

  return {
    timestampMs,
    handSide: selectedHand,
    detectedHandedness,
    confidence,
    usingWorld3D,
    handScale,
    worldHandScale,
    openness,
    extensions,
    fingerAngles,
    avgMcpDeg,
    avgPipDeg,
    avgDipDeg,
    opposition,
    pinchRatio,
    pinchClosure,
    closestOppositionFinger,
    kapandjiTargets,
    kapandjiDistances,
    closestKapandjiLevel,
    fanAngles,
    palmNormal,
    palmFacingScore,
    wristRollDeg,
    wristArcDeg,
    detectedWehbePose,
    indexTipNormalized,
    stability,
    quality,
  };
}

// --- Evolved Synthetic Hand Generator for Demo Mode & Unit Tests ---

export interface DemoHandParams {
  handSide: HandSide;
  /** 0 (closed fist) .. 1 (wide open). */
  openness: number;
  /** Optional official Wehbe & Hunter (1985) pose preset. */
  wehbePose?: WehbeHunterPoseId | null;
  /** Optional Kapandji target level (1..10) bringing thumb tip onto anatomical target. */
  kapandjiLevel?: number | null;
  /** 0..1 closeness to the Kapandji target. */
  kapandjiAmount?: number;
  /** Optional finger brought into direct opposition. */
  oppositionTarget?: FingerId | null;
  oppositionAmount?: number;
  /** Pinch closure 0..1 between thumb and index. */
  pinchAmount?: number;
  /** Interdigital finger abduction/fan 0..1 (intrinsics exercise). */
  fanAmount?: number;
  /** Wrist pronation/supination arc angle 0..180 (0=dorsum, 90=neutral, 180=palm). */
  wristArcDeg?: number;
  /** Deprecated alias (-90..+90) supported for compatibility. */
  wristRollDeg?: number;
  /** Synthetic tremor jitter amplitude (0..0.06). */
  tremorAmplitude?: number;
  /** Monotonic timestamp in ms. */
  timeMs?: number;
  /** Viewport aspect ratio. */
  aspect?: number;
}

function rotateAroundY(v: Vec3, rad: number): Vec3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return {
    x: v.x * c + v.z * s,
    y: v.y,
    z: -v.x * s + v.z * c,
  };
}

/**
 * Generates an anatomical 4-point finger chain aligned strictly with the wrist->MCP
 * ray at 0 deg flexion so measured MCP/PIP/DIP match biomechanical specs accurately.
 */
function buildFingerChainAligned(
  wrist: Vec3,
  mcp: Vec3,
  abductAngleRad: number,
  lengths: readonly [number, number, number],
  mcpRad: number,
  pipRad: number,
  dipRad: number,
): [Vec3, Vec3, Vec3, Vec3] {
  const baseRay = normalize3(sub3(mcp, wrist));
  const baseAzimuth = Math.atan2(baseRay.x, -baseRay.y); // 0 = straight up (-Y)
  const dirAngle = baseAzimuth + abductAngleRad;

  const dirFromFlex = (flexRad: number): Vec3 => {
    const inPlaneLen = Math.cos(flexRad);
    const outZ = -Math.sin(flexRad);
    return {
      x: Math.sin(dirAngle) * inPlaneLen,
      y: -Math.cos(dirAngle) * inPlaneLen,
      z: outZ,
    };
  };

  const d1 = dirFromFlex(mcpRad);
  const pip = add3(mcp, scale3(d1, lengths[0]));
  const d2 = dirFromFlex(mcpRad + pipRad);
  const dip = add3(pip, scale3(d2, lengths[1]));
  const d3 = dirFromFlex(mcpRad + pipRad + dipRad);
  const tip = add3(dip, scale3(d3, lengths[2]));

  return [mcp, pip, dip, tip];
}

export function buildDemoLandmarks(params: DemoHandParams): {
  landmarks2D: Vec3[];
  worldLandmarks3D: Vec3[];
} {
  const aspect = params.aspect ?? 4 / 3;
  const handSign = params.handSide === 'left' ? 1 : -1;
  const open = clamp(params.openness, 0, 1);

  let mcpDeg = lerp(82, 4, open);
  let pipDeg = lerp(88, 5, open);
  let dipDeg = lerp(74, 4, open);

  if (params.wehbePose === 'straight') {
    mcpDeg = 4;
    pipDeg = 5;
    dipDeg = 4;
  } else if (params.wehbePose === 'hook') {
    mcpDeg = 6;
    pipDeg = 82;
    dipDeg = 76;
  } else if (params.wehbePose === 'full_fist') {
    mcpDeg = 82;
    pipDeg = 88;
    dipDeg = 78;
  } else if (params.wehbePose === 'tabletop') {
    mcpDeg = 84;
    pipDeg = 6;
    dipDeg = 5;
  } else if (params.wehbePose === 'straight_fist') {
    mcpDeg = 82;
    pipDeg = 85;
    dipDeg = 8;
  }

  const degToRad = Math.PI / 180;
  const mcpRad = mcpDeg * degToRad;
  const pipRad = pipDeg * degToRad;
  const dipRad = dipDeg * degToRad;

  const wrist: Vec3 = { x: 0, y: 0.056, z: 0 };
  const indexMcp: Vec3 = { x: handSign * 0.026, y: -0.028, z: 0 };
  const middleMcp: Vec3 = { x: handSign * 0.004, y: -0.036, z: 0 };
  const ringMcp: Vec3 = { x: -handSign * 0.017, y: -0.029, z: 0 };
  const pinkyMcp: Vec3 = { x: -handSign * 0.035, y: -0.017, z: 0 };

  // Interdigital fan abduction offset relative to anatomical baseline ray.
  // Aligns rays tightly when fanAmount=0, spreads generously in palm plane when fanAmount=1.
  const fanAmt = params.fanAmount !== undefined ? clamp(params.fanAmount, 0, 1) : lerp(0.05, 0.35, open);
  const spreadDeg = lerp(-12, 14, fanAmt);
  const indexAbduct = handSign * (spreadDeg * 0.9 - 2) * degToRad;
  const middleAbduct = handSign * 0 * degToRad;
  const ringAbduct = -handSign * (spreadDeg * 0.7 - 1) * degToRad;
  const pinkyAbduct = -handSign * (spreadDeg * 1.15 - 3) * degToRad;

  // Keep rays parallel/straight in Wehbe poses without extra fan distortion
  const poseNeutral = params.wehbePose !== null && params.wehbePose !== undefined;
  const fI = poseNeutral ? 0 : indexAbduct;
  const fM = poseNeutral ? 0 : middleAbduct;
  const fR = poseNeutral ? 0 : ringAbduct;
  const fP = poseNeutral ? 0 : pinkyAbduct;

  const indexChain = buildFingerChainAligned(wrist, indexMcp, fI, [0.04, 0.026, 0.022], mcpRad, pipRad, dipRad);
  const middleChain = buildFingerChainAligned(wrist, middleMcp, fM, [0.045, 0.029, 0.023], mcpRad, pipRad, dipRad);
  const ringChain = buildFingerChainAligned(wrist, ringMcp, fR, [0.041, 0.027, 0.022], mcpRad, pipRad, dipRad);
  const pinkyChain = buildFingerChainAligned(wrist, pinkyMcp, fP, [0.032, 0.021, 0.019], mcpRad, pipRad, dipRad);

  const thumbAbduct = params.wehbePose === 'full_fist' ? 0.12 : params.wehbePose ? 0.85 : open;
  const thumbCmc: Vec3 = { x: handSign * 0.025, y: 0.032, z: -0.006 };
  const thumbMcp: Vec3 = { x: handSign * lerp(0.038, 0.055, thumbAbduct), y: lerp(0.012, 0.007, thumbAbduct), z: -0.016 };
  const thumbIp: Vec3 = { x: handSign * lerp(0.036, 0.075, thumbAbduct), y: lerp(-0.006, -0.016, thumbAbduct), z: -0.022 };
  const thumbTip: Vec3 = { x: handSign * lerp(0.024, 0.092, thumbAbduct), y: lerp(-0.018, -0.038, thumbAbduct), z: -0.026 };

  const localWorld: Vec3[] = [
    wrist,
    thumbCmc, thumbMcp, thumbIp, thumbTip,
    ...indexChain,
    ...middleChain,
    ...ringChain,
    ...pinkyChain,
  ];

  // Apply pinch amount (pulls thumb tip and index tip together calmly)
  const pinchAmt = clamp(params.pinchAmount ?? 0, 0, 1);
  if (pinchAmt > 0.01) {
    const meet: Vec3 = {
      x: (localWorld[4]!.x + localWorld[8]!.x) * 0.5,
      y: (localWorld[4]!.y + localWorld[8]!.y) * 0.5 - 0.004,
      z: -0.032,
    };
    localWorld[4] = lerp3(localWorld[4]!, { x: meet.x + handSign * 0.004, y: meet.y, z: meet.z }, pinchAmt);
    localWorld[8] = lerp3(localWorld[8]!, { x: meet.x - handSign * 0.004, y: meet.y, z: meet.z }, pinchAmt);
    localWorld[7] = lerp3(localWorld[7]!, { x: (localWorld[6]!.x + localWorld[8]!.x) * 0.5, y: (localWorld[6]!.y + localWorld[8]!.y) * 0.5, z: meet.z + 0.009 }, pinchAmt * 0.65);
  }

  // Apply Kapandji 1..10 anatomical target contact
  if (params.kapandjiLevel && params.kapandjiLevel >= 1 && params.kapandjiLevel <= 10) {
    const kapAmt = clamp(params.kapandjiAmount ?? 1, 0, 1);
    const localNormal = computePalmNormal(localWorld, params.handSide, false);
    const targets = computeKapandjiTargets(localWorld, localNormal);
    const target = targets[Math.round(params.kapandjiLevel) - 1];
    if (target) {
      localWorld[4] = lerp3(localWorld[4]!, target.position, kapAmt);
      localWorld[3] = lerp3(localWorld[3]!, lerp3(localWorld[2]!, target.position, 0.55), kapAmt * 0.7);
      localWorld[2] = lerp3(localWorld[2]!, lerp3(localWorld[1]!, target.position, 0.35), kapAmt * 0.45);
    }
  } else if (params.oppositionTarget && (params.oppositionAmount ?? 0) > 0.01) {
    const oppAmt = clamp(params.oppositionAmount ?? 0, 0, 1);
    const targetIdx = FINGER_CHAINS[params.oppositionTarget].tip;
    const meet = lerp3(localWorld[4]!, localWorld[targetIdx]!, 0.55);
    meet.z = -0.032;
    localWorld[4] = lerp3(localWorld[4]!, meet, oppAmt);
    localWorld[targetIdx] = lerp3(localWorld[targetIdx]!, meet, oppAmt);
  }

  // Rotate around forearm axis (Y): wristArcDeg 180 = palm facing camera, 90 = neutral, 0 = dorsum
  const arcDeg =
    params.wristArcDeg !== undefined
      ? clamp(params.wristArcDeg, 0, 180)
      : clamp((params.wristRollDeg ?? 90) + 90, 0, 180);
  const rollFromPalmRad = ((180 - arcDeg) * Math.PI) / 180 * handSign;

  const worldLandmarks3D = localWorld.map((pt) => rotateAroundY(pt, rollFromPalmRad));

  // Optional synthetic tremor
  const tremor = clamp(params.tremorAmplitude ?? 0, 0, 0.08);
  const tSec = (params.timeMs ?? 0) / 1000;
  if (tremor > 0) {
    const jx = tremor * (Math.sin(tSec * 21.3) * 0.55 + Math.sin(tSec * 37.9 + 1.1) * 0.45) * 0.08;
    const jy = tremor * (Math.cos(tSec * 26.7 + 0.4) * 0.55 + Math.sin(tSec * 41.2) * 0.45) * 0.08;
    worldLandmarks3D[8] = { x: worldLandmarks3D[8]!.x + jx, y: worldLandmarks3D[8]!.y + jy, z: worldLandmarks3D[8]!.z };
    worldLandmarks3D[4] = { x: worldLandmarks3D[4]!.x - jx * 0.5, y: worldLandmarks3D[4]!.y + jy * 0.35, z: worldLandmarks3D[4]!.z };
  }

  const projScale = 2.65;
  const landmarks2D: Vec3[] = worldLandmarks3D.map((p) => ({
    x: 0.5 + (p.x * projScale) / aspect,
    y: 0.54 + p.y * projScale,
    z: p.z * projScale,
  }));

  return { landmarks2D, worldLandmarks3D };
}
