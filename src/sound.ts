/**
 * Reactive musical Web Audio API engine for Hand Rehab Studio exergames.
 * Pure synthesized organic audio (zero external audio files):
 *   - Pentatonic harmonic synth scaled to live combo (never dissonant)
 *   - Filtered noise whoosh for Aero-Wrist portals & Aurora wings
 *   - Sub-bass warm pulse for Pulse Forge charge + soft radial blast
 *   - Crystalline bubble pop & silk-hand delivery chord
 *   - Optional pt-PT voice guidance (speechSynthesis)
 */

import type { ExerciseCue } from './exercises';

// C major pentatonic across 2 octaves — always harmonious regardless of sequence
const PENTATONIC_HZ = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99, 880.0];
const LANE_BASE_HZ = [523.25, 587.33, 659.25, 783.99]; // C5 D5 E5 G5

export class RehabSoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private soundEnabled: boolean;
  private voiceEnabled: boolean;
  private ptVoice: SpeechSynthesisVoice | null = null;
  private lastVoiceText = '';
  private lastVoiceMs = 0;

  constructor(soundEnabled = true, voiceEnabled = false) {
    this.soundEnabled = soundEnabled;
    this.voiceEnabled = voiceEnabled;
    this.refreshVoices();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.addEventListener?.('voiceschanged', () => this.refreshVoices());
    }
  }

  public isSoundEnabled(): boolean {
    return this.soundEnabled;
  }

  public isVoiceEnabled(): boolean {
    return this.voiceEnabled;
  }

  public setSoundEnabled(enabled: boolean): void {
    this.soundEnabled = enabled;
    if (enabled) this.unlock();
  }

  public setVoiceEnabled(enabled: boolean): void {
    this.voiceEnabled = enabled;
    if (!enabled) this.stopVoice();
  }

  public unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
        this.buildNoiseBuffer();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  private buildNoiseBuffer(): void {
    if (!this.ctx) return;
    const len = this.ctx.sampleRate * 0.6;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;
  }

  private refreshVoices(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const voices = window.speechSynthesis.getVoices();
    if (voices.length === 0) return;
    this.ptVoice =
      voices.find((v) => v.lang.toLowerCase() === 'pt-pt') ??
      voices.find((v) => v.lang.toLowerCase().startsWith('pt')) ??
      null;
  }

  private synthTone(
    freq: number,
    durationSec: number,
    gainPeak = 0.08,
    type: OscillatorType = 'triangle',
    delaySec = 0,
    endFreq?: number,
  ): void {
    if (!this.soundEnabled) return;
    this.unlock();
    const ctx = this.ctx;
    if (!ctx) return;

    const now = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + durationSec);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.03);
  }

  /** Finger Synth pentatonic note boosted cleanly by combo octave/shimmer. */
  public playSynthNote(lane = 0, combo = 1): void {
    const base = LANE_BASE_HZ[lane % LANE_BASE_HZ.length] ?? 523.25;
    const octaveMul = combo >= 8 ? 1.5 : combo >= 4 ? 1.25 : 1.0;
    this.synthTone(base * octaveMul, 0.36, 0.085, 'triangle');
    this.synthTone(base * octaveMul * 0.5, 0.24, 0.04, 'sine');
    if (combo >= 4) {
      this.synthTone(base * 2, 0.28, 0.03, 'sine', 0.025);
    }
  }

  /** Ascending pentatonic sparkle for Aurora Flow stars & general combos. */
  public playSparkle(combo = 1): void {
    const idx = Math.min(PENTATONIC_HZ.length - 1, Math.max(0, (combo - 1) % PENTATONIC_HZ.length));
    const freq = PENTATONIC_HZ[idx]!;
    this.synthTone(freq * 1.5, 0.22, 0.055, 'sine');
  }

  /** Filtered noise whoosh + harmonic chord for Aero-Wrist portals. */
  public playPortalWhoosh(combo = 1): void {
    if (!this.soundEnabled) return;
    this.unlock();
    const ctx = this.ctx;
    if (!ctx) return;

    const now = ctx.currentTime;
    if (this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(280, now);
      filter.frequency.exponentialRampToValueAtTime(1600, now + 0.26);
      filter.Q.value = 1.8;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.09, now + 0.08);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      src.start(now);
      src.stop(now + 0.42);
    }

    const chordRoot = PENTATONIC_HZ[Math.min(7, Math.max(2, combo % 8))]!;
    this.synthTone(chordRoot, 0.42, 0.05, 'sine', 0.03);
    this.synthTone(chordRoot * 1.5, 0.45, 0.04, 'triangle', 0.06);
  }

  /** Soft sub-bass pulse when charging Pulse Forge core. */
  public playChargePulse(chargeLevel = 0.5): void {
    const freq = 95 + chargeLevel * 110;
    this.synthTone(freq, 0.2, 0.055, 'sine', 0, freq * 1.18);
  }

  /** Energetic warm shockwave when unleashing Pulse Forge blast. */
  public playPulseBlast(): void {
    this.synthTone(165, 0.45, 0.11, 'triangle', 0, 52);
    this.synthTone(523.25, 0.42, 0.065, 'sine', 0.02, 784);
    this.synthTone(659.25, 0.52, 0.05, 'triangle', 0.06);
  }

  /** Deflecting shield chime for Tabletop pose. */
  public playShieldReflect(): void {
    this.synthTone(659.25, 0.32, 0.07, 'sine', 0, 987.77);
    this.synthTone(1046.5, 0.28, 0.04, 'triangle', 0.04);
  }

  /** Crystalline pop for Bubble Rescue grab & release. */
  public playBubbleGrab(): void {
    this.synthTone(440, 0.12, 0.06, 'sine', 0, 680);
  }

  public playBubbleDeliver(smoothBonus = false): void {
    this.synthTone(523.25, 0.28, 0.07, 'sine', 0);
    this.synthTone(659.25, 0.32, 0.07, 'sine', 0.07);
    if (smoothBonus) {
      this.synthTone(783.99, 0.38, 0.065, 'triangle', 0.14);
      this.synthTone(1046.5, 0.52, 0.06, 'sine', 0.21);
    }
  }

  public playSoftMiss(): void {
    this.synthTone(220, 0.22, 0.035, 'sine', 0, 175);
  }

  public playCalibrationBell(): void {
    this.synthTone(432, 0.9, 0.065, 'sine', 0);
    this.synthTone(648, 0.75, 0.04, 'sine', 0.08);
  }

  public playGentlePause(): void {
    this.synthTone(392, 0.5, 0.05, 'sine', 0);
    this.synthTone(329.63, 0.65, 0.045, 'sine', 0.14);
  }

  public playVictoryFanfare(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      this.synthTone(f, 0.55 + i * 0.12, 0.065, i === 3 ? 'triangle' : 'sine', i * 0.1);
    });
  }

  public speak(text: string, force = false): void {
    if (!this.voiceEnabled || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }
    const now = performance.now();
    if (!force && text === this.lastVoiceText && now - this.lastVoiceMs < 3200) return;
    this.lastVoiceText = text;
    this.lastVoiceMs = now;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = this.ptVoice?.lang || 'pt-PT';
      if (this.ptVoice) u.voice = this.ptVoice;
      u.rate = 0.96;
      u.volume = 0.85;
      window.speechSynthesis.speak(u);
    } catch {
      // Ignore synthesis errors
    }
  }

  public stopVoice(): void {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }

  public handleCues(cues: readonly ExerciseCue[]): void {
    for (const cue of cues) {
      switch (cue.type) {
        case 'synth_hit':
          this.playSynthNote(cue.lane, cue.combo);
          break;
        case 'portal_clear':
          this.playPortalWhoosh(cue.combo);
          break;
        case 'charge_pulse':
          this.playChargePulse(cue.level);
          break;
        case 'pulse_blast':
          this.playPulseBlast();
          break;
        case 'shield_reflect':
          this.playShieldReflect();
          break;
        case 'bubble_grab':
          this.playBubbleGrab();
          break;
        case 'bubble_deliver':
          this.playBubbleDeliver(cue.smoothBonus);
          break;
        case 'star_collect':
          this.playSparkle(cue.combo);
          break;
        case 'soft_miss':
          this.playSoftMiss();
          break;
        case 'exercise_complete':
          this.playVictoryFanfare();
          break;
        case 'voice':
          this.speak(cue.text);
          break;
        default:
          break;
      }
    }
  }
}
