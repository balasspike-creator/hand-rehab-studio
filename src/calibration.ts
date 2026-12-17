/**
 * Guided 10-second calibration flow + gentle-mode adaptation (70% ROM & skip full fist)
 * + optional bilateral ROM & TAM symmetry calculation.
 */

import { clamp, type FingerId, type HandKinematicsFrame, type HandSide } from './kinematics';

export const CALIBRATION_DURATION_SEC = 10.0;
export const RELAXED_END_SEC = 4.0;
export const TRANSITION_END_SEC = 5.5;

export type CalibrationPhase = 'idle' | 'relaxed' | 'transition' | 'max_open' | 'complete';

export interface CalibrationProfile {
  hand: HandSide;
  timestamp: string;
  relaxedOpenness: number;
  maxOpenness: number;
  rangeWidth: number;
  relaxedMcpDeg: number;
  relaxedPipDeg: number;
  relaxedDipDeg: number;
  maxOpenMcpDeg: number;
  maxOpenPipDeg: number;
  maxOpenDipDeg: number;
  relaxedPinchRatio: number;
  maxFanDeg: number;
  relaxedFanDeg: number;
  wristRollNeutralDeg: number;
  /** Optional measured average TAM (deg) from latest ASSH assessment on this hand. */
  baselineTamDeg?: number | null;
  baselineTamByFinger?: Record<FingerId, number> | null;
  /** Optional comfortable Kapandji target level (1..10) for progressive training. */
  comfortKapandjiLevel?: number;
  sampleCount: number;
}

export interface AdaptiveTargets {
  gentleMode: boolean;
  /** Omit Wehbe & Hunter full-fist maximum compression when Carpal Tunnel / gentle mode active. */
  skipFullFist: boolean;
  /** Scale factor applied to calibrated comfortable range (1.0 normal, 0.7 gentle). */
  rangeScale: number;
  /** Calibrated low/high bounds for sinusoidal visuomotor tracking [0..1]. */
  waveMinOpenness: number;
  waveMaxOpenness: number;
  waveToleranceBand: number;
  waveFrequencyHz: number;
  /** Kapandji anatomical target contact distance threshold (normalized by handScale). */
  kapandjiTouchThreshold: number;
  /** Comfortable maximum level for progressive Kapandji training. */
  comfortKapandjiLevel: number;
  /** Forgiving extra degree tolerance for Wehbe & Hunter poses. */
  wehbeToleranceDeg: number;
  /** Interdigital fan targets (degrees sum of 3 adjacent spaces). */
  fanOpenTargetDeg: number;
  fanClosedTargetDeg: number;
  /** Pronation / Supination arc targets in [0..180] deg. */
  pronationTargetArcDeg: number;
  supinationTargetArcDeg: number;
}

export interface CalibrationStepOutput {
  phase: CalibrationPhase;
  elapsedSec: number;
  durationSec: number;
  progress: number;
  phaseProgress: number;
  instruction: string;
  pausedByQuality: boolean;
  profile: CalibrationProfile | null;
}

export interface BilateralSymmetryReport {
  indexPct: number;
  leftRomPct: number;
  rightRomPct: number;
  leftMaxPct: number;
  rightMaxPct: number;
  differencePct: number;
  referenceHand: HandSide;
  targetHand: HandSide;
  leftTamDeg: number | null;
  rightTamDeg: number | null;
  tamSymmetryPct: number | null;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function trimmedMean(values: readonly number[], trimFraction = 0.15): number {
  if (values.length === 0) return 0;
  if (values.length < 5) return median(values);
  const sorted = [...values].sort((a, b) => a - b);
  const trim = Math.floor(sorted.length * trimFraction);
  const slice = sorted.slice(trim, sorted.length - trim);
  let sum = 0;
  for (const v of slice) sum += v;
  return sum / slice.length;
}

export function createDefaultCalibration(hand: HandSide): CalibrationProfile {
  return {
    hand,
    timestamp: new Date().toISOString(),
    relaxedOpenness: 0.24,
    maxOpenness: 0.88,
    rangeWidth: 0.64,
    relaxedMcpDeg: 35,
    relaxedPipDeg: 40,
    relaxedDipDeg: 30,
    maxOpenMcpDeg: 8,
    maxOpenPipDeg: 10,
    maxOpenDipDeg: 8,
    relaxedPinchRatio: 0.9,
    maxFanDeg: 52,
    relaxedFanDeg: 22,
    wristRollNeutralDeg: 0,
    baselineTamDeg: null,
    baselineTamByFinger: null,
    comfortKapandjiLevel: 10,
    sampleCount: 0,
  };
}

/**
 * Derives realistic, pain-safe exercise targets scaled to the user's ROM.
 * When `gentleMode` is active (e.g., pain >= 4/10 or Carpal Tunnel profile),
 * targets scale to 70% of calibrated amplitude and omit maximum closed-fist compression.
 */
export function computeAdaptiveTargets(
  profile: CalibrationProfile | null,
  gentleMode = false,
): AdaptiveTargets {
  const cal = profile ?? createDefaultCalibration('right');
  const safeRange = Math.max(cal.rangeWidth, 0.2);
  const rangeScale = gentleMode ? 0.7 : 1.0;
  const scaledRange = safeRange * rangeScale;

  const waveMinOpenness = clamp(cal.relaxedOpenness + safeRange * 0.08, 0.08, 0.62);
  const waveMaxOpenness = clamp(
    waveMinOpenness + scaledRange * 0.85,
    waveMinOpenness + 0.14,
    0.95,
  );
  const waveToleranceBand = clamp(scaledRange * 0.2 + (gentleMode ? 0.04 : 0), 0.11, 0.22);
  const waveFrequencyHz = gentleMode ? 0.15 : 0.2;

  const stiffnessFactor = clamp((0.65 - safeRange) / 0.45, 0, 1);
  const kapandjiTouchThreshold = clamp(0.36 + stiffnessFactor * 0.08 + (gentleMode ? 0.04 : 0), 0.34, 0.48);
  const comfortKapandjiLevel = clamp(cal.comfortKapandjiLevel ?? (gentleMode ? 6 : 10), 3, 10);
  const wehbeToleranceDeg = Math.round(10 + stiffnessFactor * 10 + (gentleMode ? 6 : 0));

  const baseFanMax = Math.max(cal.maxFanDeg ?? 50, 34);
  const baseFanMin = Math.min(cal.relaxedFanDeg ?? 20, baseFanMax - 10);
  const fanSpan = (baseFanMax - baseFanMin) * rangeScale;
  const fanOpenTargetDeg = Math.round(clamp(baseFanMin + fanSpan * 0.82, 28, 72));
  const fanClosedTargetDeg = Math.round(clamp(baseFanMin + fanSpan * 0.22, 8, fanOpenTargetDeg - 8));

  return {
    gentleMode,
    skipFullFist: gentleMode,
    rangeScale,
    waveMinOpenness,
    waveMaxOpenness,
    waveToleranceBand,
    waveFrequencyHz,
    kapandjiTouchThreshold,
    comfortKapandjiLevel,
    wehbeToleranceDeg,
    fanOpenTargetDeg,
    fanClosedTargetDeg,
    // Goniometric 0..180 arc (0=dorsum pronation, 90=neutral, 180=palm supination)
    pronationTargetArcDeg: gentleMode ? 52 : 36,
    supinationTargetArcDeg: gentleMode ? 128 : 144,
  };
}

/**
 * Computes Bilateral Symmetry Index (%) comparing Left and Right ROM and optional TAM.
 */
export function computeBilateralSymmetry(
  left: CalibrationProfile | null,
  right: CalibrationProfile | null,
): BilateralSymmetryReport | null {
  if (!left || !right) return null;

  const leftRom = Math.max(left.rangeWidth, 0.05);
  const rightRom = Math.max(right.rangeWidth, 0.05);
  const maxRom = Math.max(leftRom, rightRom);
  const minRom = Math.min(leftRom, rightRom);

  const indexPct = clamp(Math.round((minRom / maxRom) * 100), 0, 100);
  const leftRomPct = clamp(Math.round(leftRom * 100), 0, 100);
  const rightRomPct = clamp(Math.round(rightRom * 100), 0, 100);
  const leftMaxPct = clamp(Math.round(left.maxOpenness * 100), 0, 100);
  const rightMaxPct = clamp(Math.round(right.maxOpenness * 100), 0, 100);

  const referenceHand: HandSide = leftRom >= rightRom ? 'left' : 'right';
  const targetHand: HandSide = referenceHand === 'left' ? 'right' : 'left';

  const leftTamDeg = left.baselineTamDeg ?? null;
  const rightTamDeg = right.baselineTamDeg ?? null;
  let tamSymmetryPct: number | null = null;
  if (leftTamDeg !== null && rightTamDeg !== null && Math.max(leftTamDeg, rightTamDeg) > 0) {
    tamSymmetryPct = clamp(
      Math.round((Math.min(leftTamDeg, rightTamDeg) / Math.max(leftTamDeg, rightTamDeg)) * 100),
      0,
      100,
    );
  }

  return {
    indexPct,
    leftRomPct,
    rightRomPct,
    leftMaxPct,
    rightMaxPct,
    differencePct: Math.abs(leftRomPct - rightRomPct),
    referenceHand,
    targetHand,
    leftTamDeg,
    rightTamDeg,
    tamSymmetryPct,
  };
}

export class CalibrationSession {
  private hand: HandSide;
  private phase: CalibrationPhase = 'idle';
  private elapsedSec = 0;

  private relaxedOpenness: number[] = [];
  private relaxedMcp: number[] = [];
  private relaxedPip: number[] = [];
  private relaxedDip: number[] = [];
  private relaxedPinch: number[] = [];
  private relaxedFan: number[] = [];
  private wristNeutral: number[] = [];

  private maxOpenness: number[] = [];
  private maxOpenMcp: number[] = [];
  private maxOpenPip: number[] = [];
  private maxOpenDip: number[] = [];
  private maxFan: number[] = [];

  private result: CalibrationProfile | null = null;

  constructor(hand: HandSide = 'right') {
    this.hand = hand;
  }

  public start(hand: HandSide): void {
    this.hand = hand;
    this.phase = 'relaxed';
    this.elapsedSec = 0;
    this.relaxedOpenness = [];
    this.relaxedMcp = [];
    this.relaxedPip = [];
    this.relaxedDip = [];
    this.relaxedPinch = [];
    this.relaxedFan = [];
    this.wristNeutral = [];
    this.maxOpenness = [];
    this.maxOpenMcp = [];
    this.maxOpenPip = [];
    this.maxOpenDip = [];
    this.maxFan = [];
    this.result = null;
  }

  public cancel(): void {
    this.phase = 'idle';
    this.elapsedSec = 0;
  }

  public step(dtSec: number, frame: HandKinematicsFrame | null): CalibrationStepOutput {
    if (this.phase === 'idle') {
      return {
        phase: 'idle',
        elapsedSec: 0,
        durationSec: CALIBRATION_DURATION_SEC,
        progress: 0,
        phaseProgress: 0,
        instruction: 'Inicia a calibração para ajustar todas as metas à tua amplitude sem dor.',
        pausedByQuality: false,
        profile: null,
      };
    }

    if (this.phase === 'complete') {
      return {
        phase: 'complete',
        elapsedSec: CALIBRATION_DURATION_SEC,
        durationSec: CALIBRATION_DURATION_SEC,
        progress: 1,
        phaseProgress: 1,
        instruction: 'Calibração concluída. Metas personalizadas.',
        pausedByQuality: false,
        profile: this.result,
      };
    }

    const pausedByQuality = !frame || frame.quality.shouldPauseMetrics;
    const safeDt = clamp(dtSec, 0, 0.25);

    if (!pausedByQuality && frame) {
      this.elapsedSec = Math.min(CALIBRATION_DURATION_SEC, this.elapsedSec + safeDt);

      if (this.elapsedSec <= RELAXED_END_SEC) {
        this.phase = 'relaxed';
        this.relaxedOpenness.push(frame.openness);
        this.relaxedMcp.push(frame.avgMcpDeg);
        this.relaxedPip.push(frame.avgPipDeg);
        this.relaxedDip.push(frame.avgDipDeg);
        this.relaxedPinch.push(frame.pinchRatio);
        this.relaxedFan.push(frame.fanAngles.totalFanDeg);
        this.wristNeutral.push(frame.wristRollDeg);
      } else if (this.elapsedSec <= TRANSITION_END_SEC) {
        this.phase = 'transition';
      } else if (this.elapsedSec < CALIBRATION_DURATION_SEC) {
        this.phase = 'max_open';
        this.maxOpenness.push(frame.openness);
        this.maxOpenMcp.push(frame.avgMcpDeg);
        this.maxOpenPip.push(frame.avgPipDeg);
        this.maxOpenDip.push(frame.avgDipDeg);
        this.maxFan.push(frame.fanAngles.totalFanDeg);
      } else {
        this.maxOpenness.push(frame.openness);
        this.maxOpenMcp.push(frame.avgMcpDeg);
        this.maxOpenPip.push(frame.avgPipDeg);
        this.maxOpenDip.push(frame.avgDipDeg);
        this.maxFan.push(frame.fanAngles.totalFanDeg);
        this.result = this.finalize();
        this.phase = 'complete';
      }
    }

    let instruction = '';
    let phaseProgress = 0;

    if (this.phase === 'relaxed') {
      phaseProgress = clamp(this.elapsedSec / RELAXED_END_SEC, 0, 1);
      instruction = 'Mantém a mão relaxada e sem tensão.';
    } else if (this.phase === 'transition') {
      phaseProgress = clamp(
        (this.elapsedSec - RELAXED_END_SEC) / (TRANSITION_END_SEC - RELAXED_END_SEC),
        0,
        1,
      );
      instruction = 'Abre lentamente a mão e os dedos até onde for confortável.';
    } else if (this.phase === 'max_open') {
      phaseProgress = clamp(
        (this.elapsedSec - TRANSITION_END_SEC) / (CALIBRATION_DURATION_SEC - TRANSITION_END_SEC),
        0,
        1,
      );
      instruction = 'Segura a abertura máxima sem dor.';
    } else {
      phaseProgress = 1;
      instruction = 'Calibração concluída.';
    }

    if (pausedByQuality && this.phase !== 'complete') {
      instruction = frame?.quality.message ?? 'Posiciona a mão à frente da câmara.';
    }

    return {
      phase: this.phase,
      elapsedSec: this.elapsedSec,
      durationSec: CALIBRATION_DURATION_SEC,
      progress: clamp(this.elapsedSec / CALIBRATION_DURATION_SEC, 0, 1),
      phaseProgress,
      instruction,
      pausedByQuality,
      profile: this.result,
    };
  }

  private finalize(): CalibrationProfile {
    const relaxedOpen = this.relaxedOpenness.length > 0 ? trimmedMean(this.relaxedOpenness) : 0.24;
    const rawMaxOpen = this.maxOpenness.length > 0 ? trimmedMean(this.maxOpenness) : 0.85;
    const maxOpen = clamp(Math.max(rawMaxOpen, relaxedOpen + 0.14), 0.25, 1.0);
    const clampedRelaxed = clamp(Math.min(relaxedOpen, maxOpen - 0.14), 0, 0.86);

    const relaxedFan = this.relaxedFan.length > 0 ? trimmedMean(this.relaxedFan) : 20;
    const maxFan = this.maxFan.length > 0 ? trimmedMean(this.maxFan) : 50;

    return {
      hand: this.hand,
      timestamp: new Date().toISOString(),
      relaxedOpenness: Number(clampedRelaxed.toFixed(4)),
      maxOpenness: Number(maxOpen.toFixed(4)),
      rangeWidth: Number((maxOpen - clampedRelaxed).toFixed(4)),
      relaxedMcpDeg: Number((this.relaxedMcp.length > 0 ? trimmedMean(this.relaxedMcp) : 35).toFixed(1)),
      relaxedPipDeg: Number((this.relaxedPip.length > 0 ? trimmedMean(this.relaxedPip) : 40).toFixed(1)),
      relaxedDipDeg: Number((this.relaxedDip.length > 0 ? trimmedMean(this.relaxedDip) : 30).toFixed(1)),
      maxOpenMcpDeg: Number((this.maxOpenMcp.length > 0 ? trimmedMean(this.maxOpenMcp) : 8).toFixed(1)),
      maxOpenPipDeg: Number((this.maxOpenPip.length > 0 ? trimmedMean(this.maxOpenPip) : 10).toFixed(1)),
      maxOpenDipDeg: Number((this.maxOpenDip.length > 0 ? trimmedMean(this.maxOpenDip) : 8).toFixed(1)),
      relaxedPinchRatio: Number(
        (this.relaxedPinch.length > 0 ? trimmedMean(this.relaxedPinch) : 0.9).toFixed(3),
      ),
      maxFanDeg: Number(Math.max(maxFan, relaxedFan + 10).toFixed(1)),
      relaxedFanDeg: Number(relaxedFan.toFixed(1)),
      wristRollNeutralDeg: Number(
        (this.wristNeutral.length > 0 ? trimmedMean(this.wristNeutral) : 0).toFixed(1),
      ),
      comfortKapandjiLevel: 10,
      sampleCount: this.relaxedOpenness.length + this.maxOpenness.length,
    };
  }
}
