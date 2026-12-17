import { describe, expect, it } from 'vitest';
import {
  angleBetweenVectorsDeg,
  buildDemoLandmarks,
  classifyWehbeHunterPose,
  computeFingerAngles,
  computeFingerTam,
  computeHandKinematics,
  computeInterdigitalFanAngles,
  computeKapandjiScore,
  computePalmNormal,
  computeRmse,
  computeSmoothnessScore,
  computeWristArcDeg,
  evaluateTrackingQuality,
  StabilityTracker,
  type Vec3,
  type WehbeHunterPoseId,
} from '../src/kinematics';

describe('clinical 3D kinematics', () => {
  it('computes 3D MCP, PIP, and DIP flexion angles independently via dot products', () => {
    const pts: Vec3[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
    // Wrist -> MCP straight up (-Y)
    pts[0] = { x: 0, y: 0.1, z: 0 };
    pts[5] = { x: 0, y: 0, z: 0 };
    // MCP -> PIP bent 90 deg forward (-Z)
    pts[6] = { x: 0, y: 0, z: -0.04 };
    // PIP -> DIP bent 45 deg down (+Y, -Z)
    pts[7] = { x: 0, y: 0.02, z: -0.06 };
    // DIP -> TIP bent back straight toward (-Z) -> 45 deg relative to PIP->DIP
    pts[8] = { x: 0, y: 0.02, z: -0.09 };

    const angles = computeFingerAngles(pts, 'index');
    expect(angles.mcpDeg).toBeCloseTo(90, 2);
    expect(angles.pipDeg).toBeCloseTo(45, 2);
    expect(angles.dipDeg).toBeCloseTo(45, 2);
    expect(angleBetweenVectorsDeg({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 })).toBeCloseTo(90, 4);
  });

  it('computes ASSH Total Active Motion (TAM) with and without extension deficit', () => {
    // Full healthy motion: 90 + 100 + 70 = 260 deg, 0 deficit -> 260 deg (Excelente)
    const healthy = computeFingerTam({
      finger: 'index',
      maxFlexMcpDeg: 90,
      maxFlexPipDeg: 100,
      maxFlexDipDeg: 70,
      extDeficitMcpDeg: 0,
      extDeficitPipDeg: 0,
      extDeficitDipDeg: 0,
    });
    expect(healthy.totalFlexionDeg).toBe(260);
    expect(healthy.totalExtDeficitDeg).toBe(0);
    expect(healthy.tamDeg).toBe(260);
    expect(healthy.pctOfReference).toBe(100);
    expect(healthy.rating).toBe('Excelente');

    // Extension deficit: 80 + 90 + 60 = 230 flex - (10 + 20 + 5 = 35 deficit) = 195 deg (75% -> Razoável)
    const limited = computeFingerTam({
      finger: 'ring',
      maxFlexMcpDeg: 80,
      maxFlexPipDeg: 90,
      maxFlexDipDeg: 60,
      extDeficitMcpDeg: 10,
      extDeficitPipDeg: 20,
      extDeficitDipDeg: 5,
    });
    expect(limited.totalFlexionDeg).toBe(230);
    expect(limited.totalExtDeficitDeg).toBe(35);
    expect(limited.tamDeg).toBe(195);
    expect(limited.pctOfReference).toBe(75);
    expect(limited.rating).toBe('Razoável');

    // Severe restriction -> Baixo (< 50%)
    const low = computeFingerTam({
      finger: 'pinky',
      maxFlexMcpDeg: 50,
      maxFlexPipDeg: 55,
      maxFlexDipDeg: 30,
      extDeficitMcpDeg: 10,
      extDeficitPipDeg: 15,
      extDeficitDipDeg: 5,
    });
    expect(low.tamDeg).toBe(105);
    expect(low.rating).toBe('Baixo');
  });

  it('classifies all 5 official Wehbe & Hunter (1985) positions strictly and on synthetic hands', () => {
    expect(classifyWehbeHunterPose(5, 6, 4)).toBe('straight');
    expect(classifyWehbeHunterPose(8, 82, 76)).toBe('hook');
    expect(classifyWehbeHunterPose(82, 88, 78)).toBe('full_fist');
    expect(classifyWehbeHunterPose(84, 8, 6)).toBe('tabletop');
    expect(classifyWehbeHunterPose(82, 85, 10)).toBe('straight_fist');

    // Distinguish Straight Fist (DIP < 30) from Full Fist (DIP > 65)
    expect(classifyWehbeHunterPose(80, 80, 15)).not.toBe('full_fist');
    expect(classifyWehbeHunterPose(80, 80, 80)).not.toBe('straight_fist');

    const poses: WehbeHunterPoseId[] = ['straight', 'hook', 'full_fist', 'tabletop', 'straight_fist'];
    for (const pose of poses) {
      const demo = buildDemoLandmarks({ handSide: 'right', openness: 0.8, wehbePose: pose });
      const frame = computeHandKinematics({
        landmarks2D: demo.landmarks2D,
        worldLandmarks3D: demo.worldLandmarks3D,
        aspect: 4 / 3,
        timestampMs: 100,
        selectedHand: 'right',
        detectedHandedness: 'right',
        confidence: 0.99,
        tracker: new StabilityTracker(1000),
      });
      expect(frame.detectedWehbePose).toBe(pose);
    }
  });

  it('computes Kapandji 1..10 anatomical targets, distances, and clinical score 0..10', () => {
    expect(computeKapandjiScore([])).toBe(0);
    expect(computeKapandjiScore([1, 2, 3, 4])).toBe(4);
    expect(computeKapandjiScore([1, 2, 3, 7, 10])).toBe(10);

    for (const lvl of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const demo = buildDemoLandmarks({
        handSide: 'right',
        openness: 0.75,
        kapandjiLevel: lvl,
        kapandjiAmount: 1.0,
      });
      const frame = computeHandKinematics({
        landmarks2D: demo.landmarks2D,
        worldLandmarks3D: demo.worldLandmarks3D,
        aspect: 4 / 3,
        timestampMs: 100,
        selectedHand: 'right',
        detectedHandedness: 'right',
        confidence: 0.99,
        tracker: new StabilityTracker(1000),
      });
      expect(frame.kapandjiTargets.length).toBe(10);
      expect(frame.kapandjiDistances[lvl]).toBeLessThan(0.08);
      expect(frame.closestKapandjiLevel).toBe(lvl);
    }
  });

  it('computes interdigital abduction/fan angles (intrinsics) accurately', () => {
    const closed = buildDemoLandmarks({ handSide: 'right', openness: 0.9, fanAmount: 0.0 });
    const open = buildDemoLandmarks({ handSide: 'right', openness: 0.9, fanAmount: 1.0 });

    const nClosed = computePalmNormal(closed.worldLandmarks3D, 'right', false);
    const nOpen = computePalmNormal(open.worldLandmarks3D, 'right', false);

    const fanClosed = computeInterdigitalFanAngles(closed.worldLandmarks3D, nClosed);
    const fanOpen = computeInterdigitalFanAngles(open.worldLandmarks3D, nOpen);

    expect(fanOpen.totalFanDeg).toBeGreaterThan(fanClosed.totalFanDeg + 25);
    expect(fanOpen.indexMiddleDeg).toBeGreaterThan(fanClosed.indexMiddleDeg);
    expect(fanOpen.ringPinkyDeg).toBeGreaterThan(fanClosed.ringPinkyDeg);
  });

  it('maps forearm pronation/supination consistently onto 0..180 deg arc', () => {
    for (const side of ['left', 'right'] as const) {
      const sup = buildDemoLandmarks({ handSide: side, openness: 0.8, wristArcDeg: 180 });
      const neu = buildDemoLandmarks({ handSide: side, openness: 0.8, wristArcDeg: 90 });
      const pro = buildDemoLandmarks({ handSide: side, openness: 0.8, wristArcDeg: 0 });

      expect(computeWristArcDeg(computePalmNormal(sup.worldLandmarks3D, side, false))).toBeGreaterThan(160);
      expect(Math.abs(computeWristArcDeg(computePalmNormal(neu.worldLandmarks3D, side, false)) - 90)).toBeLessThan(15);
      expect(computeWristArcDeg(computePalmNormal(pro.worldLandmarks3D, side, false))).toBeLessThan(20);
    }
  });

  it('calculates RMSE and smoothness score for visuomotor tracking', () => {
    expect(computeRmse([0, 0, 0])).toBe(0);
    expect(computeRmse([0.1, -0.1, 0.1, -0.1])).toBeCloseTo(0.1, 5);
    expect(computeRmse([0.3, 0.4])).toBeCloseTo(Math.sqrt((0.09 + 0.16) / 2), 5);

    const smoothWave = Array.from({ length: 30 }, (_, i) => ({
      tSec: i * 0.1,
      y: 0.5 + 0.3 * Math.sin(i * 0.15),
    }));
    const jerkyWave = Array.from({ length: 30 }, (_, i) => ({
      tSec: i * 0.1,
      y: i % 2 === 0 ? 0.1 : 0.9,
    }));
    expect(computeSmoothnessScore(smoothWave)).toBeGreaterThan(computeSmoothnessScore(jerkyWave) + 30);
  });

  it('evaluates quality guardian flags cleanly', () => {
    expect(
      evaluateTrackingQuality({
        hasHand: false,
        handScale: 0,
        confidence: 0,
        selectedHand: 'right',
        detectedHandedness: null,
        palmFacingScore: 0,
      }).shouldPauseMetrics,
    ).toBe(true);

    expect(
      evaluateTrackingQuality({
        hasHand: true,
        handScale: 0.25,
        confidence: 0.95,
        selectedHand: 'right',
        detectedHandedness: 'right',
        palmFacingScore: 0.05,
        allowProfileView: true,
      }).shouldPauseMetrics,
    ).toBe(false);
  });
});
