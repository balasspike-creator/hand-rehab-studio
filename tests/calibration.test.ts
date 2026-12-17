import { describe, expect, it } from 'vitest';
import {
  CALIBRATION_DURATION_SEC,
  CalibrationSession,
  computeAdaptiveTargets,
  computeBilateralSymmetry,
  createDefaultCalibration,
  median,
  trimmedMean,
} from '../src/calibration';
import {
  buildDemoLandmarks,
  computeHandKinematics,
  StabilityTracker,
  type HandKinematicsFrame,
} from '../src/kinematics';

function makeFrame(openness: number, timestampMs: number, paused = false): HandKinematicsFrame {
  const demo = buildDemoLandmarks({ handSide: 'right', openness });
  return computeHandKinematics({
    landmarks2D: demo.landmarks2D,
    worldLandmarks3D: demo.worldLandmarks3D,
    aspect: 4 / 3,
    timestampMs,
    selectedHand: 'right',
    detectedHandedness: paused ? 'left' : 'right',
    confidence: paused ? 0.2 : 0.97,
    tracker: new StabilityTracker(1000),
    wrongHandStreak: paused ? 10 : 0,
  });
}

describe('calibration & gentle adaptation', () => {
  it('computes robust median and trimmed mean', () => {
    expect(median([1, 5, 3])).toBe(3);
    expect(trimmedMean([0, 10, 10, 10, 10, 10, 10, 10, 10, 100])).toBeCloseTo(10, 4);
  });

  it('captures relaxed and max pain-free opening over 10 s including fan angles', () => {
    const cal = new CalibrationSession('right');
    cal.start('right');

    let t = 0;
    let step = cal.step(0, null);
    for (let i = 0; i < 22; i++) {
      t += 200;
      step = cal.step(0.2, makeFrame(0.22, t));
    }
    expect(step.phase).toBe('transition');

    for (let i = 0; i < 35; i++) {
      t += 200;
      step = cal.step(0.2, makeFrame(0.88, t));
      if (step.phase === 'complete') break;
    }

    expect(step.phase).toBe('complete');
    expect(step.elapsedSec).toBeCloseTo(CALIBRATION_DURATION_SEC, 4);
    expect(step.profile!.maxOpenness).toBeGreaterThan(step.profile!.relaxedOpenness + 0.4);
    expect(step.profile!.maxFanDeg).toBeGreaterThan(step.profile!.relaxedFanDeg);
  });

  it('scales targets to 70% and skips full fist in gentle / Carpal Tunnel mode', () => {
    const cal = createDefaultCalibration('left');
    const normal = computeAdaptiveTargets(cal, false);
    const gentle = computeAdaptiveTargets(cal, true);

    expect(normal.skipFullFist).toBe(false);
    expect(gentle.skipFullFist).toBe(true);
    expect(gentle.rangeScale).toBe(0.7);
    expect(gentle.waveMaxOpenness).toBeLessThan(normal.waveMaxOpenness);
    expect(gentle.waveFrequencyHz).toBeLessThan(normal.waveFrequencyHz);
    expect(gentle.fanOpenTargetDeg).toBeLessThan(normal.fanOpenTargetDeg);
  });

  it('computes bilateral ROM and TAM symmetry index', () => {
    const left = {
      ...createDefaultCalibration('left'),
      relaxedOpenness: 0.2,
      maxOpenness: 0.6,
      rangeWidth: 0.4,
      baselineTamDeg: 200,
    };
    const right = {
      ...createDefaultCalibration('right'),
      relaxedOpenness: 0.2,
      maxOpenness: 0.7,
      rangeWidth: 0.5,
      baselineTamDeg: 250,
    };

    const sym = computeBilateralSymmetry(left, right)!;
    expect(sym.indexPct).toBe(80);
    expect(sym.tamSymmetryPct).toBe(80);
    expect(sym.referenceHand).toBe('right');
    expect(sym.targetHand).toBe('left');
  });
});
