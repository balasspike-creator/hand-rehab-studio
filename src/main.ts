import './style.css';
import {
  CalibrationSession,
  computeBilateralSymmetry,
  type CalibrationProfile,
} from './calibration';
import { RehabDashboard } from './dashboard';
import {
  computeMedalTier,
  EXERCISE_CATALOG,
  ExerciseEngine,
  getExerciseDefinition,
  GuidedSessionSequence,
  PLAYLIST_GAME_SEC,
  type ExerciseId,
  type GameInputOverrides,
  type GameSnapshot,
} from './exercises';
import { HandTrackingCore } from './hand-core';
import {
  buildDemoLandmarks,
  clamp,
  computeHandKinematics,
  HAND_CONNECTIONS,
  StabilityTracker,
  type FingerId,
  type HandKinematicsFrame,
  type HandSide,
  type Vec3,
  type WehbeHunterPoseId,
} from './kinematics';
import { RehabScene3D } from './scene-3d';
import { RehabSoundEngine } from './sound';
import {
  appendSessionRecord,
  loadStorageData,
  saveCalibrationProfile,
  savePreferences,
  updateCalibrationTamBaseline,
  updateSessionPostMetrics,
  type AppStorageData,
  type AppTheme,
  type SessionRecord,
} from './storage';

type TabId = 'home' | 'stage' | 'dashboard' | 'calibrate';
type StageMode = 'none' | 'calibration' | 'game' | 'rest';

class HandRehabApp {
  private storage: AppStorageData = loadStorageData();
  private selectedHand: HandSide = this.storage.preferences.selectedHand;
  private theme: AppTheme = this.storage.preferences.theme;
  private gentleMode: boolean = this.storage.preferences.gentleMode;
  private activeTab: TabId = 'home';

  private sound = new RehabSoundEngine(
    this.storage.preferences.soundEnabled,
    this.storage.preferences.voiceEnabled,
  );
  private handCore: HandTrackingCore;
  private scene3D: RehabScene3D;
  private dashboard: RehabDashboard;

  private calibrationSession = new CalibrationSession(this.selectedHand);
  private returnToPlaylistAfterCal = false;
  private playlist = new GuidedSessionSequence();
  private isPlaylistMode = false;
  private playlistTotalScore = 0;

  private stageMode: StageMode = 'none';
  private activeGameId: ExerciseId = 'finger-synth';
  private gameEngine: ExerciseEngine | null = null;
  private latestSnapshot: GameSnapshot | null = null;
  private showTelemetry = false;

  // Demo / Keyboard / Mouse state (100% playable without webcam)
  private demoEnabled = true;
  private demoTracker = new StabilityTracker(1000);
  private keysDown = new Set<string>();
  private touchLanes: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private touchAction: { charge: boolean; blast: boolean; shield: boolean } = {
    charge: false,
    blast: false,
    shield: false,
  };
  private pointerX = 0;
  private pointerY = 0;
  private pointerDown = false;
  private simOpenness = 0.55;
  private simWristArcDeg = 90;
  private simAltitudeY = 0;

  private painBefore: number | null = null;
  private stopRuleFlags: string[] = [];
  private recentSessionIds: string[] = [];
  private batchSummary: Array<{ title: string; metric: string; detail: string }> = [];

  private rafId: number | null = null;
  private lastFrameMs = performance.now();

  private readonly videoEl = document.getElementById('webcam-video') as HTMLVideoElement;
  private readonly videoPip = document.getElementById('video-pip')!;
  private readonly pipCanvas = document.getElementById('pip-overlay') as HTMLCanvasElement;
  private readonly pipCtx = this.pipCanvas.getContext('2d');
  private readonly restOverlay = document.getElementById('rest-overlay')!;

  constructor() {
    document.documentElement.setAttribute('data-theme', this.theme);

    this.handCore = new HandTrackingCore({
      videoElement: this.videoEl,
      selectedHand: this.selectedHand,
      onStatusChange: (status, msg) => {
        this.updateSourceStatus();
        if (status === 'camera_error' || status === 'model_error') {
          if (msg) this.toast(msg, 'warning');
          this.setDemoMode(true);
        } else if (status === 'running') {
          this.setDemoMode(false);
          this.toast('Câmara local ativa!', 'info');
        }
      },
    });

    this.scene3D = new RehabScene3D(document.getElementById('three-container')!, this.theme);
    this.dashboard = new RehabDashboard(document.getElementById('dashboard-root')!, {
      onDataChanged: (d) => {
        this.storage = d;
        this.refreshAllUi();
      },
      onRequestToast: (m, t) => this.toast(m, t),
      onOpenCalibration: () => this.switchTab('calibrate'),
    });

    this.renderGamesGrid();
    this.bindEvents();
    this.syncHeaderControls();
    this.refreshAllUi();
    this.startLoop();
  }

  private toast(message: string, tone: 'info' | 'success' | 'warning' = 'info'): void {
    const c = document.getElementById('toast-container');
    if (!c) return;
    const el = document.createElement('div');
    el.className = `toast ${tone === 'warning' ? 'toast-warning' : ''}`;
    el.textContent = message;
    c.appendChild(el);
    window.setTimeout(() => el.remove(), 3400);
  }

  private getActiveCalibration(): CalibrationProfile | null {
    return this.storage.calibrations[this.selectedHand];
  }

  private getContralateralTam(): Record<FingerId, number> | null {
    const other: HandSide = this.selectedHand === 'left' ? 'right' : 'left';
    return this.storage.calibrations[other]?.baselineTamByFinger ?? null;
  }

  private renderGamesGrid(): void {
    const grid = document.getElementById('games-grid');
    if (!grid) return;
    grid.innerHTML = EXERCISE_CATALOG.map(
      (g) => `
      <article class="bundle-card" data-accent="${g.accent}" data-play="${g.id}">
        <div class="bundle-top">
          <span class="bundle-focus">${g.order}. ${g.title}</span>
          <span class="tiny muted tabular">${g.durationSec}s</span>
        </div>
        <h3>${g.tagline}</h3>
        <p>${g.clinicalBasis}</p>
        <button type="button" class="btn btn-secondary small-btn">▶ Jogar</button>
      </article>
    `,
    ).join('');

    grid.querySelectorAll<HTMLElement>('[data-play]').forEach((card) => {
      card.addEventListener('click', () => {
        this.sound.unlock();
        void this.startSingleGame(card.dataset.play as ExerciseId);
      });
    });
  }

  private bindEvents(): void {
    document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((b) => {
      b.addEventListener('click', () => this.switchTab(b.dataset.tab as TabId));
    });

    document.querySelectorAll<HTMLButtonElement>('[data-hand]').forEach((b) => {
      b.addEventListener('click', () => {
        this.selectedHand = b.dataset.hand as HandSide;
        this.handCore.setSelectedHand(this.selectedHand);
        this.storage = savePreferences({ selectedHand: this.selectedHand });
        this.syncHeaderControls();
        this.refreshAllUi();
      });
    });

    document.getElementById('btn-toggle-theme')?.addEventListener('click', () => {
      this.theme = this.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', this.theme);
      this.scene3D.setTheme(this.theme);
      this.storage = savePreferences({ theme: this.theme });
      this.syncHeaderControls();
    });

    document.getElementById('btn-toggle-sound')?.addEventListener('click', () => {
      const next = !this.sound.isSoundEnabled();
      this.sound.setSoundEnabled(next);
      this.storage = savePreferences({ soundEnabled: next });
      this.syncHeaderControls();
    });

    const gentleCheck = document.getElementById('toggle-gentle-mode') as HTMLInputElement;
    gentleCheck.checked = this.gentleMode;
    gentleCheck.addEventListener('change', () => this.setGentleMode(gentleCheck.checked));

    const prePain = document.getElementById('pre-pain-input') as HTMLInputElement;
    prePain.addEventListener('input', () => {
      prePain.dataset.touched = 'true';
      const v = Number(prePain.value);
      this.painBefore = v;
      document.getElementById('pre-pain-label')!.textContent = `${v}/10`;
      if (v >= 4 && !this.gentleMode) {
        this.setGentleMode(true);
        this.toast('Dor ≥ 4/10: Modo Suave ativado (70% ROM, sem punho fechado).', 'warning');
      }
    });

    document.querySelectorAll<HTMLInputElement>('[data-stop-flag]').forEach((c) => {
      c.addEventListener('change', () => {
        this.stopRuleFlags = Array.from(
          document.querySelectorAll<HTMLInputElement>('[data-stop-flag]:checked'),
        ).map((x) => x.dataset.stopFlag!);
        if (this.stopRuleFlags.length > 0 && !this.gentleMode) {
          this.setGentleMode(true);
        }
      });
    });

    document.getElementById('btn-start-playlist')?.addEventListener('click', () => {
      this.sound.unlock();
      void this.startPlaylist();
    });
    document.getElementById('btn-start-camera')?.addEventListener('click', () => {
      this.sound.unlock();
      void this.handCore.start();
    });
    document.getElementById('btn-toggle-demo')?.addEventListener('click', () => {
      this.sound.unlock();
      this.setDemoMode(!this.demoEnabled);
    });

    document.getElementById('btn-telemetry-toggle')?.addEventListener('click', () => {
      this.showTelemetry = !this.showTelemetry;
      document.getElementById('telemetry-popover')!.classList.toggle('hidden', !this.showTelemetry);
    });
    document.getElementById('btn-discomfort-pause')?.addEventListener('click', () => {
      this.triggerDiscomfortPause();
    });
    document.getElementById('btn-skip-rest')?.addEventListener('click', () => {
      const next = this.playlist.skipRest();
      if (next.kind === 'game') this.enterGameStage(next.gameId, true);
    });

    document.getElementById('btn-run-calibration')?.addEventListener('click', () => {
      this.sound.unlock();
      this.stageMode = 'calibration';
      this.returnToPlaylistAfterCal = false;
      this.calibrationSession.start(this.selectedHand);
      this.switchTab('calibrate');
    });
    document.getElementById('btn-cal-other-hand')?.addEventListener('click', () => {
      this.sound.unlock();
      this.selectedHand = this.selectedHand === 'left' ? 'right' : 'left';
      this.handCore.setSelectedHand(this.selectedHand);
      this.syncHeaderControls();
      this.stageMode = 'calibration';
      this.returnToPlaylistAfterCal = false;
      this.calibrationSession.start(this.selectedHand);
      this.switchTab('calibrate');
    });

    // Keyboard controls for instant camera-free play
    window.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
        if (this.activeTab === 'stage') e.preventDefault();
      }
      this.keysDown.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keysDown.delete(e.code));

    // Pointer / Mouse / Touch directly on 3D stage (Bubble Rescue grab & drag!)
    const area = document.getElementById('game-stage-area')!;
    const updatePointer = (clientX: number, clientY: number): void => {
      const r = area.getBoundingClientRect();
      this.pointerX = clamp(((clientX - r.left) / r.width) * 2 - 1, -0.95, 0.95);
      this.pointerY = clamp(-(((clientY - r.top) / r.height) * 2 - 1), -0.8, 0.8);
    };
    area.addEventListener('pointermove', (e) => updatePointer(e.clientX, e.clientY));
    area.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      updatePointer(e.clientX, e.clientY);
      this.pointerDown = true;
      this.sound.unlock();
    });
    window.addEventListener('pointerup', () => {
      this.pointerDown = false;
    });

    // Touch / mouse lane pads for Finger Synth
    document.querySelectorAll<HTMLButtonElement>('[data-touch-lane]').forEach((btn) => {
      const idx = Number(btn.dataset.touchLane);
      const setState = (on: boolean): void => {
        this.touchLanes[idx] = on;
        this.sound.unlock();
      };
      btn.addEventListener('pointerdown', () => setState(true));
      btn.addEventListener('pointerup', () => setState(false));
      btn.addEventListener('pointerleave', () => setState(false));
    });

    // Touch pads for Pulse Forge
    document.querySelectorAll<HTMLButtonElement>('[data-touch-action]').forEach((btn) => {
      const act = btn.dataset.touchAction as 'charge' | 'blast' | 'shield';
      const setState = (on: boolean): void => {
        this.touchAction[act] = on;
        this.sound.unlock();
      };
      btn.addEventListener('pointerdown', () => setState(true));
      btn.addEventListener('pointerup', () => setState(false));
      btn.addEventListener('pointerleave', () => setState(false));
    });

    // Modals
    this.bindOptionalSlider('disc-pain-input', 'disc-pain-val');
    this.bindOptionalSlider('post-pain-input', 'post-pain-val');
    document.getElementById('btn-disc-save')?.addEventListener('click', () => this.finalizeDiscomfort(false));
    document.getElementById('btn-disc-report')?.addEventListener('click', () => this.finalizeDiscomfort(true));
    document.getElementById('btn-summary-home')?.addEventListener('click', () => this.finalizeSummary(false));
    document.getElementById('btn-summary-report')?.addEventListener('click', () => this.finalizeSummary(true));
  }

  private bindOptionalSlider(inputId: string, labelId: string): void {
    const input = document.getElementById(inputId) as HTMLInputElement | null;
    const label = document.getElementById(labelId);
    input?.addEventListener('input', () => {
      input.dataset.touched = 'true';
      if (label) label.textContent = `${input.value}/10`;
    });
  }

  private readOptionalSlider(inputId: string): number | null {
    const input = document.getElementById(inputId) as HTMLInputElement | null;
    return input?.dataset.touched === 'true' ? Number(input.value) : null;
  }

  private setGentleMode(enabled: boolean): void {
    this.gentleMode = enabled;
    (document.getElementById('toggle-gentle-mode') as HTMLInputElement).checked = enabled;
    document.getElementById('gentle-auto-note')?.classList.toggle('hidden', !enabled);
    this.storage = savePreferences({ gentleMode: enabled });
  }

  private setDemoMode(enabled: boolean): void {
    this.demoEnabled = enabled;
    if (enabled) {
      this.handCore.stop();
      this.demoTracker.reset();
    }
    this.videoPip.classList.toggle('hidden', enabled || this.handCore.getSnapshot().status !== 'running');
    document.getElementById('btn-toggle-demo')!.textContent = enabled ? 'Teclado/Rato ON' : 'Modo Teclado / Rato';
    this.updateSourceStatus();
  }

  private syncHeaderControls(): void {
    document.querySelectorAll<HTMLButtonElement>('[data-hand]').forEach((b) => {
      b.classList.toggle('active', b.dataset.hand === this.selectedHand);
    });
    document.getElementById('btn-toggle-theme')!.textContent = this.theme === 'dark' ? 'Claro' : 'Obsidian';
    const sb = document.getElementById('btn-toggle-sound')!;
    sb.classList.toggle('active', this.sound.isSoundEnabled());
    sb.setAttribute('aria-pressed', String(this.sound.isSoundEnabled()));
    document.getElementById('gentle-auto-note')?.classList.toggle('hidden', !this.gentleMode);
  }

  private switchTab(tab: TabId): void {
    this.activeTab = tab;
    document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    document.querySelectorAll<HTMLElement>('.view').forEach((v) => {
      v.classList.toggle('active', v.id === `view-${tab}`);
    });
    if (tab === 'dashboard') this.dashboard.render(this.storage);
    if (tab === 'calibrate') this.refreshCalibrationView();
    if (tab === 'stage' && this.stageMode === 'none') {
      void this.startSingleGame(this.activeGameId);
    }
  }

  private updateSourceStatus(): void {
    const snap = this.handCore.getSnapshot();
    const el = document.getElementById('home-source-status');
    if (!el) return;
    if (snap.status === 'running') el.textContent = `Câmara local · ${snap.delegate ?? 'OK'}`;
    else el.textContent = 'Pronto · Câmara ou Teclado/Rato';
  }

  private refreshCalibrationView(): void {
    const renderCard = (side: HandSide, elId: string): void => {
      const el = document.getElementById(elId);
      if (!el) return;
      const cal = this.storage.calibrations[side];
      const title = side === 'left' ? 'Mão Esquerda' : 'Mão Direita';
      el.innerHTML = cal
        ? `<h3>${title}${side === this.selectedHand ? ' · Ativa' : ''}</h3>
           <p>ROM útil: <strong class="tabular">${Math.round(cal.rangeWidth * 100)}%</strong></p>
           <p>TAM base: <strong class="tabular">${cal.baselineTamDeg ? `${Math.round(cal.baselineTamDeg)}°` : '—'}</strong></p>`
        : `<h3>${title}${side === this.selectedHand ? ' · Ativa' : ''}</h3><p class="muted">Ainda não calibrada.</p>`;
    };
    renderCard('left', 'cal-card-left');
    renderCard('right', 'cal-card-right');
    const sym = computeBilateralSymmetry(this.storage.calibrations.left, this.storage.calibrations.right);
    const symEl = document.getElementById('cal-symmetry-summary');
    if (symEl) {
      symEl.innerHTML = sym
        ? `<h3>Simetria Bilateral</h3><p><strong class="tabular accent-mint" style="font-size:1.3rem">${sym.indexPct}%</strong></p>`
        : `<h3>Simetria Bilateral</h3><p class="muted">Calibra ambas as mãos para comparar.</p>`;
    }
  }

  private refreshAllUi(): void {
    const cal = this.getActiveCalibration();
    document.getElementById('home-cal-status')!.textContent = cal
      ? `Calibrada (${Math.round(cal.rangeWidth * 100)}% ROM)`
      : 'Calibração opcional';
    document.getElementById('home-pb-badge')!.textContent = `Recorde: ${this.storage.preferences.personalBestPlaylist ?? 0} pts`;
    this.updateSourceStatus();
    this.refreshCalibrationView();
    if (this.activeTab === 'dashboard') this.dashboard.render(this.storage);
  }

  private async startPlaylist(): Promise<void> {
    this.isPlaylistMode = true;
    this.playlistTotalScore = 0;
    this.recentSessionIds = [];
    this.batchSummary = [];
    this.playlist = new GuidedSessionSequence();
    const stage = this.playlist.start(false);
    if (stage.kind === 'game') this.enterGameStage(stage.gameId, true);
  }

  private async startSingleGame(id: ExerciseId): Promise<void> {
    this.isPlaylistMode = false;
    this.playlistTotalScore = 0;
    this.recentSessionIds = [];
    this.batchSummary = [];
    this.enterGameStage(id, false);
  }

  private enterGameStage(id: ExerciseId, playlistMode: boolean): void {
    const def = getExerciseDefinition(id);
    this.activeGameId = id;
    this.stageMode = 'game';
    this.gameEngine = new ExerciseEngine(id, this.getActiveCalibration(), {
      gentleMode: this.gentleMode,
      durationSec: playlistMode ? PLAYLIST_GAME_SEC : def.durationSec,
      referenceTamByFinger: this.getContralateralTam(),
    });
    this.latestSnapshot = null;
    this.handCore.setAllowProfileView(def.allowProfileView);
    this.handCore.resetStability();
    this.demoTracker.reset();

    document.getElementById('hud-controls-hint')!.textContent = def.controlsHint;
    document.getElementById('telemetry-basis')!.textContent = def.clinicalBasis;
    document.getElementById('touch-lane-pads')!.classList.toggle('hidden', id !== 'finger-synth');
    document.getElementById('forge-touch-pads')!.classList.toggle('hidden', id !== 'pulse-forge');
    this.restOverlay.classList.add('hidden');
    this.videoPip.classList.toggle('hidden', this.demoEnabled || this.handCore.getSnapshot().status !== 'running');
    this.switchTab('stage');
    void this.handCore.setWakeLockEnabled(true);
  }

  private saveRecord(snap: GameSnapshot, discomfortPaused: boolean, note = '', extraFlags: string[] = []): SessionRecord {
    const def = getExerciseDefinition(snap.gameId);
    const cal = this.getActiveCalibration();
    const sym = computeBilateralSymmetry(this.storage.calibrations.left, this.storage.calibrations.right);

    let tamByFingerNums: Record<FingerId, number> | null = null;
    if (snap.tamSummary && snap.tamSummary.avgTamDeg > 20) {
      tamByFingerNums = {
        index: snap.tamSummary.byFinger.index.tamDeg,
        middle: snap.tamSummary.byFinger.middle.tamDeg,
        ring: snap.tamSummary.byFinger.ring.tamDeg,
        pinky: snap.tamSummary.byFinger.pinky.tamDeg,
      };
      this.storage = updateCalibrationTamBaseline(
        this.selectedHand,
        snap.tamSummary.avgTamDeg,
        tamByFingerNums,
      );
    }

    const medal = computeMedalTier(snap.score);
    const record: SessionRecord = {
      id: `game-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      dateIso: new Date().toISOString(),
      exerciseId: snap.gameId,
      exerciseName: def.title,
      hand: this.selectedHand,
      calibratedAmplitudePct: Math.round((cal?.rangeWidth ?? 0.64) * 100),
      maxOpennessPct: Math.round(snap.maxOpennessReached * 100),
      repsCompleted: Math.max(1, snap.wehbeCycles || snap.totalDeliveries || snap.combo || 1),
      repsTarget: 1,
      avgStabilityPct: snap.avgStabilityPct,
      avgTremorStdDev: snap.avgTremorStdDev,
      score: snap.score,
      durationSec: Math.round(snap.elapsedSec),
      painBefore: this.painBefore,
      stiffnessBefore: null,
      painAfter: null,
      stiffnessAfter: null,
      discomfortPaused,
      discomfortNote: note,
      symmetryPct: sym?.indexPct ?? null,
      sessionGroupId: this.isPlaylistMode ? this.playlist.sessionGroupId : null,
      gentleModeUsed: this.gentleMode,
      stopRuleFlags: [...new Set([...this.stopRuleFlags, ...extraFlags])],
      kapandjiScore: snap.kapandjiEquivalent,
      tamAvgDeg: snap.tamSummary?.avgTamDeg ?? null,
      tamBilateralPct: snap.tamSummary?.avgPctOfReference ?? null,
      tamByFinger: tamByFingerNums,
      lowestMobilityFinger: snap.tamSummary?.lowestMobilityFinger ?? null,
      wehbeCompletionPct: snap.gameId === 'pulse-forge' ? Math.min(100, snap.wehbeCycles * 20) : null,
      wehbePosesCompleted: snap.gameId === 'pulse-forge' ? snap.wehbeCycles : null,
      rmse: snap.gameId === 'aurora-flow' ? snap.waveRmse : null,
      timeInZonePct: snap.gameId === 'aurora-flow' ? snap.waveTimeInZonePct : null,
      smoothnessPct: snap.gameId === 'aurora-flow' ? snap.waveSmoothnessPct : null,
      fanMaxDeg: snap.gameId === 'aurora-flow' ? snap.maxFanReachedDeg : null,
      pronationArcDeg: snap.gameId === 'aero-wrist' ? snap.pronationArcRangeDeg : null,
      maxCombo: snap.maxCombo,
      medal,
    };

    this.storage = appendSessionRecord(record);
    this.recentSessionIds.push(record.id);
    this.batchSummary.push({
      title: def.title,
      metric: `${snap.score} pts`,
      detail: snap.tamSummary
        ? `TAM ${Math.round(snap.tamSummary.avgTamDeg)}° · Combo ${snap.maxCombo}`
        : `Combo máx. ${snap.maxCombo} · Estab. ${snap.avgStabilityPct}%`,
    });
    return record;
  }

  private triggerDiscomfortPause(): void {
    this.sound.playGentlePause();
    document.getElementById('modal-discomfort')!.classList.remove('hidden');
  }

  private finalizeDiscomfort(openReport: boolean): void {
    const discPain = this.readOptionalSlider('disc-pain-input');
    const note = (document.getElementById('disc-note-input') as HTMLInputElement).value.trim();
    const extraFlags = Array.from(
      document.querySelectorAll<HTMLInputElement>('[data-disc-flag]:checked'),
    ).map((c) => c.dataset.discFlag!);
    if (discPain !== null && discPain >= 4) this.setGentleMode(true);
    if (this.latestSnapshot) {
      const rec = this.saveRecord(this.latestSnapshot, true, note, extraFlags);
      if (discPain !== null) this.storage = updateSessionPostMetrics([rec.id], discPain, null);
    }
    document.getElementById('modal-discomfort')!.classList.add('hidden');
    this.stageMode = 'none';
    this.gameEngine = null;
    this.switchTab(openReport ? 'dashboard' : 'home');
  }

  private openSummary(totalScore: number): void {
    const medal = computeMedalTier(totalScore);
    const prevBest = this.storage.preferences.personalBestPlaylist ?? 0;
    const isNewRecord = this.isPlaylistMode && totalScore > prevBest;
    if (isNewRecord) {
      this.storage = savePreferences({ personalBestPlaylist: totalScore });
    }
    document.getElementById('summary-medal')!.textContent = medal;
    document.getElementById('summary-title')!.textContent = isNewRecord
      ? 'Novo Recorde Pessoal!'
      : this.isPlaylistMode
        ? 'Treino Dinâmico Concluído!'
        : `${getExerciseDefinition(this.activeGameId).title} Concluído!`;
    document.getElementById('summary-score-line')!.textContent = `${totalScore} pontos · Medalha ${medal}`;
    document.getElementById('summary-metrics-grid')!.innerHTML = this.batchSummary
      .map((m) => `<div class="summary-stat"><span>${m.title}</span><strong class="tabular">${m.metric}</strong><span class="tiny">${m.detail}</span></div>`)
      .join('');
    document.getElementById('modal-summary')!.classList.remove('hidden');
  }

  private finalizeSummary(openReport: boolean): void {
    const postPain = this.readOptionalSlider('post-pain-input');
    if (postPain !== null) this.storage = updateSessionPostMetrics(this.recentSessionIds, postPain, null);
    document.getElementById('modal-summary')!.classList.add('hidden');
    this.stageMode = 'none';
    this.gameEngine = null;
    this.isPlaylistMode = false;
    this.refreshAllUi();
    this.switchTab(openReport ? 'dashboard' : 'home');
  }

  private buildDemoAndOverrides(dtSec: number, nowMs: number): {
    frame: HandKinematicsFrame;
    worldLandmarks3D: Vec3[];
    overrides: GameInputOverrides;
  } {
    // Keyboard movement updates smooth virtual hand kinematics
    if (this.keysDown.has('ArrowLeft') || this.keysDown.has('KeyA')) {
      this.simWristArcDeg = clamp(this.simWristArcDeg - 150 * dtSec, 0, 180);
    }
    if (this.keysDown.has('ArrowRight') || this.keysDown.has('KeyD')) {
      this.simWristArcDeg = clamp(this.simWristArcDeg + 150 * dtSec, 0, 180);
    }
    if (this.keysDown.has('ArrowUp') || this.keysDown.has('KeyW')) {
      this.simOpenness = clamp(this.simOpenness + 1.8 * dtSec, 0, 1);
      this.simAltitudeY = clamp(this.simAltitudeY + 1.4 * dtSec, -0.7, 0.7);
    } else if (this.keysDown.has('ArrowDown') || this.keysDown.has('KeyS')) {
      this.simOpenness = clamp(this.simOpenness - 1.8 * dtSec, 0, 1);
      this.simAltitudeY = clamp(this.simAltitudeY - 1.4 * dtSec, -0.7, 0.7);
    }

    const charging = this.keysDown.has('ArrowDown') || this.keysDown.has('KeyS') || this.touchAction.charge;
    const blasting = this.keysDown.has('Space') || this.keysDown.has('ArrowUp') || this.touchAction.blast;
    const shield = this.keysDown.has('KeyM') || this.touchAction.shield;

    let wehbePose: WehbeHunterPoseId | null = null;
    if (this.activeGameId === 'pulse-forge') {
      if (shield) wehbePose = 'tabletop';
      else if (charging) wehbePose = 'hook';
      else if (blasting) wehbePose = 'straight';
    }

    const { landmarks2D, worldLandmarks3D } = buildDemoLandmarks({
      handSide: this.selectedHand,
      openness: blasting ? 0.96 : charging ? 0.14 : this.simOpenness,
      wehbePose,
      fanAmount: this.keysDown.has('Space') ? 0.98 : 0.25,
      wristArcDeg: this.simWristArcDeg,
      timeMs: nowMs,
      aspect: 4 / 3,
    });

    const frame = computeHandKinematics({
      landmarks2D,
      worldLandmarks3D,
      aspect: 4 / 3,
      timestampMs: nowMs,
      selectedHand: this.selectedHand,
      detectedHandedness: this.selectedHand,
      confidence: 0.99,
      tracker: this.demoTracker,
      allowProfileView: this.activeGameId === 'aero-wrist',
    });

    const overrides: GameInputOverrides = {
      laneTriggers: [
        this.keysDown.has('Digit1') || this.touchLanes[0],
        this.keysDown.has('Digit2') || this.touchLanes[1],
        this.keysDown.has('Digit3') || this.touchLanes[2],
        this.keysDown.has('Digit4') || this.touchLanes[3],
      ],
      cursorX: this.pointerX,
      cursorY: this.pointerY,
      palmY: this.simAltitudeY,
      pointerPinch: this.pointerDown || this.keysDown.has('Space'),
      shieldKey: shield,
      actionKey: this.keysDown.has('Space') || blasting,
    };

    return { frame, worldLandmarks3D, overrides };
  }

  private drawPipOverlay(landmarks: readonly Vec3[] | null): void {
    const ctx = this.pipCtx;
    if (!ctx || this.demoEnabled) return;
    if (this.pipCanvas.width !== 92 || this.pipCanvas.height !== 92) {
      this.pipCanvas.width = 92;
      this.pipCanvas.height = 92;
    }
    ctx.clearRect(0, 0, 92, 92);
    if (!landmarks || landmarks.length !== 21) return;
    ctx.strokeStyle = 'rgba(45, 212, 191, 0.9)';
    ctx.lineWidth = 1.8;
    for (const [a, b] of HAND_CONNECTIONS) {
      ctx.beginPath();
      ctx.moveTo(landmarks[a]!.x * 92, landmarks[a]!.y * 92);
      ctx.lineTo(landmarks[b]!.x * 92, landmarks[b]!.y * 92);
      ctx.stroke();
    }
  }

  private updateTelemetry(snap: GameSnapshot): void {
    if (!this.showTelemetry) return;
    const grid = document.getElementById('telemetry-content')!;
    grid.innerHTML = `
      <div class="telemetry-item"><span>TAM Médio (ASSH)</span><strong class="tabular">${snap.tamSummary ? `${Math.round(snap.tamSummary.avgTamDeg)}°` : '—'}</strong></div>
      <div class="telemetry-item"><span>Estabilidade</span><strong class="tabular">${snap.avgStabilityPct}%</strong></div>
      <div class="telemetry-item"><span>MCP / PIP / DIP</span><strong class="tabular">${Math.round(snap.forgeMcpDeg)}°/${Math.round(snap.forgePipDeg)}°/${Math.round(snap.forgeDipDeg)}°</strong></div>
      <div class="telemetry-item"><span>Pronação / Leque</span><strong class="tabular">${snap.pronationArcRangeDeg}° / ${snap.maxFanReachedDeg}°</strong></div>
      <div class="telemetry-item"><span>RMSE Aurora</span><strong class="tabular">${(snap.waveRmse * 100).toFixed(1)}%</strong></div>
      <div class="telemetry-item"><span>BPM / Mão Seda</span><strong class="tabular">${snap.synthBpm} / ${snap.smoothDeliveries}</strong></div>
    `;
  }

  private startLoop(): void {
    const tick = (nowMs: number): void => {
      const dtSec = Math.min((nowMs - this.lastFrameMs) / 1000, 0.08);
      this.lastFrameMs = nowMs;
      const timeSec = nowMs / 1000;

      let frame: HandKinematicsFrame | null = null;
      let worldLandmarks3D: Vec3[] | null = null;
      let overrides: GameInputOverrides = {};

      if (this.demoEnabled) {
        const d = this.buildDemoAndOverrides(dtSec, nowMs);
        frame = d.frame;
        worldLandmarks3D = d.worldLandmarks3D;
        overrides = d.overrides;
      } else {
        const s = this.handCore.getSnapshot();
        frame = s.frame;
        worldLandmarks3D = s.worldLandmarks3D;
        this.drawPipOverlay(s.landmarks2D);
        // Allow keyboard/mouse fallback even alongside live webcam
        if (this.pointerDown) overrides.pointerPinch = true;
      }

      if (this.stageMode === 'calibration') {
        const step = this.calibrationSession.step(dtSec, frame);
        const arc = document.getElementById('cal-ui-arc') as unknown as SVGCircleElement;
        arc.style.strokeDashoffset = `${(1 - step.progress) * 477.52}`;
        document.getElementById('cal-ui-timer')!.textContent = `${Math.max(0, 10 - step.elapsedSec).toFixed(1)} s`;
        document.getElementById('cal-ui-phase')!.textContent = step.phase === 'complete' ? 'Concluída' : step.phase;
        document.getElementById('cal-ui-desc')!.textContent = step.instruction;

        if (step.phase === 'complete' && step.profile) {
          this.storage = saveCalibrationProfile(step.profile);
          this.sound.playCalibrationBell();
          this.toast('Calibração concluída!', 'success');
          if (this.returnToPlaylistAfterCal) {
            this.returnToPlaylistAfterCal = false;
            const n = this.playlist.onCalibrationComplete();
            if (n.kind === 'game') this.enterGameStage(n.gameId, true);
          } else {
            this.stageMode = 'none';
            this.refreshAllUi();
          }
        }
      } else if (this.stageMode === 'game' && this.gameEngine) {
        const snap = this.gameEngine.step(dtSec, frame, overrides);
        this.latestSnapshot = snap;
        this.sound.handleCues(snap.cues);

        document.getElementById('hud-score')!.textContent = String(snap.score);
        const comboPill = document.getElementById('hud-combo-pill')!;
        comboPill.classList.toggle('hidden', snap.combo < 3);
        document.getElementById('hud-combo-val')!.textContent = `×${snap.multiplier}`;

        const remSec = Math.max(0, Math.ceil(snap.durationSec - snap.elapsedSec));
        document.getElementById('hud-title-time')!.textContent = `${getExerciseDefinition(snap.gameId).title} · ${remSec}s`;
        document.getElementById('hud-time-bar')!.style.width = `${Math.round(snap.progress * 100)}%`;

        const pop = document.getElementById('game-pop-banner')!;
        if (snap.bannerText) {
          pop.textContent = snap.bannerText;
          pop.classList.remove('hidden');
        } else {
          pop.classList.add('hidden');
        }

        this.updateTelemetry(snap);

        if (snap.completed) {
          this.saveRecord(snap, false);
          this.playlistTotalScore += snap.score;
          this.gameEngine = null;
          if (this.isPlaylistMode) {
            const next = this.playlist.onGameComplete();
            if (next.kind === 'rest') {
              this.stageMode = 'rest';
              this.restOverlay.classList.remove('hidden');
              document.getElementById('rest-next-label')!.textContent = `A seguir: ${getExerciseDefinition(next.nextGameId).title}`;
            } else if (next.kind === 'summary') {
              this.openSummary(this.playlistTotalScore);
            }
          } else {
            this.openSummary(snap.score);
          }
        }
      } else if (this.stageMode === 'rest') {
        const st = this.playlist.tickRest(dtSec);
        if (st.kind === 'rest') {
          document.getElementById('rest-countdown')!.textContent = `${Math.ceil(st.remainingSec)} s`;
        } else if (st.kind === 'game') {
          this.restOverlay.classList.add('hidden');
          this.enterGameStage(st.gameId, true);
        }
      }

      if (this.activeTab === 'stage') {
        this.scene3D.update({
          mode: this.stageMode === 'rest' ? 'rest' : 'game',
          gameId: this.activeGameId,
          handSide: this.selectedHand,
          worldLandmarks3D,
          kinematics: frame,
          snapshot: this.latestSnapshot,
          dtSec,
          timeSec,
        });
      }

      this.rafId = window.requestAnimationFrame(tick);
    };

    this.rafId = window.requestAnimationFrame(tick);
  }

  public dispose(): void {
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
    this.handCore.dispose();
    this.scene3D.dispose();
  }
}

const app = new HandRehabApp();
window.addEventListener('beforeunload', () => app.dispose());
