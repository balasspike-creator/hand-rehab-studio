import { describe, expect, it } from 'vitest';
import { createDefaultCalibration } from '../src/calibration';
import {
  computeComboMultiplier,
  computeMedalTier,
  ExerciseEngine,
  GuidedSessionSequence,
  PLAYLIST_GAME_SEC,
  PLAYLIST_REST_SEC,
} from '../src/exercises';
import {
  buildDemoLandmarks,
  computeHandKinematics,
  StabilityTracker,
  type FingerId,
  type HandKinematicsFrame,
  type WehbeHunterPoseId,
} from '../src/kinematics';
import { buildSessionsCsv, parseAndValidateStorage } from '../src/storage';

function synthFrame(opts: {
  openness?: number;
  wehbePose?: WehbeHunterPoseId | null;
  oppositionTarget?: FingerId | null;
  fanAmount?: number;
  wristArcDeg?: number;
  tremorAmplitude?: number;
  allowProfileView?: boolean;
  tMs: number;
  tracker?: StabilityTracker;
}): HandKinematicsFrame {
  const demo = buildDemoLandmarks({
    handSide: 'right',
    openness: opts.openness ?? 0.55,
    wehbePose: opts.wehbePose ?? null,
    oppositionTarget: opts.oppositionTarget ?? null,
    oppositionAmount: opts.oppositionTarget ? 0.98 : 0,
    fanAmount: opts.fanAmount,
    wristArcDeg: opts.wristArcDeg ?? 175,
    tremorAmplitude: opts.tremorAmplitude ?? 0,
    timeMs: opts.tMs,
  });
  return computeHandKinematics({
    landmarks2D: demo.landmarks2D,
    worldLandmarks3D: demo.worldLandmarks3D,
    aspect: 4 / 3,
    timestampMs: opts.tMs,
    selectedHand: 'right',
    detectedHandedness: 'right',
    confidence: 0.99,
    tracker: opts.tracker ?? new StabilityTracker(1000),
    allowProfileView: opts.allowProfileView ?? false,
  });
}

describe('5 dynamic 3D exergames', () => {
  it('computes combo multipliers and medal tiers accurately', () => {
    expect(computeComboMultiplier(1)).toBe(1);
    expect(computeComboMultiplier(3)).toBe(2);
    expect(computeComboMultiplier(6)).toBe(4);
    expect(computeComboMultiplier(10)).toBe(8);

    expect(computeMedalTier(800)).toBe('Bronze');
    expect(computeMedalTier(1800)).toBe('Prata');
    expect(computeMedalTier(3000)).toBe('Ouro');
    expect(computeMedalTier(4500)).toBe('Diamante');
  });

  it('Finger Synth: scores hits on timing window, ramps BPM after 6 hits, tracks Kapandji & reaction ms', () => {
    const cal = createDefaultCalibration('right');
    // Always spawn lane 0 (index) for deterministic test
    const engine = new ExerciseEngine('finger-synth', cal, { durationSec: 30, rng: () => 0.05 });
    expect(engine.getTargets().gentleMode).toBe(false);

    let t = 0;
    let hits = 0;
    let snap = engine.step(0.05, synthFrame({ openness: 0.75, tMs: t }));
    for (let i = 0; i < 180; i++) {
      t += 100;
      const ready = snap.synthNotes.some((n) => !n.hit && n.lane === 0 && n.progress >= 0.9);
      snap = engine.step(0.1, synthFrame({ openness: 0.75, tMs: t }), {
        laneTriggers: [ready, false, false, false],
      });
      if (snap.cues.some((c) => c.type === 'synth_hit')) hits += 1;
    }

    expect(hits).toBeGreaterThanOrEqual(6);
    expect(snap.score).toBeGreaterThan(500);
    expect(snap.synthBpm).toBeGreaterThanOrEqual(70); // Ramped up from 65 BPM
    expect(snap.kapandjiEquivalent).toBeGreaterThanOrEqual(3);
    expect(snap.avgReactionMs).not.toBeNull();
    expect(snap.fingerHitRates?.index).toBe(100);
  });

  it('Aero-Wrist: clears aligned tilted portals, boosts, and measures pronation/supination arc', () => {
    const cal = createDefaultCalibration('right');
    const engine = new ExerciseEngine('aero-wrist', cal, { durationSec: 15, rng: () => 0.5 });

    let t = 0;
    let cleared = 0;
    let snap = engine.step(0.05, synthFrame({ wristArcDeg: 90, allowProfileView: true, tMs: t }));
    for (let i = 0; i < 120; i++) {
      t += 100;
      // Rotate toward next portal target angle & trigger slight arc span
      const target = snap.aeroPortals[0]?.targetAngleDeg ?? (i % 40 < 20 ? 160 : 20);
      snap = engine.step(
        0.1,
        synthFrame({ openness: 0.9, wristArcDeg: target, allowProfileView: true, tMs: t }),
        { actionKey: true },
      );
      if (snap.cues.some((c) => c.type === 'portal_clear')) cleared += 1;
    }

    expect(cleared).toBeGreaterThanOrEqual(1);
    expect(snap.score).toBeGreaterThan(100);
    expect(snap.aeroBoostActive).toBe(true);
  });

  it('Pulse Forge: charges via Hook, blasts crystals on Mão Reta, raises Tabletop shield, tracks TAM', () => {
    const cal = createDefaultCalibration('right');
    const engine = new ExerciseEngine('pulse-forge', cal, {
      durationSec: 25,
      gentleMode: true,
      rng: () => 0.2,
    });

    let t = 0;
    let sawBlast = false;
    let sawShield = false;
    let snap = engine.step(0.05, synthFrame({ wehbePose: 'straight', tMs: t }));

    // Charge with Hook (safe in Gentle Mode!)
    for (let i = 0; i < 18; i++) {
      t += 100;
      snap = engine.step(0.1, synthFrame({ wehbePose: 'hook', tMs: t }));
    }
    expect(snap.forgeCharge).toBeGreaterThan(0.6);

    // Release into Straight Hand -> radial shockwave blast!
    t += 100;
    snap = engine.step(0.1, synthFrame({ wehbePose: 'straight', tMs: t }));
    if (snap.cues.some((c) => c.type === 'pulse_blast')) sawBlast = true;
    expect(sawBlast).toBe(true);
    expect(snap.wehbeCycles).toBeGreaterThanOrEqual(1);
    expect(snap.tamSummary).not.toBeNull();

    // Advance until frontal beam arrives and raise Tabletop Shield
    for (let i = 0; i < 130; i++) {
      t += 100;
      snap = engine.step(0.1, synthFrame({ wehbePose: 'tabletop', tMs: t }), { shieldKey: true });
      if (snap.cues.some((c) => c.type === 'shield_reflect')) sawShield = true;
    }
    expect(sawShield).toBe(true);
  });

  it('Bubble Rescue: grabs bubble with anchor lock, delivers smoothly for Mão de Seda bonus', () => {
    const cal = createDefaultCalibration('right');
    const engine = new ExerciseEngine('bubble-rescue', cal, { durationSec: 20, rng: () => 0.5 });

    let t = 0;
    let snap = engine.step(0.05, synthFrame({ tMs: t }));
    const blue = snap.bubbleItems.find((b) => b.color === 'blue')!;
    expect(blue).toBeDefined();

    // Move cursor over blue bubble & pinch to grab
    t += 100;
    snap = engine.step(0.1, synthFrame({ tMs: t }), {
      cursorX: blue.x,
      cursorY: blue.y,
      pointerPinch: true,
    });
    expect(snap.bubbleGrabbedId).toBe(blue.id);

    // Smoothly carry into left blue portal (x <= -0.5)
    for (let i = 1; i <= 8; i++) {
      t += 100;
      snap = engine.step(0.1, synthFrame({ tMs: t }), {
        cursorX: -0.78,
        cursorY: 0,
        pointerPinch: true,
      });
    }

    // Release gently
    t += 100;
    snap = engine.step(0.1, synthFrame({ tMs: t }), {
      cursorX: -0.78,
      cursorY: 0,
      pointerPinch: false,
    });
    expect(snap.totalDeliveries).toBe(1);
    expect(snap.smoothDeliveries).toBe(1);
    expect(snap.score).toBe(250);
  });

  it('Aurora Flow: collects scrolling stars, expands wings on fan abduction, computes RMSE', () => {
    const cal = createDefaultCalibration('right');
    const engine = new ExerciseEngine('aurora-flow', cal, { durationSec: 18, rng: () => 0.5 });

    let t = 0;
    let snap = engine.step(0.05, synthFrame({ openness: 0.55, fanAmount: 0.98, tMs: t }));
    for (let i = 0; i < 120; i++) {
      t += 100;
      snap = engine.step(0.1, synthFrame({ openness: 0.55, fanAmount: 0.98, tMs: t }), {
        actionKey: true,
      });
    }

    expect(snap.auroraWingsOpen).toBe(true);
    expect(snap.score).toBeGreaterThan(0);
    expect(snap.waveRmse).toBeLessThan(0.5);
    expect(snap.maxFanReachedDeg).toBeGreaterThan(40);
  });

  it('Playlist orchestrates 3 mini-games (90s each + 15s rests = 300s)', () => {
    expect(PLAYLIST_GAME_SEC * 3 + PLAYLIST_REST_SEC * 2).toBe(300);
    const pl = new GuidedSessionSequence();
    let st = pl.start(false);
    expect(st.kind).toBe('game');
    st = pl.onGameComplete();
    expect(st.kind).toBe('rest');
    st = pl.skipRest();
    expect(st.kind).toBe('game');
    st = pl.onGameComplete();
    st = pl.skipRest();
    st = pl.onGameComplete();
    expect(st.kind).toBe('summary');
  });

  it('preserves CSV formula safety and v1->v2 JSON migration', () => {
    const csv = buildSessionsCsv([
      {
        id: 'g1', dateIso: '2026-12-17T19:40:00Z', exerciseId: 'finger-synth',
        exerciseName: 'Finger Synth', hand: 'right', calibratedAmplitudePct: 64,
        maxOpennessPct: 88, repsCompleted: 1, repsTarget: 1, avgStabilityPct: 95,
        avgTremorStdDev: 0.01, score: 2400, durationSec: 75, painBefore: 1,
        stiffnessBefore: null, painAfter: 0, stiffnessAfter: null,
        discomfortPaused: false, discomfortNote: '=BAD()', symmetryPct: 90,
        sessionGroupId: null, gentleModeUsed: false, stopRuleFlags: [],
        kapandjiScore: 6, tamAvgDeg: null, tamBilateralPct: null, tamByFinger: null,
        lowestMobilityFinger: null, wehbeCompletionPct: null, wehbePosesCompleted: null,
        rmse: null, timeInZonePct: null, smoothnessPct: null, fanMaxDeg: null, pronationArcDeg: null,
      },
    ]);
    expect(csv).toContain("'=BAD()");

    const migrated = parseAndValidateStorage(JSON.stringify({ version: 1, sessions: [] }));
    expect(migrated.version).toBe(2);
    expect(migrated.preferences.personalBestPlaylist).toBe(0);
  });
});
