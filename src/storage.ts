/**
 * Local storage persistence for standardized clinical hand-therapy metrics,
 * bilateral calibrations, preferences (theme, gentle/Carpal Tunnel mode),
 * CSV export, and full JSON backup/restore (backwards-compatible with v1).
 */

import type { CalibrationProfile } from './calibration';
import type { ExerciseId } from './exercises';
import type { FingerId, HandSide } from './kinematics';

export const STORAGE_KEY = 'hand_rehab_studio_v2';
export const LEGACY_STORAGE_KEY = 'hand_rehab_studio_v1';
export const BACKUP_SCHEMA_VERSION = 2;

export type AppTheme = 'dark' | 'light';

export interface SessionRecord {
  id: string;
  dateIso: string;
  exerciseId: ExerciseId;
  exerciseName: string;
  hand: HandSide;
  calibratedAmplitudePct: number;
  maxOpennessPct: number;
  repsCompleted: number;
  repsTarget: number;
  avgStabilityPct: number;
  avgTremorStdDev: number;
  score: number;
  durationSec: number;
  painBefore: number | null;
  stiffnessBefore: number | null;
  painAfter: number | null;
  stiffnessAfter: number | null;
  discomfortPaused: boolean;
  discomfortNote: string;
  symmetryPct: number | null;
  sessionGroupId: string | null;

  // Clinical protocol metrics (optional for legacy records)
  gentleModeUsed: boolean;
  stopRuleFlags: string[];
  kapandjiScore: number | null;
  tamAvgDeg: number | null;
  tamBilateralPct: number | null;
  tamByFinger: Record<FingerId, number> | null;
  lowestMobilityFinger: FingerId | null;
  wehbeCompletionPct: number | null;
  wehbePosesCompleted: number | null;
  rmse: number | null;
  timeInZonePct: number | null;
  smoothnessPct: number | null;
  fanMaxDeg: number | null;
  pronationArcDeg: number | null;
  maxCombo?: number;
  medal?: string | null;
}

export interface UserPreferences {
  selectedHand: HandSide;
  theme: AppTheme;
  gentleMode: boolean;
  soundEnabled: boolean;
  voiceEnabled: boolean;
  airControlEnabled: boolean;
  personalBestPlaylist?: number;
}

export interface AppStorageData {
  version: number;
  sessions: SessionRecord[];
  calibrations: {
    left: CalibrationProfile | null;
    right: CalibrationProfile | null;
  };
  preferences: UserPreferences;
}

export function createEmptyStorage(): AppStorageData {
  return {
    version: BACKUP_SCHEMA_VERSION,
    sessions: [],
    calibrations: { left: null, right: null },
    preferences: {
      selectedHand: 'right',
      theme: 'dark',
      gentleMode: false,
      soundEnabled: true,
      voiceEnabled: false,
      airControlEnabled: true,
    },
  };
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isNullableNumber(v: unknown): v is number | null {
  return v === null || isFiniteNumber(v);
}

function isValidHand(v: unknown): v is HandSide {
  return v === 'left' || v === 'right';
}

function isValidCalibration(v: unknown): v is CalibrationProfile {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    isValidHand(o.hand) &&
    typeof o.timestamp === 'string' &&
    isFiniteNumber(o.relaxedOpenness) &&
    isFiniteNumber(o.maxOpenness) &&
    isFiniteNumber(o.rangeWidth)
  );
}

function isValidSession(v: unknown): v is SessionRecord {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    typeof o.dateIso === 'string' &&
    typeof o.exerciseId === 'string' &&
    typeof o.exerciseName === 'string' &&
    isValidHand(o.hand) &&
    isFiniteNumber(o.calibratedAmplitudePct) &&
    isFiniteNumber(o.repsCompleted) &&
    isFiniteNumber(o.repsTarget)
  );
}

function normalizeTamByFinger(raw: unknown): Record<FingerId, number> | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (
    isFiniteNumber(o.index) &&
    isFiniteNumber(o.middle) &&
    isFiniteNumber(o.ring) &&
    isFiniteNumber(o.pinky)
  ) {
    return {
      index: o.index,
      middle: o.middle,
      ring: o.ring,
      pinky: o.pinky,
    };
  }
  return null;
}

export function loadStorageData(): AppStorageData {
  try {
    const raw =
      window.localStorage.getItem(STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return createEmptyStorage();
    return parseAndValidateStorage(raw);
  } catch {
    return createEmptyStorage();
  }
}

export function saveStorageData(data: AppStorageData): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export function parseAndValidateStorage(jsonText: string): AppStorageData {
  const parsed: unknown = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Formato de backup inválido.');
  }
  const obj = parsed as Record<string, unknown>;
  const empty = createEmptyStorage();

  const rawSessions = Array.isArray(obj.sessions) ? obj.sessions : [];
  const sessions = rawSessions.filter(isValidSession).map((raw) => {
    const s = raw as Partial<SessionRecord> & SessionRecord;
    return {
      ...s,
      maxOpennessPct: isFiniteNumber(s.maxOpennessPct) ? s.maxOpennessPct : 0,
      avgStabilityPct: isFiniteNumber(s.avgStabilityPct) ? s.avgStabilityPct : 100,
      avgTremorStdDev: isFiniteNumber(s.avgTremorStdDev) ? s.avgTremorStdDev : 0,
      score: isFiniteNumber(s.score) ? s.score : isFiniteNumber(s.avgStabilityPct) ? s.avgStabilityPct : 0,
      durationSec: isFiniteNumber(s.durationSec) ? s.durationSec : 0,
      painBefore: isNullableNumber(s.painBefore) ? s.painBefore : null,
      stiffnessBefore: isNullableNumber(s.stiffnessBefore) ? s.stiffnessBefore : null,
      painAfter: isNullableNumber(s.painAfter) ? s.painAfter : null,
      stiffnessAfter: isNullableNumber(s.stiffnessAfter) ? s.stiffnessAfter : null,
      discomfortPaused: Boolean(s.discomfortPaused),
      discomfortNote: typeof s.discomfortNote === 'string' ? s.discomfortNote : '',
      symmetryPct: isNullableNumber(s.symmetryPct) ? s.symmetryPct : null,
      sessionGroupId: typeof s.sessionGroupId === 'string' ? s.sessionGroupId : null,
      gentleModeUsed: Boolean(s.gentleModeUsed),
      stopRuleFlags: Array.isArray(s.stopRuleFlags)
        ? s.stopRuleFlags.filter((x): x is string => typeof x === 'string')
        : [],
      kapandjiScore: isNullableNumber(s.kapandjiScore) ? s.kapandjiScore : null,
      tamAvgDeg: isNullableNumber(s.tamAvgDeg) ? s.tamAvgDeg : null,
      tamBilateralPct: isNullableNumber(s.tamBilateralPct) ? s.tamBilateralPct : null,
      tamByFinger: normalizeTamByFinger(s.tamByFinger),
      lowestMobilityFinger:
        s.lowestMobilityFinger === 'index' ||
        s.lowestMobilityFinger === 'middle' ||
        s.lowestMobilityFinger === 'ring' ||
        s.lowestMobilityFinger === 'pinky'
          ? s.lowestMobilityFinger
          : null,
      wehbeCompletionPct: isNullableNumber(s.wehbeCompletionPct) ? s.wehbeCompletionPct : null,
      wehbePosesCompleted: isNullableNumber(s.wehbePosesCompleted) ? s.wehbePosesCompleted : null,
      rmse: isNullableNumber(s.rmse) ? s.rmse : null,
      timeInZonePct: isNullableNumber(s.timeInZonePct) ? s.timeInZonePct : null,
      smoothnessPct: isNullableNumber(s.smoothnessPct) ? s.smoothnessPct : null,
      fanMaxDeg: isNullableNumber(s.fanMaxDeg) ? s.fanMaxDeg : null,
      pronationArcDeg: isNullableNumber(s.pronationArcDeg) ? s.pronationArcDeg : null,
    };
  });

  const rawCal =
    obj.calibrations && typeof obj.calibrations === 'object'
      ? (obj.calibrations as Record<string, unknown>)
      : {};

  const rawPrefs =
    obj.preferences && typeof obj.preferences === 'object'
      ? (obj.preferences as Record<string, unknown>)
      : {};

  return {
    version: BACKUP_SCHEMA_VERSION,
    sessions,
    calibrations: {
      left: isValidCalibration(rawCal.left) ? rawCal.left : null,
      right: isValidCalibration(rawCal.right) ? rawCal.right : null,
    },
    preferences: {
      selectedHand: isValidHand(rawPrefs.selectedHand)
        ? rawPrefs.selectedHand
        : empty.preferences.selectedHand,
      theme: rawPrefs.theme === 'light' || rawPrefs.theme === 'dark' ? rawPrefs.theme : 'dark',
      gentleMode: typeof rawPrefs.gentleMode === 'boolean' ? rawPrefs.gentleMode : false,
      soundEnabled:
        typeof rawPrefs.soundEnabled === 'boolean'
          ? rawPrefs.soundEnabled
          : empty.preferences.soundEnabled,
      voiceEnabled:
        typeof rawPrefs.voiceEnabled === 'boolean'
          ? rawPrefs.voiceEnabled
          : empty.preferences.voiceEnabled,
      airControlEnabled:
        typeof rawPrefs.airControlEnabled === 'boolean'
          ? rawPrefs.airControlEnabled
          : empty.preferences.airControlEnabled,
      personalBestPlaylist: isFiniteNumber(rawPrefs.personalBestPlaylist)
        ? rawPrefs.personalBestPlaylist
        : 0,
    },
  };
}

export function appendSessionRecord(record: SessionRecord): AppStorageData {
  const data = loadStorageData();
  data.sessions.push(record);
  saveStorageData(data);
  return data;
}

export function updateSessionPostMetrics(
  sessionIds: readonly string[],
  painAfter: number | null,
  stiffnessAfter: number | null,
): AppStorageData {
  const data = loadStorageData();
  const idSet = new Set(sessionIds);
  for (const s of data.sessions) {
    if (idSet.has(s.id)) {
      s.painAfter = painAfter;
      s.stiffnessAfter = stiffnessAfter;
    }
  }
  saveStorageData(data);
  return data;
}

export function saveCalibrationProfile(profile: CalibrationProfile): AppStorageData {
  const data = loadStorageData();
  data.calibrations[profile.hand] = profile;
  saveStorageData(data);
  return data;
}

export function updateCalibrationTamBaseline(
  hand: HandSide,
  avgTamDeg: number,
  byFinger: Record<FingerId, number>,
): AppStorageData {
  const data = loadStorageData();
  const existing = data.calibrations[hand];
  if (existing) {
    existing.baselineTamDeg = avgTamDeg;
    existing.baselineTamByFinger = byFinger;
    saveStorageData(data);
  }
  return data;
}

export function savePreferences(partial: Partial<UserPreferences>): AppStorageData {
  const data = loadStorageData();
  data.preferences = { ...data.preferences, ...partial };
  saveStorageData(data);
  return data;
}

export function clearAllSessions(): AppStorageData {
  const data = loadStorageData();
  data.sessions = [];
  saveStorageData(data);
  return data;
}

function csvCell(value: string | number | boolean | null): string {
  const raw = value === null ? '' : String(value);
  const formulaSafe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  const escaped = formulaSafe.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function buildSessionsCsv(sessions: readonly SessionRecord[]): string {
  const headers = [
    'Data',
    'Protocolo',
    'Mao',
    'ModoSuave',
    'KapandjiScore',
    'TAMMedioDeg',
    'TAMBilateralPct',
    'WehbeHunterPct',
    'RMSE',
    'ZonaAlvoPct',
    'SuavidadePct',
    'LequeMaxDeg',
    'PronacaoArcoDeg',
    'Reps',
    'DorAntes',
    'DorApos',
    'PausaDesconforto',
    'SinaisAlerta',
    'Nota',
  ];

  const rows = sessions.map((s) =>
    [
      csvCell(s.dateIso),
      csvCell(s.exerciseName),
      csvCell(s.hand === 'left' ? 'Esquerda' : 'Direita'),
      csvCell(s.gentleModeUsed ? 'Sim' : 'Não'),
      csvCell(s.kapandjiScore),
      csvCell(s.tamAvgDeg),
      csvCell(s.tamBilateralPct),
      csvCell(s.wehbeCompletionPct),
      csvCell(s.rmse !== null ? (s.rmse * 100).toFixed(2) + '%' : null),
      csvCell(s.timeInZonePct),
      csvCell(s.smoothnessPct),
      csvCell(s.fanMaxDeg),
      csvCell(s.pronationArcDeg),
      csvCell(`${s.repsCompleted}/${s.repsTarget}`),
      csvCell(s.painBefore),
      csvCell(s.painAfter),
      csvCell(s.discomfortPaused ? 'Sim' : 'Não'),
      csvCell(s.stopRuleFlags.join('; ')),
      csvCell(s.discomfortNote),
    ].join(','),
  );

  return `\uFEFF${headers.map(csvCell).join(',')}\n${rows.join('\n')}`;
}

export function triggerFileDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportSessionsCsv(sessions: readonly SessionRecord[]): void {
  const csv = buildSessionsCsv(sessions);
  const stamp = new Date().toISOString().slice(0, 10);
  triggerFileDownload(csv, `hand-rehab-relatorio-${stamp}.csv`, 'text/csv;charset=utf-8');
}

export function exportBackupJson(data: AppStorageData): void {
  const stamp = new Date().toISOString().slice(0, 10);
  triggerFileDownload(
    JSON.stringify({ ...data, exportedAt: new Date().toISOString() }, null, 2),
    `hand-rehab-backup-${stamp}.json`,
    'application/json;charset=utf-8',
  );
}

export function importBackupJson(
  jsonText: string,
  mode: 'merge' | 'replace' = 'merge',
): AppStorageData {
  const incoming = parseAndValidateStorage(jsonText);
  if (mode === 'replace') {
    saveStorageData(incoming);
    return incoming;
  }

  const current = loadStorageData();
  const seenIds = new Set(current.sessions.map((s) => s.id));
  const mergedSessions = [...current.sessions];
  for (const s of incoming.sessions) {
    if (!seenIds.has(s.id)) {
      mergedSessions.push(s);
      seenIds.add(s.id);
    }
  }
  mergedSessions.sort((a, b) => a.dateIso.localeCompare(b.dateIso));

  const pickLatestCal = (
    a: CalibrationProfile | null,
    b: CalibrationProfile | null,
  ): CalibrationProfile | null => {
    if (!a) return b;
    if (!b) return a;
    return b.timestamp > a.timestamp ? b : a;
  };

  const merged: AppStorageData = {
    version: BACKUP_SCHEMA_VERSION,
    sessions: mergedSessions,
    calibrations: {
      left: pickLatestCal(current.calibrations.left, incoming.calibrations.left),
      right: pickLatestCal(current.calibrations.right, incoming.calibrations.right),
    },
    preferences: current.preferences,
  };
  saveStorageData(merged);
  return merged;
}
