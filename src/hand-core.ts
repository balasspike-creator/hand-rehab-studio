/**
 * Local webcam + MediaPipe HandLandmarker core.
 * - Front camera (480x360, fallback { video: true })
 * - CDN WASM + local public/mediapipe/wasm/ fallback
 * - GPU -> CPU delegate fallback
 * - Decoupled ~27 FPS inference loop independent from 60 FPS rendering
 * - Screen Wake Lock API during active sessions
 * - 100% local processing (zero image uploads)
 */

import { FilesetResolver, HandLandmarker, type HandLandmarkerResult } from '@mediapipe/tasks-vision';
import {
  computeHandKinematics,
  evaluateTrackingQuality,
  StabilityTracker,
  type HandKinematicsFrame,
  type HandSide,
  type Vec3,
} from './kinematics';
import { HandLandmarksFilter } from './one-euro-filter';

export const MEDIAPIPE_VERSION = '1.4.0';
const CDN_WASM_PATH = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const MODEL_CDN_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const LOCAL_MODEL_URL = './mediapipe/hand_landmarker.task';
const TARGET_DETECT_INTERVAL_MS = 37; // ~27 FPS decoupled from 60 FPS render

export type HandTrackerStatus =
  | 'idle'
  | 'loading_model'
  | 'starting_camera'
  | 'running'
  | 'camera_error'
  | 'model_error';

export interface TrackingSnapshot {
  status: HandTrackerStatus;
  errorMessage: string | null;
  delegate: 'GPU' | 'CPU' | null;
  wasmSource: 'CDN' | 'local' | null;
  detectFps: number;
  wakeLockActive: boolean;
  /** Filtered 2D landmarks in normalized [0..1] unmirrored video coordinates. */
  landmarks2D: Vec3[] | null;
  /** Filtered 3D world landmarks (meters, wrist-centered). */
  worldLandmarks3D: Vec3[] | null;
  /** Pure kinematics frame including Quality Guardian & stability metrics. */
  frame: HandKinematicsFrame | null;
  /** True when tracking has a live hand detected right now. */
  hasHand: boolean;
}

export interface HandCoreOptions {
  videoElement: HTMLVideoElement;
  selectedHand?: HandSide;
  onStatusChange?: (status: HandTrackerStatus, message?: string) => void;
}

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

function normalizeHandednessLabel(categoryName: string | undefined): HandSide | null {
  if (!categoryName) return null;
  const lower = categoryName.toLowerCase();
  if (lower === 'left') return 'left';
  if (lower === 'right') return 'right';
  return null;
}

export class HandTrackingCore {
  private readonly video: HTMLVideoElement;
  private readonly filter = new HandLandmarksFilter({ minCutoff: 0.85, beta: 1.6 });
  private readonly stabilityTracker = new StabilityTracker(1000);
  private readonly onStatusChange?: (status: HandTrackerStatus, message?: string) => void;

  private landmarker: HandLandmarker | null = null;
  private stream: MediaStream | null = null;
  private timerId: number | null = null;
  private isDetecting = false;
  private running = false;

  private selectedHand: HandSide;
  private allowProfileView = false;
  private wrongHandStreak = 0;

  private status: HandTrackerStatus = 'idle';
  private errorMessage: string | null = null;
  private delegate: 'GPU' | 'CPU' | null = null;
  private wasmSource: 'CDN' | 'local' | null = null;
  private lastVideoTime = -1;

  private latestLandmarks2D: Vec3[] | null = null;
  private latestWorldLandmarks3D: Vec3[] | null = null;
  private latestFrame: HandKinematicsFrame | null = null;
  private lastHandSeenMs = 0;

  private fpsTimestamps: number[] = [];
  private detectFps = 0;

  private wakeLockSentinel: WakeLockSentinelLike | null = null;
  private wantWakeLock = false;
  private readonly boundVisibilityHandler: () => void;

  constructor(options: HandCoreOptions) {
    this.video = options.videoElement;
    this.selectedHand = options.selectedHand ?? 'right';
    this.onStatusChange = options.onStatusChange;

    this.boundVisibilityHandler = () => {
      if (document.visibilityState === 'visible' && this.wantWakeLock) {
        void this.requestWakeLock();
      }
    };
    document.addEventListener('visibilitychange', this.boundVisibilityHandler);
  }

  public setSelectedHand(hand: HandSide): void {
    if (this.selectedHand !== hand) {
      this.selectedHand = hand;
      this.wrongHandStreak = 0;
      this.stabilityTracker.reset();
    }
  }

  public setAllowProfileView(allow: boolean): void {
    this.allowProfileView = allow;
  }

  public resetStability(): void {
    this.stabilityTracker.reset();
  }

  public getSnapshot(): TrackingSnapshot {
    const stale =
      this.latestFrame !== null && performance.now() - this.lastHandSeenMs > 450;
    return {
      status: this.status,
      errorMessage: this.errorMessage,
      delegate: this.delegate,
      wasmSource: this.wasmSource,
      detectFps: this.detectFps,
      wakeLockActive: this.wakeLockSentinel !== null && !this.wakeLockSentinel.released,
      landmarks2D: stale ? null : this.latestLandmarks2D,
      worldLandmarks3D: stale ? null : this.latestWorldLandmarks3D,
      frame: stale ? null : this.latestFrame,
      hasHand: !stale && this.latestFrame !== null,
    };
  }

  public async setWakeLockEnabled(enabled: boolean): Promise<boolean> {
    this.wantWakeLock = enabled;
    if (enabled) {
      return this.requestWakeLock();
    }
    await this.releaseWakeLock();
    return false;
  }

  private async requestWakeLock(): Promise<boolean> {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      };
      if (!nav.wakeLock) return false;
      if (this.wakeLockSentinel && !this.wakeLockSentinel.released) return true;
      const sentinel = await nav.wakeLock.request('screen');
      sentinel.addEventListener?.('release', () => {
        if (this.wakeLockSentinel === sentinel) {
          this.wakeLockSentinel = null;
        }
      });
      this.wakeLockSentinel = sentinel;
      return true;
    } catch {
      return false;
    }
  }

  private async releaseWakeLock(): Promise<void> {
    const current = this.wakeLockSentinel;
    this.wakeLockSentinel = null;
    if (current && !current.released) {
      try {
        await current.release();
      } catch {
        // Ignore release errors when tab is already inactive.
      }
    }
  }

  private setStatus(status: HandTrackerStatus, message: string | null = null): void {
    this.status = status;
    this.errorMessage = message;
    this.onStatusChange?.(status, message ?? undefined);
  }

  private async initLandmarker(): Promise<void> {
    if (this.landmarker) return;
    this.setStatus('loading_model', 'A carregar modelo local de rastreio da mão...');

    const localWasmPath = new URL('./mediapipe/wasm', window.location.href).href.replace(/\/$/, '');
    let vision: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;

    try {
      vision = await FilesetResolver.forVisionTasks(CDN_WASM_PATH);
      this.wasmSource = 'CDN';
    } catch {
      vision = await FilesetResolver.forVisionTasks(localWasmPath);
      this.wasmSource = 'local';
    }

    const modelCandidates = [MODEL_CDN_URL, LOCAL_MODEL_URL];
    const delegates: Array<'GPU' | 'CPU'> = ['GPU', 'CPU'];

    let lastError: unknown = null;
    for (const modelAssetPath of modelCandidates) {
      for (const delegate of delegates) {
        try {
          this.landmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath,
              delegate,
            },
            runningMode: 'VIDEO',
            numHands: 1,
            minHandDetectionConfidence: 0.55,
            minHandPresenceConfidence: 0.55,
            minTrackingConfidence: 0.5,
          });
          this.delegate = delegate;
          return;
        } catch (err) {
          lastError = err;
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('Não foi possível inicializar o HandLandmarker.');
  }

  private async startCamera(): Promise<void> {
    this.setStatus('starting_camera', 'A ativar câmara frontal local...');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Este navegador não suporta acesso à câmara (WebRTC). Usa o Modo Demonstração.');
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 480 },
          height: { ideal: 360 },
          frameRate: { ideal: 30, max: 30 },
        },
        audio: false,
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
    }

    this.stream = stream;
    this.video.srcObject = stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();
  }

  public async start(): Promise<boolean> {
    if (this.running) return true;

    try {
      await this.initLandmarker();
    } catch (err) {
      const msg =
        err instanceof Error
          ? `Modelo de deteção indisponível: ${err.message}. Podes usar o Modo Demonstração.`
          : 'Modelo de deteção indisponível. Podes usar o Modo Demonstração.';
      this.setStatus('model_error', msg);
      return false;
    }

    try {
      await this.startCamera();
    } catch (err) {
      const msg =
        err instanceof Error
          ? `Câmara indisponível (${err.message}). Podes ativar o Modo Demonstração com controlos simulados.`
          : 'Câmara indisponível. Ativa o Modo Demonstração para experimentar.';
      this.setStatus('camera_error', msg);
      return false;
    }

    this.running = true;
    this.lastVideoTime = -1;
    this.wrongHandStreak = 0;
    this.filter.reset();
    this.stabilityTracker.reset();
    this.setStatus('running', null);
    void this.setWakeLockEnabled(true);

    this.scheduleLoop();
    return true;
  }

  private scheduleLoop(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
    }
    this.timerId = window.setInterval(() => {
      if (!this.running || this.isDetecting) return;
      this.detectStep();
    }, TARGET_DETECT_INTERVAL_MS);
  }

  private detectStep(): void {
    if (!this.landmarker || this.video.readyState < 2) return;
    if (this.video.currentTime === this.lastVideoTime) return;

    this.isDetecting = true;
    try {
      this.lastVideoTime = this.video.currentTime;
      const nowMs = performance.now();
      const result: HandLandmarkerResult = this.landmarker.detectForVideo(this.video, nowMs);

      this.fpsTimestamps.push(nowMs);
      while (this.fpsTimestamps.length > 0 && nowMs - this.fpsTimestamps[0]! > 1000) {
        this.fpsTimestamps.shift();
      }
      this.detectFps = this.fpsTimestamps.length;

      const raw2D = result.landmarks?.[0];
      if (!raw2D || raw2D.length !== 21) {
        this.wrongHandStreak = 0;
        if (nowMs - this.lastHandSeenMs > 400) {
          this.latestLandmarks2D = null;
          this.latestWorldLandmarks3D = null;
          this.latestFrame = null;
        }
        return;
      }

      const rawWorld = result.worldLandmarks?.[0] ?? null;
      const category = result.handedness?.[0]?.[0] ?? result.handednesses?.[0]?.[0];
      const detectedHandedness = normalizeHandednessLabel(category?.categoryName);
      const confidence = typeof category?.score === 'number' ? category.score : 0.85;

      if (detectedHandedness !== null && detectedHandedness !== this.selectedHand) {
        this.wrongHandStreak += 1;
      } else {
        this.wrongHandStreak = 0;
      }

      const nowSec = nowMs / 1000;
      const filtered2D = this.filter.filter2D(raw2D, nowSec);
      const filteredWorld =
        rawWorld && rawWorld.length === 21 ? this.filter.filter3D(rawWorld, nowSec) : null;

      const aspect =
        this.video.videoWidth > 0 && this.video.videoHeight > 0
          ? this.video.videoWidth / this.video.videoHeight
          : 4 / 3;

      const frame = computeHandKinematics({
        landmarks2D: filtered2D,
        worldLandmarks3D: filteredWorld,
        aspect,
        timestampMs: nowMs,
        selectedHand: this.selectedHand,
        detectedHandedness,
        confidence,
        tracker: this.stabilityTracker,
        allowProfileView: this.allowProfileView,
        wrongHandStreak: this.wrongHandStreak,
        // Video element is passed unmirrored to MediaPipe; handedness matches subject's real hand.
        mirroredInput: false,
      });

      this.latestLandmarks2D = filtered2D;
      this.latestWorldLandmarks3D = filteredWorld;
      this.latestFrame = frame;
      this.lastHandSeenMs = nowMs;
    } catch {
      // Keep running smoothly on transient detection frames.
    } finally {
      this.isDetecting = false;
    }
  }

  public getEmptyQualityMessage(): string {
    return evaluateTrackingQuality({
      hasHand: false,
      handScale: 0,
      confidence: 0,
      selectedHand: this.selectedHand,
      detectedHandedness: null,
      palmFacingScore: 0,
    }).message!;
  }

  public stop(): void {
    this.running = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.video.srcObject = null;
    this.latestLandmarks2D = null;
    this.latestWorldLandmarks3D = null;
    this.latestFrame = null;
    this.wrongHandStreak = 0;
    this.detectFps = 0;
    this.fpsTimestamps = [];
    this.filter.reset();
    this.stabilityTracker.reset();
    void this.setWakeLockEnabled(false);
    if (this.status === 'running' || this.status === 'starting_camera') {
      this.setStatus('idle', null);
    }
  }

  public dispose(): void {
    this.stop();
    document.removeEventListener('visibilitychange', this.boundVisibilityHandler);
    try {
      this.landmarker?.close();
    } catch {
      // Ignore close failures on teardown.
    }
    this.landmarker = null;
  }
}
