/**
 * Dynamic 3D Exergaming Engine (NO DOM, NO Three.js).
 * "Game First, Science in Silence" — all 5 mini-games deliver continuous motion,
 * score, combos, adaptive pacing, and particle/audio events while silently logging
 * clinical 3D kinematics (Kapandji, Wehbe & Hunter, TAM ASSH, RMSE, Tremor, Fan).
 */

import {
  computeAdaptiveTargets,
  type AdaptiveTargets,
  type CalibrationProfile,
} from './calibration';
import {
  clamp,
  computeFingerTam,
  computeRmse,
  computeSmoothnessScore,
  FINGER_IDS,
  lerp,
  matchWehbeHunterPose,
  NORMATIVE_FINGER_TAM_DEG,
  type FingerId,
  type FingerTamResult,
  type HandKinematicsFrame,
  type StabilityZone,
} from './kinematics';

export type ExerciseId =
  | 'finger-synth'
  | 'aero-wrist'
  | 'pulse-forge'
  | 'bubble-rescue'
  | 'aurora-flow';

export type MedalTier = 'Bronze' | 'Prata' | 'Ouro' | 'Diamante';

export type ExerciseCue =
  | { type: 'synth_hit'; lane: number; combo: number }
  | { type: 'portal_clear'; combo: number }
  | { type: 'charge_pulse'; level: number }
  | { type: 'pulse_blast' }
  | { type: 'shield_reflect' }
  | { type: 'bubble_grab' }
  | { type: 'bubble_deliver'; smoothBonus: boolean }
  | { type: 'star_collect'; combo: number }
  | { type: 'soft_miss' }
  | { type: 'exercise_complete' }
  | { type: 'voice'; text: string };

export interface ParticleBurstEvent {
  x: number;
  y: number;
  z: number;
  colorHex: number;
  count: number;
}

export interface ExerciseDefinition {
  id: ExerciseId;
  order: number;
  title: string;
  tagline: string;
  clinicalBasis: string;
  controlsHint: string;
  durationSec: number;
  accent: 'cyan' | 'mint' | 'amber' | 'violet' | 'magenta';
  allowProfileView: boolean;
}

export const PLAYLIST_GAME_SEC = 90;
export const PLAYLIST_REST_SEC = 15;

export const FINGER_LABELS_PT: Record<FingerId, string> = {
  index: 'Indicador',
  middle: 'Médio',
  ring: 'Anelar',
  pinky: 'Mindinho',
};

export const LANE_COLORS_HEX = [0x22d3ee, 0x2dd4bf, 0xf59e0b, 0xe879f9] as const;

export const EXERCISE_CATALOG: readonly ExerciseDefinition[] = [
  {
    id: 'finger-synth',
    order: 1,
    title: 'Finger Synth',
    tagline: 'Guitar Hero dos dedos · Oposição & ritmo',
    clinicalBasis: 'Oposição seletiva do polegar (escala Kapandji) e individuação digital com BPM adaptativo.',
    controlsHint: 'Toca com o polegar em cada dedo ou usa as teclas 1–4',
    durationSec: 75,
    accent: 'magenta',
    allowProfileView: false,
  },
  {
    id: 'aero-wrist',
    order: 2,
    title: 'Aero-Wrist',
    tagline: 'Voo no túnel 3D · Pronação & supinação',
    clinicalBasis: 'Arco goniométrico real de pronação/supinação (normal 3D da palma) e amplitude ativa.',
    controlsHint: 'Roda o pulso (←/→), altura (↑/↓) e abre a mão (Espaço) para boost',
    durationSec: 75,
    accent: 'cyan',
    allowProfileView: true,
  },
  {
    id: 'pulse-forge',
    order: 3,
    title: 'Pulse Forge',
    tagline: 'Carregar & disparar · Deslizamento tendinoso',
    clinicalBasis: 'Protocolo dinâmico Wehbe & Hunter (1985): Gancho/Punho, Mão Reta e Escudo de Mesa + TAM (ASSH).',
    controlsHint: 'Fecha para carregar (↓), abre para disparar (Espaço/↑), Mesa para escudo (M)',
    durationSec: 75,
    accent: 'amber',
    allowProfileView: false,
  },
  {
    id: 'bubble-rescue',
    order: 4,
    title: 'Bubble Rescue',
    tagline: 'Agarrar & libertar · Pinça fina suave',
    clinicalBasis: 'Pinça controlada com Pre-Pinch Anchor Lock, velocidade de transporte e controlo de tremor.',
    controlsHint: 'Aponta e faz pinça para agarrar, leva ao portal e abre (ou arrasta com o rato)',
    durationSec: 75,
    accent: 'violet',
    allowProfileView: false,
  },
  {
    id: 'aurora-flow',
    order: 5,
    title: 'Aurora Flow',
    tagline: 'Surfe de luz · Visuomotor & leque',
    clinicalBasis: 'Seguimento contínuo visuomotor (RMSE/suavidade) e abdução interdigital dos interósseos.',
    controlsHint: 'Abre/fecha para surfar (↑/↓) e abre em leque (Espaço) nas correntes largas',
    durationSec: 75,
    accent: 'mint',
    allowProfileView: false,
  },
];

export function getExerciseDefinition(id: ExerciseId): ExerciseDefinition {
  return EXERCISE_CATALOG.find((e) => e.id === id) ?? EXERCISE_CATALOG[0]!;
}

export function computeComboMultiplier(combo: number): number {
  if (combo >= 10) return 8;
  if (combo >= 6) return 4;
  if (combo >= 3) return 2;
  return 1;
}

export function computeMedalTier(score: number): MedalTier {
  if (score >= 4200) return 'Diamante';
  if (score >= 2800) return 'Ouro';
  if (score >= 1600) return 'Prata';
  return 'Bronze';
}

// --- Sub-game entity types (flat, lightweight for 60 FPS rendering) ---

export interface SynthNoteEntity {
  id: number;
  lane: number; // 0..3
  /** 0 = far horizon, 1 = strike line, >1.1 = passed */
  progress: number;
  spawnTimeSec: number;
  hit: boolean;
  missed: boolean;
}

export interface TunnelPortalEntity {
  id: number;
  /** 0 = far ahead, 1 = at glider */
  progress: number;
  targetAngleDeg: number; // 0..180 arc angle
  targetY: number; // -0.6..0.6
  isBoost: boolean;
  cleared: boolean;
  missed: boolean;
}

export interface ForgeEntity {
  id: number;
  kind: 'crystal' | 'beam';
  /** 0 = far, 1 = impact */
  progress: number;
  angleRad: number;
  radius: number;
  resolved: boolean;
}

export interface RescueBubbleEntity {
  id: number;
  color: 'blue' | 'gold';
  x: number; // -0.85..0.85
  y: number; // -0.55..0.55
  baseY: number;
  phase: number;
  grabbed: boolean;
  delivered: boolean;
  smoothIntact: boolean;
}

export interface AuroraStarEntity {
  id: number;
  /** Horizontal scroll 1 = right edge, 0 = ribbon head */
  progress: number;
  y: number; // 0..1
  /** Upper/lower lane offsets when inside Corrente de Vento double section */
  isWingLane: boolean;
  collected: boolean;
}

export interface GameInputOverrides {
  /** Direct lane triggers (keys 1..4) for Finger Synth. */
  laneTriggers?: readonly boolean[];
  /** Normalized cursor position [-1..1] for Bubble Rescue (index tip or mouse). */
  cursorX?: number;
  cursorY?: number;
  /** Normalized palm height [-1..1] for Aero-Wrist altitude. */
  palmY?: number;
  /** Mouse/keyboard pinch override for Bubble Rescue. */
  pointerPinch?: boolean;
  /** Explicit Tabletop shield key override (M). */
  shieldKey?: boolean;
  /** Explicit fan/boost key override (Space). */
  actionKey?: boolean;
}

export interface TamSummary {
  byFinger: Record<FingerId, FingerTamResult>;
  avgTamDeg: number;
  avgPctOfReference: number;
  lowestMobilityFinger: FingerId;
}

export interface GameSnapshot {
  gameId: ExerciseId;
  completed: boolean;
  elapsedSec: number;
  durationSec: number;
  progress: number;
  score: number;
  combo: number;
  maxCombo: number;
  multiplier: number;
  bannerText: string | null;
  pausedByQuality: boolean;
  gentleMode: boolean;
  cues: ExerciseCue[];
  bursts: ParticleBurstEvent[];

  // Shared silent clinical telemetry
  stabilityZone: StabilityZone;
  avgStabilityPct: number;
  avgTremorStdDev: number;
  maxOpennessReached: number;
  tamSummary: TamSummary | null;
  kapandjiEquivalent: number | null;
  wehbeCycles: number;
  pronationArcRangeDeg: number;
  waveRmse: number;
  waveTimeInZonePct: number;
  waveSmoothnessPct: number;
  maxFanReachedDeg: number;
  avgReactionMs: number | null;
  smoothDeliveries: number;
  totalDeliveries: number;
  fingerHitRates: Record<FingerId, number> | null;

  // Game-specific visual state
  synthBpm: number;
  synthNotes: SynthNoteEntity[];
  synthLaneActive: [boolean, boolean, boolean, boolean];

  aeroGliderAngleDeg: number;
  aeroGliderY: number;
  aeroBoostActive: boolean;
  aeroPortals: TunnelPortalEntity[];

  forgeCharge: number;
  forgeShieldActive: boolean;
  forgeShockwaveAge: number;
  forgeEntities: ForgeEntity[];
  forgeMcpDeg: number;
  forgePipDeg: number;
  forgeDipDeg: number;

  bubbleCursorX: number;
  bubbleCursorY: number;
  bubblePinching: boolean;
  bubbleGrabbedId: number | null;
  bubbleItems: RescueBubbleEntity[];
  bubbleTremorWarn: boolean;

  auroraRibbonY: number;
  auroraWingsOpen: boolean;
  auroraWindCurrentActive: boolean;
  auroraStars: AuroraStarEntity[];
}

export interface GameEngineOptions {
  gentleMode?: boolean;
  durationSec?: number;
  referenceTamByFinger?: Record<FingerId, number> | null;
  /** Deterministic RNG hook for testing. */
  rng?: () => number;
}

export class ExerciseEngine {
  public readonly gameId: ExerciseId;
  private readonly durationSec: number;
  private readonly targets: AdaptiveTargets;
  private readonly referenceTamByFinger: Record<FingerId, number> | null;
  private readonly rng: () => number;

  private elapsedSec = 0;
  private completed = false;
  private score = 0;
  private combo = 0;
  private maxCombo = 0;
  private bannerText: string | null = null;
  private bannerTimerSec = 0;
  private nextEntityId = 1;

  // Shared silent metrics
  private stabilitySamples: number[] = [];
  private tremorSamples: number[] = [];
  private maxOpennessReached = 0;
  private startedVoice = false;

  // TAM silent accumulator
  private tamMaxFlex: Record<FingerId, { mcp: number; pip: number; dip: number }> = {
    index: { mcp: 0, pip: 0, dip: 0 },
    middle: { mcp: 0, pip: 0, dip: 0 },
    ring: { mcp: 0, pip: 0, dip: 0 },
    pinky: { mcp: 0, pip: 0, dip: 0 },
  };
  private tamMinExt: Record<FingerId, { mcp: number; pip: number; dip: number }> = {
    index: { mcp: 180, pip: 180, dip: 180 },
    middle: { mcp: 180, pip: 180, dip: 180 },
    ring: { mcp: 180, pip: 180, dip: 180 },
    pinky: { mcp: 180, pip: 180, dip: 180 },
  };
  private hasTamSample = false;

  // 1. Finger Synth state
  private synthBpm = 65;
  private synthNotes: SynthNoteEntity[] = [];
  private synthSpawnTimer = 0.2;
  private synthStreak = 0;
  private synthLanePrev: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private synthHitsPerFinger: Record<FingerId, number> = { index: 0, middle: 0, ring: 0, pinky: 0 };
  private synthTotalPerFinger: Record<FingerId, number> = { index: 0, middle: 0, ring: 0, pinky: 0 };
  private synthReactionsMs: number[] = [];

  // 2. Aero-Wrist state
  private aeroPortals: TunnelPortalEntity[] = [];
  private aeroSpawnTimer = 0.5;
  private aeroGliderAngleDeg = 90;
  private aeroGliderY = 0;
  private aeroBoostActive = false;
  private aeroMinArc = 180;
  private aeroMaxArc = 0;

  // 3. Pulse Forge state
  private forgeEntities: ForgeEntity[] = [];
  private forgeSpawnTimer = 0.6;
  private forgeCharge = 0;
  private forgeWasCharged = false;
  private forgeShieldActive = false;
  private forgeShockwaveAge = 99;
  private forgeCycles = 0;
  private forgeBeamCount = 0;
  private lastChargePulseSec = 0;

  // 4. Bubble Rescue state
  private bubbleItems: RescueBubbleEntity[] = [];
  private bubbleGrabbedId: number | null = null;
  private bubblePinchAnchorX = 0;
  private bubblePinchAnchorY = 0;
  private bubbleCursorX = 0;
  private bubbleCursorY = 0;
  private bubbleWasPinching = false;
  private bubbleTremorWarn = false;
  private smoothDeliveries = 0;
  private totalDeliveries = 0;

  // 5. Aurora Flow state
  private auroraStars: AuroraStarEntity[] = [];
  private auroraSpawnTimer = 0.1;
  private auroraRibbonY = 0.5;
  private auroraWingsOpen = false;
  private auroraErrors: number[] = [];
  private auroraInZoneFrames = 0;
  private auroraTotalFrames = 0;
  private auroraSmoothSamples: Array<{ tSec: number; y: number }> = [];
  private maxFanReachedDeg = 0;

  constructor(
    gameId: ExerciseId,
    calibration: CalibrationProfile | null,
    options: GameEngineOptions = {},
  ) {
    this.gameId = gameId;
    const def = getExerciseDefinition(gameId);
    this.targets = computeAdaptiveTargets(calibration, Boolean(options.gentleMode));
    this.durationSec = options.durationSec ?? def.durationSec;
    this.referenceTamByFinger = options.referenceTamByFinger ?? null;
    this.rng = options.rng ?? Math.random;
    this.synthBpm = this.targets.gentleMode ? 58 : 65;

    if (gameId === 'bubble-rescue') {
      this.spawnBubblePair();
    }
  }

  public getTargets(): AdaptiveTargets {
    return this.targets;
  }

  public step(
    dtSec: number,
    frame: HandKinematicsFrame | null,
    overrides: GameInputOverrides = {},
  ): GameSnapshot {
    const safeDt = clamp(dtSec, 0, 0.15);
    const cues: ExerciseCue[] = [];
    const bursts: ParticleBurstEvent[] = [];

    if (!this.startedVoice && !this.completed) {
      this.startedVoice = true;
      cues.push({ type: 'voice', text: getExerciseDefinition(this.gameId).title });
    }

    if (this.bannerTimerSec > 0) {
      this.bannerTimerSec = Math.max(0, this.bannerTimerSec - safeDt);
      if (this.bannerTimerSec === 0) this.bannerText = null;
    }

    if (this.completed) {
      return this.buildSnapshot(frame, false, cues, bursts);
    }

    const pausedByQuality = !frame || frame.quality.shouldPauseMetrics;
    if (pausedByQuality || !frame) {
      return this.buildSnapshot(frame, true, cues, bursts);
    }

    this.elapsedSec += safeDt;

    // Silent clinical tracking across ALL 5 games
    if (frame.openness > this.maxOpennessReached) this.maxOpennessReached = frame.openness;
    this.stabilitySamples.push(frame.stability.stabilityScore);
    this.tremorSamples.push(frame.stability.tremorStdDev);
    this.recordSilentTam(frame);
    this.aeroMinArc = Math.min(this.aeroMinArc, frame.wristArcDeg);
    this.aeroMaxArc = Math.max(this.aeroMaxArc, frame.wristArcDeg);
    if (frame.fanAngles.totalFanDeg > this.maxFanReachedDeg) {
      this.maxFanReachedDeg = frame.fanAngles.totalFanDeg;
    }

    switch (this.gameId) {
      case 'finger-synth':
        this.stepFingerSynth(safeDt, frame, overrides, cues, bursts);
        break;
      case 'aero-wrist':
        this.stepAeroWrist(safeDt, frame, overrides, cues, bursts);
        break;
      case 'pulse-forge':
        this.stepPulseForge(safeDt, frame, overrides, cues, bursts);
        break;
      case 'bubble-rescue':
        this.stepBubbleRescue(safeDt, frame, overrides, cues, bursts);
        break;
      case 'aurora-flow':
        this.stepAuroraFlow(safeDt, frame, overrides, cues, bursts);
        break;
    }

    if (this.elapsedSec >= this.durationSec && !this.completed) {
      this.completed = true;
      cues.push({ type: 'exercise_complete' });
    }

    return this.buildSnapshot(frame, false, cues, bursts);
  }

  private recordSilentTam(frame: HandKinematicsFrame): void {
    this.hasTamSample = true;
    for (const f of FINGER_IDS) {
      const a = frame.fingerAngles[f];
      this.tamMaxFlex[f].mcp = Math.max(this.tamMaxFlex[f].mcp, a.mcpDeg);
      this.tamMaxFlex[f].pip = Math.max(this.tamMaxFlex[f].pip, a.pipDeg);
      this.tamMaxFlex[f].dip = Math.max(this.tamMaxFlex[f].dip, a.dipDeg);
      this.tamMinExt[f].mcp = Math.min(this.tamMinExt[f].mcp, a.mcpDeg);
      this.tamMinExt[f].pip = Math.min(this.tamMinExt[f].pip, a.pipDeg);
      this.tamMinExt[f].dip = Math.min(this.tamMinExt[f].dip, a.dipDeg);
    }
  }

  private addScore(basePoints: number): void {
    const mult = computeComboMultiplier(this.combo);
    this.score += Math.round(basePoints * mult);
  }

  private showBanner(text: string, sec = 1.2): void {
    this.bannerText = text;
    this.bannerTimerSec = sec;
  }

  // --- 1. Finger Synth (Guitar Hero dos Dedos) ---
  private stepFingerSynth(
    dt: number,
    frame: HandKinematicsFrame,
    overrides: GameInputOverrides,
    cues: ExerciseCue[],
    bursts: ParticleBurstEvent[],
  ): void {
    const beatSec = 60 / this.synthBpm;
    this.synthSpawnTimer -= dt;
    if (this.synthSpawnTimer <= 0 && this.elapsedSec < this.durationSec - 1.8) {
      const lane = Math.floor(this.rng() * 4) % 4;
      this.synthNotes.push({
        id: this.nextEntityId++,
        lane,
        progress: 0,
        spawnTimeSec: this.elapsedSec,
        hit: false,
        missed: false,
      });
      this.synthSpawnTimer = beatSec * 1.45;
    }

    const oppThresh = this.targets.kapandjiTouchThreshold;
    const laneActive: [boolean, boolean, boolean, boolean] = [
      Boolean(overrides.laneTriggers?.[0]) || frame.opposition.index <= oppThresh,
      Boolean(overrides.laneTriggers?.[1]) || frame.opposition.middle <= oppThresh,
      Boolean(overrides.laneTriggers?.[2]) || frame.opposition.ring <= oppThresh,
      Boolean(overrides.laneTriggers?.[3]) || frame.opposition.pinky <= oppThresh,
    ];

    const speed = (1 / 2.6) * (this.synthBpm / 65);
    const laneXs = [-1.35, -0.45, 0.45, 1.35];

    for (const note of this.synthNotes) {
      if (note.hit || note.missed) continue;
      note.progress += speed * dt;

      const pressed = laneActive[note.lane]!;
      const freshPress = pressed && !this.synthLanePrev[note.lane];

      if (note.progress >= 0.8 && note.progress <= 1.1 && (freshPress || (pressed && note.progress >= 0.92))) {
        note.hit = true;
        this.combo += 1;
        this.synthStreak += 1;
        this.maxCombo = Math.max(this.maxCombo, this.combo);
        const fId = FINGER_IDS[note.lane]!;
        this.synthHitsPerFinger[fId] += 1;
        this.synthTotalPerFinger[fId] += 1;
        const expectedHitMs = (1 / speed) * 1000;
        this.synthReactionsMs.push(Math.max(120, Math.round(Math.abs(note.progress - 1.0) * expectedHitMs + 140)));

        const isPerfect = Math.abs(note.progress - 1.0) < 0.08;
        this.addScore(isPerfect ? 100 : 70);
        if (isPerfect && this.combo >= 3) this.showBanner(`PERFEITO ×${computeComboMultiplier(this.combo)}`);

        // Adaptive BPM ramp after 6 consecutive hits
        if (this.synthStreak >= 6) {
          this.synthStreak = 0;
          const cap = this.targets.gentleMode ? 80 : 95;
          this.synthBpm = Math.min(cap, this.synthBpm + 5);
        }

        cues.push({ type: 'synth_hit', lane: note.lane, combo: this.combo });
        bursts.push({
          x: laneXs[note.lane] ?? 0,
          y: -0.65,
          z: 0.9,
          colorHex: LANE_COLORS_HEX[note.lane] ?? 0x2dd4bf,
          count: 14,
        });
      } else if (note.progress > 1.14) {
        note.missed = true;
        this.combo = 0;
        this.synthStreak = 0;
        const fId = FINGER_IDS[note.lane]!;
        this.synthTotalPerFinger[fId] += 1;
        this.synthBpm = Math.max(50, this.synthBpm - 5);
        cues.push({ type: 'soft_miss' });
      }
    }

    this.synthLanePrev = laneActive;
    this.synthNotes = this.synthNotes.filter((n) => n.progress <= 1.25 && !(n.hit && n.progress > 1.05));
  }

  // --- 2. Aero-Wrist (Voo no Túnel 3D) ---
  private stepAeroWrist(
    dt: number,
    frame: HandKinematicsFrame,
    overrides: GameInputOverrides,
    cues: ExerciseCue[],
    bursts: ParticleBurstEvent[],
  ): void {
    this.aeroGliderAngleDeg = lerp(this.aeroGliderAngleDeg, frame.wristArcDeg, clamp(dt * 9, 0, 1));
    const targetY = overrides.palmY !== undefined ? overrides.palmY : 0;
    this.aeroGliderY = lerp(this.aeroGliderY, clamp(targetY, -0.7, 0.7), clamp(dt * 7, 0, 1));
    this.aeroBoostActive = Boolean(overrides.actionKey) || frame.openness >= 0.8;

    this.aeroSpawnTimer -= dt;
    if (this.aeroSpawnTimer <= 0 && this.elapsedSec < this.durationSec - 1.5) {
      const minA = this.targets.gentleMode ? 42 : 12;
      const maxA = this.targets.gentleMode ? 138 : 168;
      const targetAngleDeg = Math.round(minA + this.rng() * (maxA - minA));
      const isBoost = this.rng() < 0.28;
      this.aeroPortals.push({
        id: this.nextEntityId++,
        progress: 0,
        targetAngleDeg,
        targetY: (this.rng() - 0.5) * 0.7,
        isBoost,
        cleared: false,
        missed: false,
      });
      this.aeroSpawnTimer = this.targets.gentleMode ? 3.2 : 2.6;
    }

    const speed = this.aeroBoostActive ? 0.34 : 0.26;
    const tolDeg = this.targets.gentleMode ? 36 : 30;

    for (const p of this.aeroPortals) {
      p.progress += speed * dt;
      if (!p.cleared && !p.missed && p.progress >= 0.94 && p.progress <= 1.06) {
        const angleErr = Math.abs(this.aeroGliderAngleDeg - p.targetAngleDeg);
        if (angleErr <= tolDeg) {
          p.cleared = true;
          this.combo += 1;
          this.maxCombo = Math.max(this.maxCombo, this.combo);
          this.addScore(p.isBoost && this.aeroBoostActive ? 180 : 120);
          if (p.isBoost && this.aeroBoostActive) this.showBanner('BOOST +180');
          cues.push({ type: 'portal_clear', combo: this.combo });
          bursts.push({ x: 0, y: this.aeroGliderY, z: 0.4, colorHex: 0x10b981, count: 16 });
        } else if (p.progress >= 1.03) {
          p.missed = true;
          this.combo = 0;
          cues.push({ type: 'soft_miss' });
        }
      }
    }
    this.aeroPortals = this.aeroPortals.filter((p) => p.progress <= 1.18);
  }

  // --- 3. Pulse Forge (Wehbe & Hunter Dinâmico) ---
  private stepPulseForge(
    dt: number,
    frame: HandKinematicsFrame,
    overrides: GameInputOverrides,
    cues: ExerciseCue[],
    bursts: ParticleBurstEvent[],
  ): void {
    this.forgeShockwaveAge += dt;

    // Gentle Mode uses Hook or Straight Fist; normal accepts Hook / Full Fist / Straight Fist
    const isCurledCharge =
      matchWehbeHunterPose('hook', frame.avgMcpDeg, frame.avgPipDeg, frame.avgDipDeg, 16) ||
      matchWehbeHunterPose('straight_fist', frame.avgMcpDeg, frame.avgPipDeg, frame.avgDipDeg, 16) ||
      (!this.targets.skipFullFist &&
        matchWehbeHunterPose('full_fist', frame.avgMcpDeg, frame.avgPipDeg, frame.avgDipDeg, 16)) ||
      frame.openness <= 0.34;

    const isTabletopShield =
      Boolean(overrides.shieldKey) ||
      matchWehbeHunterPose('tabletop', frame.avgMcpDeg, frame.avgPipDeg, frame.avgDipDeg, 18);

    const isOpenStraight =
      matchWehbeHunterPose('straight', frame.avgMcpDeg, frame.avgPipDeg, frame.avgDipDeg, 18) ||
      frame.openness >= 0.8;

    this.forgeShieldActive = isTabletopShield;

    if (isCurledCharge && !isTabletopShield) {
      this.forgeCharge = Math.min(1, this.forgeCharge + dt * 0.95);
      if (this.forgeCharge >= 0.65) this.forgeWasCharged = true;
      if (this.elapsedSec - this.lastChargePulseSec > 0.35) {
        this.lastChargePulseSec = this.elapsedSec;
        cues.push({ type: 'charge_pulse', level: this.forgeCharge });
      }
    } else if (isOpenStraight && this.forgeWasCharged) {
      // Unleash radial shockwave blast!
      this.forgeWasCharged = false;
      this.forgeCharge = 0;
      this.forgeShockwaveAge = 0;
      this.forgeCycles += 1;
      let hitCount = 0;
      for (const e of this.forgeEntities) {
        if (!e.resolved && e.kind === 'crystal' && e.progress >= 0.35) {
          e.resolved = true;
          hitCount += 1;
          bursts.push({
            x: Math.cos(e.angleRad) * e.radius * (1.2 - e.progress * 0.6),
            y: Math.sin(e.angleRad) * e.radius * (1.2 - e.progress * 0.6),
            z: 0,
            colorHex: 0xf59e0b,
            count: 14,
          });
        }
      }
      if (hitCount > 0) {
        this.combo += hitCount;
        this.maxCombo = Math.max(this.maxCombo, this.combo);
        this.addScore(110 * hitCount);
        this.showBanner(hitCount >= 2 ? `ONDA DUPLA +${110 * hitCount}` : 'DISPARO!');
      } else {
        this.addScore(40);
      }
      cues.push({ type: 'pulse_blast' });
    } else {
      this.forgeCharge = Math.max(0, this.forgeCharge - dt * 0.25);
    }

    // Spawn cadenced crystal clusters or frontal tabletop shield beams
    this.forgeSpawnTimer -= dt;
    if (this.forgeSpawnTimer <= 0 && this.elapsedSec < this.durationSec - 1.5) {
      this.forgeBeamCount += 1;
      if (this.forgeBeamCount % 3 === 0) {
        this.forgeEntities.push({
          id: this.nextEntityId++,
          kind: 'beam',
          progress: 0,
          angleRad: Math.PI / 2,
          radius: 1.5,
          resolved: false,
        });
      } else {
        const count = this.targets.gentleMode ? 1 : 2;
        for (let i = 0; i < count; i++) {
          this.forgeEntities.push({
            id: this.nextEntityId++,
            kind: 'crystal',
            progress: 0,
            angleRad: this.rng() * Math.PI * 2,
            radius: 2.1,
            resolved: false,
          });
        }
      }
      this.forgeSpawnTimer = this.targets.gentleMode ? 3.4 : 2.8;
    }

    for (const e of this.forgeEntities) {
      e.progress += (e.kind === 'beam' ? 0.26 : 0.21) * dt;
      if (!e.resolved && e.kind === 'beam' && e.progress >= 0.78 && e.progress <= 1.05) {
        if (this.forgeShieldActive) {
          e.resolved = true;
          this.combo += 1;
          this.maxCombo = Math.max(this.maxCombo, this.combo);
          this.forgeCycles += 1;
          this.addScore(160);
          this.showBanner('ESCUDO MESA +160');
          cues.push({ type: 'shield_reflect' });
          bursts.push({ x: 0, y: 0, z: 0.6, colorHex: 0x2dd4bf, count: 16 });
        } else if (e.progress >= 1.02) {
          e.resolved = true;
          this.combo = 0;
          cues.push({ type: 'soft_miss' });
        }
      } else if (!e.resolved && e.kind === 'crystal' && e.progress >= 1.05) {
        e.resolved = true;
        this.combo = 0;
      }
    }
    this.forgeEntities = this.forgeEntities.filter((e) => !e.resolved && e.progress < 1.15);
  }

  // --- 4. Bubble Rescue (Pinça Fina em Movimento) ---
  private spawnBubblePair(): void {
    const colors: Array<'blue' | 'gold'> = ['blue', 'gold'];
    for (const color of colors) {
      if (this.bubbleItems.filter((b) => !b.delivered && b.color === color).length < 1) {
        const y = (this.rng() - 0.5) * 0.75;
        this.bubbleItems.push({
          id: this.nextEntityId++,
          color,
          x: (this.rng() - 0.5) * 0.55,
          y,
          baseY: y,
          phase: this.rng() * Math.PI * 2,
          grabbed: false,
          delivered: false,
          smoothIntact: true,
        });
      }
    }
  }

  private stepBubbleRescue(
    dt: number,
    frame: HandKinematicsFrame,
    overrides: GameInputOverrides,
    cues: ExerciseCue[],
    bursts: ParticleBurstEvent[],
  ): void {
    const rawX =
      overrides.cursorX !== undefined
        ? overrides.cursorX
        : clamp((1 - frame.indexTipNormalized.x * 0.35 - 0.5) * 1.8, -0.9, 0.9);
    const rawY =
      overrides.cursorY !== undefined
        ? overrides.cursorY
        : clamp(-(frame.indexTipNormalized.y * 0.45 + 0.55), -0.75, 0.75);

    const isPinching =
      overrides.pointerPinch !== undefined
        ? overrides.pointerPinch
        : frame.pinchRatio <= this.targets.kapandjiTouchThreshold * 0.95;

    // Pre-Pinch Anchor Lock: smooth damping right as pinch closes prevents slip
    if (isPinching && !this.bubbleWasPinching) {
      this.bubblePinchAnchorX = rawX;
      this.bubblePinchAnchorY = rawY;
      this.bubbleCursorX = rawX;
      this.bubbleCursorY = rawY;
    } else if (isPinching) {
      this.bubbleCursorX = lerp(this.bubbleCursorX, rawX, 0.38);
      this.bubbleCursorY = lerp(this.bubbleCursorY, rawY, 0.38);
    } else {
      this.bubbleCursorX = lerp(this.bubbleCursorX, rawX, 0.45);
      this.bubbleCursorY = lerp(this.bubbleCursorY, rawY, 0.45);
    }

    const jitter = frame.stability.tremorStdDev > 0.042;
    this.bubbleTremorWarn = jitter && this.bubbleGrabbedId !== null;

    // Grab nearest bubble with soft magnet
    if (isPinching && this.bubbleGrabbedId === null) {
      const checkX = !this.bubbleWasPinching ? this.bubblePinchAnchorX : this.bubbleCursorX;
      const checkY = !this.bubbleWasPinching ? this.bubblePinchAnchorY : this.bubbleCursorY;
      let best: RescueBubbleEntity | null = null;
      let bestDist = 0.34;
      for (const b of this.bubbleItems) {
        if (b.delivered) continue;
        const d = Math.hypot(b.x - checkX, b.y - checkY);
        if (d < bestDist) {
          bestDist = d;
          best = b;
        }
      }
      if (best) {
        best.grabbed = true;
        this.bubbleGrabbedId = best.id;
        cues.push({ type: 'bubble_grab' });
      }
    }

    for (const b of this.bubbleItems) {
      if (b.delivered) continue;
      if (b.grabbed) {
        b.x = lerp(b.x, this.bubbleCursorX, 0.45);
        b.y = lerp(b.y, this.bubbleCursorY, 0.45);
        if (jitter) b.smoothIntact = false;

        if (!isPinching) {
          // Released! Check matching rescue portal (blue left <= -0.52, gold right >= +0.52)
          b.grabbed = false;
          this.bubbleGrabbedId = null;
          const inMatchingPortal =
            (b.color === 'blue' && b.x <= -0.5) ||
            (b.color === 'gold' && b.x >= 0.5);
          if (inMatchingPortal) {
            b.delivered = true;
            this.totalDeliveries += 1;
            this.combo += 1;
            this.maxCombo = Math.max(this.maxCombo, this.combo);
            const bonus = b.smoothIntact;
            if (bonus) {
              this.smoothDeliveries += 1;
              this.showBanner('MÃO DE SEDA +150');
            }
            this.addScore(bonus ? 250 : 100);
            cues.push({ type: 'bubble_deliver', smoothBonus: bonus });
            bursts.push({
              x: b.x * 2.1,
              y: b.y * 1.4,
              z: 0.2,
              colorHex: b.color === 'blue' ? 0x38bdf8 : 0xfbbf24,
              count: 18,
            });
          } else {
            b.smoothIntact = true;
          }
        }
      } else {
        b.phase += dt * 1.2;
        b.y = b.baseY + Math.sin(b.phase) * 0.08;
      }
    }

    this.bubbleWasPinching = isPinching;
    this.bubbleItems = this.bubbleItems.filter((b) => !b.delivered);
    this.spawnBubblePair();
  }

  // --- 5. Aurora Flow (Surfe de Luz & Leque) ---
  private stepAuroraFlow(
    dt: number,
    frame: HandKinematicsFrame,
    overrides: GameInputOverrides,
    cues: ExerciseCue[],
    bursts: ParticleBurstEvent[],
  ): void {
    const waveMin = this.targets.waveMinOpenness;
    const waveMax = this.targets.waveMaxOpenness;
    const normOpen = clamp((frame.openness - waveMin) / Math.max(waveMax - waveMin, 0.14), 0, 1);
    this.auroraRibbonY = lerp(this.auroraRibbonY, normOpen, clamp(dt * 10, 0, 1));
    this.auroraWingsOpen =
      Boolean(overrides.actionKey) ||
      frame.fanAngles.totalFanDeg >= this.targets.fanOpenTargetDeg;

    const windCurrent = Math.floor(this.elapsedSec / 9) % 2 === 1;
    const waveTargetY = 0.5 + Math.sin(2 * Math.PI * this.targets.waveFrequencyHz * this.elapsedSec) * 0.36;

    this.auroraSpawnTimer -= dt;
    if (this.auroraSpawnTimer <= 0 && this.elapsedSec < this.durationSec - 1.2) {
      if (windCurrent) {
        this.auroraStars.push({
          id: this.nextEntityId++,
          progress: 1,
          y: clamp(waveTargetY + 0.24, 0.08, 0.94),
          isWingLane: true,
          collected: false,
        });
        this.auroraStars.push({
          id: this.nextEntityId++,
          progress: 1,
          y: clamp(waveTargetY - 0.24, 0.06, 0.92),
          isWingLane: true,
          collected: false,
        });
      } else {
        this.auroraStars.push({
          id: this.nextEntityId++,
          progress: 1,
          y: clamp(waveTargetY, 0.1, 0.9),
          isWingLane: false,
          collected: false,
        });
      }
      this.auroraSpawnTimer = 0.42;
    }

    const err = this.auroraRibbonY - waveTargetY;
    this.auroraErrors.push(err);
    this.auroraTotalFrames += 1;
    if (Math.abs(err) <= 0.22) this.auroraInZoneFrames += 1;
    this.auroraSmoothSamples.push({ tSec: this.elapsedSec, y: this.auroraRibbonY });

    const reach = this.auroraWingsOpen ? 0.34 : 0.16;
    for (const s of this.auroraStars) {
      s.progress -= 0.28 * dt;
      if (!s.collected && s.progress >= -0.04 && s.progress <= 0.09) {
        if (Math.abs(s.y - this.auroraRibbonY) <= reach) {
          s.collected = true;
          this.combo += 1;
          this.maxCombo = Math.max(this.maxCombo, this.combo);
          this.addScore(s.isWingLane && this.auroraWingsOpen ? 45 : 30);
          cues.push({ type: 'star_collect', combo: this.combo });
          bursts.push({
            x: -1.1,
            y: (s.y - 0.5) * 2.2,
            z: 0.1,
            colorHex: s.isWingLane ? 0xe879f9 : 0x2dd4bf,
            count: 7,
          });
        }
      }
    }
    this.auroraStars = this.auroraStars.filter((s) => !s.collected && s.progress > -0.15);
  }

  private computeTamSummary(): TamSummary | null {
    if (!this.hasTamSample) return null;
    const byFinger = {} as Record<FingerId, FingerTamResult>;
    let sumTam = 0;
    let sumPct = 0;
    let lowestFinger: FingerId = 'index';
    let lowestTam = Infinity;

    for (const f of FINGER_IDS) {
      const flex = this.tamMaxFlex[f];
      const ext = this.tamMinExt[f];
      const res = computeFingerTam({
        finger: f,
        maxFlexMcpDeg: flex.mcp,
        maxFlexPipDeg: flex.pip,
        maxFlexDipDeg: flex.dip,
        extDeficitMcpDeg: ext.mcp,
        extDeficitPipDeg: ext.pip,
        extDeficitDipDeg: ext.dip,
        referenceTamDeg: this.referenceTamByFinger?.[f] ?? NORMATIVE_FINGER_TAM_DEG,
      });
      byFinger[f] = res;
      sumTam += res.tamDeg;
      sumPct += res.pctOfReference;
      if (res.tamDeg < lowestTam) {
        lowestTam = res.tamDeg;
        lowestFinger = f;
      }
    }
    return {
      byFinger,
      avgTamDeg: Number((sumTam / 4).toFixed(1)),
      avgPctOfReference: Math.round(sumPct / 4),
      lowestMobilityFinger: lowestFinger,
    };
  }

  private avgStability(): number {
    if (this.stabilitySamples.length === 0) return 100;
    let s = 0;
    for (const v of this.stabilitySamples) s += v;
    return Math.round(s / this.stabilitySamples.length);
  }

  private avgTremor(): number {
    if (this.tremorSamples.length === 0) return 0;
    let s = 0;
    for (const v of this.tremorSamples) s += v;
    return Number((s / this.tremorSamples.length).toFixed(4));
  }

  private buildSnapshot(
    frame: HandKinematicsFrame | null,
    pausedByQuality: boolean,
    cues: ExerciseCue[],
    bursts: ParticleBurstEvent[],
  ): GameSnapshot {
    const fingerHitRates: Record<FingerId, number> | null =
      this.gameId === 'finger-synth'
        ? {
            index: this.synthTotalPerFinger.index > 0 ? Math.round((this.synthHitsPerFinger.index / this.synthTotalPerFinger.index) * 100) : 0,
            middle: this.synthTotalPerFinger.middle > 0 ? Math.round((this.synthHitsPerFinger.middle / this.synthTotalPerFinger.middle) * 100) : 0,
            ring: this.synthTotalPerFinger.ring > 0 ? Math.round((this.synthHitsPerFinger.ring / this.synthTotalPerFinger.ring) * 100) : 0,
            pinky: this.synthTotalPerFinger.pinky > 0 ? Math.round((this.synthHitsPerFinger.pinky / this.synthTotalPerFinger.pinky) * 100) : 0,
          }
        : null;

    // Derive equivalent Kapandji opposition level from fingers successfully touched in Finger Synth
    let kapandjiEquivalent: number | null = null;
    if (this.gameId === 'finger-synth') {
      if (this.synthHitsPerFinger.pinky > 0) kapandjiEquivalent = 6;
      else if (this.synthHitsPerFinger.ring > 0) kapandjiEquivalent = 5;
      else if (this.synthHitsPerFinger.middle > 0) kapandjiEquivalent = 4;
      else if (this.synthHitsPerFinger.index > 0) kapandjiEquivalent = 3;
      else kapandjiEquivalent = 0;
    }

    const avgReactionMs =
      this.synthReactionsMs.length > 0
        ? Math.round(this.synthReactionsMs.reduce((a, b) => a + b, 0) / this.synthReactionsMs.length)
        : null;

    return {
      gameId: this.gameId,
      completed: this.completed,
      elapsedSec: this.elapsedSec,
      durationSec: this.durationSec,
      progress: clamp(this.elapsedSec / this.durationSec, 0, 1),
      score: this.score,
      combo: this.combo,
      maxCombo: this.maxCombo,
      multiplier: computeComboMultiplier(this.combo),
      bannerText: this.bannerText,
      pausedByQuality,
      gentleMode: this.targets.gentleMode,
      cues,
      bursts,

      stabilityZone: frame?.stability.zone ?? 'green',
      avgStabilityPct: this.avgStability(),
      avgTremorStdDev: this.avgTremor(),
      maxOpennessReached: this.maxOpennessReached,
      tamSummary: this.computeTamSummary(),
      kapandjiEquivalent,
      wehbeCycles: this.forgeCycles,
      pronationArcRangeDeg: this.aeroMaxArc >= this.aeroMinArc ? Math.round(this.aeroMaxArc - this.aeroMinArc) : 0,
      waveRmse: Number(computeRmse(this.auroraErrors).toFixed(4)),
      waveTimeInZonePct: this.auroraTotalFrames > 0 ? Math.round((this.auroraInZoneFrames / this.auroraTotalFrames) * 100) : 100,
      waveSmoothnessPct: computeSmoothnessScore(this.auroraSmoothSamples),
      maxFanReachedDeg: Math.round(this.maxFanReachedDeg),
      avgReactionMs,
      smoothDeliveries: this.smoothDeliveries,
      totalDeliveries: this.totalDeliveries,
      fingerHitRates,

      synthBpm: this.synthBpm,
      synthNotes: this.synthNotes,
      synthLaneActive: this.synthLanePrev,

      aeroGliderAngleDeg: this.aeroGliderAngleDeg,
      aeroGliderY: this.aeroGliderY,
      aeroBoostActive: this.aeroBoostActive,
      aeroPortals: this.aeroPortals,

      forgeCharge: this.forgeCharge,
      forgeShieldActive: this.forgeShieldActive,
      forgeShockwaveAge: this.forgeShockwaveAge,
      forgeEntities: this.forgeEntities,
      forgeMcpDeg: frame?.avgMcpDeg ?? 0,
      forgePipDeg: frame?.avgPipDeg ?? 0,
      forgeDipDeg: frame?.avgDipDeg ?? 0,

      bubbleCursorX: this.bubbleCursorX,
      bubbleCursorY: this.bubbleCursorY,
      bubblePinching: this.bubbleWasPinching,
      bubbleGrabbedId: this.bubbleGrabbedId,
      bubbleItems: this.bubbleItems,
      bubbleTremorWarn: this.bubbleTremorWarn,

      auroraRibbonY: this.auroraRibbonY,
      auroraWingsOpen: this.auroraWingsOpen,
      auroraWindCurrentActive: Math.floor(this.elapsedSec / 9) % 2 === 1,
      auroraStars: this.auroraStars,
    };
  }
}

// --- 5-Minute Dynamic Playlist (3 mini-games × 90 s + 2 × 15 s rests = 300 s) ---

export type PlaylistStage =
  | { kind: 'idle' }
  | { kind: 'calibration' }
  | { kind: 'game'; gameId: ExerciseId; index: number; total: number }
  | { kind: 'rest'; nextGameId: ExerciseId; remainingSec: number; index: number; total: number }
  | { kind: 'summary' };

export const DEFAULT_PLAYLIST_GAMES: readonly ExerciseId[] = [
  'finger-synth',
  'aero-wrist',
  'aurora-flow',
];

export class GuidedSessionSequence {
  public queue: readonly ExerciseId[] = DEFAULT_PLAYLIST_GAMES;
  private idx = 0;
  private stage: PlaylistStage = { kind: 'idle' };
  public sessionGroupId = `playlist-${Date.now()}`;

  public start(needsCalibration: boolean, games?: readonly ExerciseId[]): PlaylistStage {
    this.queue = games && games.length > 0 ? games : DEFAULT_PLAYLIST_GAMES;
    this.idx = 0;
    this.sessionGroupId = `playlist-${Date.now()}`;
    this.stage = needsCalibration
      ? { kind: 'calibration' }
      : { kind: 'game', gameId: this.queue[0]!, index: 0, total: this.queue.length };
    return this.stage;
  }

  public onCalibrationComplete(): PlaylistStage {
    this.idx = 0;
    this.stage = { kind: 'game', gameId: this.queue[0]!, index: 0, total: this.queue.length };
    return this.stage;
  }

  public onGameComplete(): PlaylistStage {
    const nextIdx = this.idx + 1;
    if (nextIdx >= this.queue.length) {
      this.stage = { kind: 'summary' };
      return this.stage;
    }
    this.idx = nextIdx;
    this.stage = {
      kind: 'rest',
      nextGameId: this.queue[nextIdx]!,
      remainingSec: PLAYLIST_REST_SEC,
      index: nextIdx,
      total: this.queue.length,
    };
    return this.stage;
  }

  public tickRest(dtSec: number): PlaylistStage {
    if (this.stage.kind !== 'rest') return this.stage;
    const rem = Math.max(0, this.stage.remainingSec - clamp(dtSec, 0, 0.25));
    if (rem <= 0) {
      this.stage = {
        kind: 'game',
        gameId: this.stage.nextGameId,
        index: this.stage.index,
        total: this.stage.total,
      };
    } else {
      this.stage = { ...this.stage, remainingSec: rem };
    }
    return this.stage;
  }

  public skipRest(): PlaylistStage {
    if (this.stage.kind !== 'rest') return this.stage;
    this.stage = {
      kind: 'game',
      gameId: this.stage.nextGameId,
      index: this.stage.index,
      total: this.stage.total,
    };
    return this.stage;
  }

  public reset(): void {
    this.idx = 0;
    this.stage = { kind: 'idle' };
  }
}
