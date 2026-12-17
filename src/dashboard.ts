/**
 * Clinical Progress Dashboard & 1-Page Print Report (SVG vector charts).
 * Metrics displayed:
 *   - Kapandji Score (0-10)
 *   - Mean TAM (deg & % bilateral + per-finger ASSH breakdown)
 *   - Wehbe & Hunter (1985) 5-position completion rate
 *   - Visuomotor RMSE & Smoothness
 *   - Interosseous Fan & Pronation/Supination arc
 *   - Pain (0-10) pre/post evolution
 */

import { computeBilateralSymmetry } from './calibration';
import { FINGER_LABELS_PT } from './exercises';
import { NORMATIVE_FINGER_TAM_DEG, type FingerId } from './kinematics';
import {
  clearAllSessions,
  exportBackupJson,
  exportSessionsCsv,
  importBackupJson,
  type AppStorageData,
  type SessionRecord,
} from './storage';

export interface DashboardCallbacks {
  onDataChanged: (newData: AppStorageData) => void;
  onRequestToast: (msg: string, tone?: 'info' | 'success' | 'warning') => void;
  onOpenCalibration: () => void;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('pt-PT', { day: '2-digit', month: '2-digit' });
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function renderLineChartSvg(params: {
  values: readonly number[];
  labels: readonly string[];
  color: string;
  fillColor: string;
  min?: number;
  max?: number;
  unit?: string;
  emptyText: string;
}): string {
  const { values, labels, color, fillColor, unit = '', emptyText } = params;
  if (values.length === 0) {
    return `<div class="chart-empty">${escapeHtml(emptyText)}</div>`;
  }

  const width = 440;
  const height = 152;
  const padL = 42;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const minVal = params.min ?? 0;
  const rawMax = Math.max(...values, minVal + 1);
  const maxVal = params.max ?? Math.max(rawMax * 1.15, minVal + 1);
  const span = Math.max(maxVal - minVal, 1e-4);

  const xAt = (i: number): number =>
    values.length === 1 ? padL + plotW / 2 : padL + (i / (values.length - 1)) * plotW;
  const yAt = (v: number): number => padT + plotH - ((v - minVal) / span) * plotH;

  const points = values.map((v, i) => ({ x: xAt(i), y: yAt(v), v }));
  const linePath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${points[points.length - 1]!.x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${points[0]!.x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

  const gridTicks = [0, 0.5, 1].map((t) => {
    const val = minVal + t * span;
    const y = padT + plotH - t * plotH;
    const lbl = maxVal <= 10 ? val.toFixed(1) : Math.round(val).toString();
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" class="chart-grid" />
      <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="chart-axis">${lbl}${escapeHtml(unit)}</text>
    `;
  });

  const step = Math.max(1, Math.ceil(labels.length / 5));
  const xLabels = labels
    .map((l, i) =>
      i % step === 0 || i === labels.length - 1
        ? `<text x="${xAt(i).toFixed(1)}" y="${height - 8}" text-anchor="middle" class="chart-axis">${escapeHtml(l)}</text>`
        : '',
    )
    .join('');

  const dots = points
    .map(
      (p) =>
        `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.6" class="chart-dot" stroke="${color}" stroke-width="2.2" />`,
    )
    .join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img">
      ${gridTicks.join('')}
      ${values.length > 1 ? `<path d="${areaPath}" fill="${fillColor}" />` : ''}
      ${values.length > 1 ? `<path d="${linePath}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />` : ''}
      ${dots}
      ${xLabels}
    </svg>
  `;
}

function renderPainChartSvg(sessions: readonly SessionRecord[]): string {
  const withPain = sessions.filter((s) => s.painBefore !== null || s.painAfter !== null);
  if (withPain.length === 0) {
    return `<div class="chart-empty">Sem registos de dor pré/pós ainda.</div>`;
  }

  const slice = withPain.slice(-10);
  const width = 440;
  const height = 152;
  const padL = 42;
  const padR = 14;
  const padT = 16;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const slotW = plotW / slice.length;
  const yAt = (v: number): number => padT + plotH - (Math.max(0, Math.min(10, v)) / 10) * plotH;

  const grid = [0, 5, 10]
    .map((v) => {
      const y = yAt(v);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" class="chart-grid" />
        <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="chart-axis">${v}</text>
      `;
    })
    .join('');

  const markers = slice
    .map((s, i) => {
      const cx = padL + i * slotW + slotW / 2;
      let seg = '';
      if (s.painBefore !== null && s.painAfter !== null) {
        seg += `<line x1="${cx.toFixed(1)}" y1="${yAt(s.painBefore).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yAt(s.painAfter).toFixed(1)}" stroke="rgba(148,163,184,0.65)" stroke-width="2" />`;
      }
      if (s.painBefore !== null) {
        seg += `<circle cx="${(cx - 3.5).toFixed(1)}" cy="${yAt(s.painBefore).toFixed(1)}" r="4" fill="#F59E0B" />`;
      }
      if (s.painAfter !== null) {
        seg += `<circle cx="${(cx + 3.5).toFixed(1)}" cy="${yAt(s.painAfter).toFixed(1)}" r="4" fill="#2DD4BF" />`;
      }
      seg += `<text x="${cx.toFixed(1)}" y="${height - 8}" text-anchor="middle" class="chart-axis">${escapeHtml(formatShortDate(s.dateIso))}</text>`;
      return seg;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img">
      ${grid}
      ${markers}
    </svg>
    <div class="chart-legend">
      <span><i class="dot-amber"></i> Dor Antes</span>
      <span><i class="dot-mint"></i> Dor Após</span>
    </div>
  `;
}

function asshTag(pct: number): string {
  if (pct >= 95) return '<span class="tag tag-mint">Excelente</span>';
  if (pct > 75) return '<span class="tag tag-mint">Bom</span>';
  if (pct >= 50) return '<span class="tag tag-amber">Razoável</span>';
  return '<span class="tag tag-coral">Baixo</span>';
}

export class RehabDashboard {
  private readonly container: HTMLElement;
  private readonly callbacks: DashboardCallbacks;
  private confirmClearArmed = false;

  constructor(container: HTMLElement, callbacks: DashboardCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  public render(data: AppStorageData): void {
    const sessions = data.sessions;
    const sym = computeBilateralSymmetry(data.calibrations.left, data.calibrations.right);

    const kapSessions = sessions.filter((s) => s.kapandjiScore !== null);
    const latestKap = kapSessions.length > 0 ? kapSessions[kapSessions.length - 1]!.kapandjiScore : null;

    const tamSessions = sessions.filter((s) => s.tamAvgDeg !== null);
    const latestTam = tamSessions.length > 0 ? tamSessions[tamSessions.length - 1]! : null;

    const wehbeSessions = sessions.filter((s) => s.wehbeCompletionPct !== null);
    const avgWehbePct =
      wehbeSessions.length > 0
        ? Math.round(
            wehbeSessions.reduce((a, s) => a + (s.wehbeCompletionPct ?? 0), 0) / wehbeSessions.length,
          )
        : null;

    const waveSessions = sessions.filter((s) => s.rmse !== null);
    const latestWave = waveSessions.length > 0 ? waveSessions[waveSessions.length - 1]! : null;

    const fanSessions = sessions.filter((s) => s.fanMaxDeg !== null || s.pronationArcDeg !== null);
    const latestFan = fanSessions.length > 0 ? fanSessions[fanSessions.length - 1]! : null;

    const painWithAfter = sessions.filter((s) => s.painAfter !== null);
    const latestPain =
      painWithAfter.length > 0
        ? painWithAfter[painWithAfter.length - 1]!.painAfter
        : sessions.find((s) => s.painBefore !== null)?.painBefore ?? null;

    const kapSeries = kapSessions.slice(-12);
    const waveSeries = waveSessions.slice(-12);
    const tamSeries = tamSessions.slice(-12);

    const fingerRows = latestTam?.tamByFinger
      ? (['index', 'middle', 'ring', 'pinky'] as FingerId[])
          .map((f) => {
            const deg = latestTam.tamByFinger![f];
            const pct = Math.round((deg / NORMATIVE_FINGER_TAM_DEG) * 100);
            const isLow = latestTam.lowestMobilityFinger === f;
            return `
              <div class="tam-finger-row ${isLow ? 'lowest' : ''}">
                <span class="tam-finger-name">${FINGER_LABELS_PT[f]}${isLow ? ' · Foco' : ''}</span>
                <div class="sym-track"><div class="sym-fill" style="width:${Math.min(100, pct)}%"></div></div>
                <strong class="tabular">${Math.round(deg)}°</strong>
                ${asshTag(pct)}
              </div>
            `;
          })
          .join('')
      : '<p class="muted small">Realiza uma Avaliação TAM (ASSH) para ver os ângulos 3D individuais por dedo.</p>';

    const recentRows = [...sessions]
      .reverse()
      .slice(0, 10)
      .map((s) => {
        const hand = s.hand === 'left' ? 'Esq.' : 'Dir.';
        const metricHighlight =
          s.kapandjiScore !== null
            ? `Kapandji ${s.kapandjiScore}/10`
            : s.tamAvgDeg !== null
              ? `TAM ${Math.round(s.tamAvgDeg)}°`
              : s.wehbeCompletionPct !== null
                ? `Wehbe ${s.wehbeCompletionPct}%`
                : s.rmse !== null
                  ? `RMSE ${(s.rmse * 100).toFixed(1)}%`
                  : s.fanMaxDeg !== null
                    ? `Leque ${s.fanMaxDeg}° / ${s.pronationArcDeg ?? 0}°`
                    : `${s.avgStabilityPct}% est.`;
        const painTxt =
          s.painBefore !== null || s.painAfter !== null
            ? `${s.painBefore ?? '—'} → ${s.painAfter ?? '—'}`
            : '—';
        const status = s.discomfortPaused
          ? '<span class="tag tag-coral">Pausado</span>'
          : s.gentleModeUsed
            ? '<span class="tag tag-amber">Suave</span>'
            : '<span class="tag tag-mint">Concluído</span>';
        return `
          <tr>
            <td class="tabular">${escapeHtml(formatDateTime(s.dateIso))}</td>
            <td>${escapeHtml(s.exerciseName)}</td>
            <td>${hand}</td>
            <td class="tabular">${escapeHtml(metricHighlight)}</td>
            <td class="tabular">${escapeHtml(painTxt)}</td>
            <td>${status}</td>
          </tr>
        `;
      })
      .join('');

    const generatedAt = new Date().toLocaleString('pt-PT', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    this.container.innerHTML = `
      <div class="print-header">
        <div>
          <h2>Relatório Clínico Funcional — Hand Rehab Studio</h2>
          <p>Gerado em ${escapeHtml(generatedAt)} · Processamento 100% local (sem envio de imagens)</p>
        </div>
        <div class="print-meta">
          <span>Sessões: <strong class="tabular">${sessions.length}</strong></span>
          ${sym ? `<span>Simetria ROM: <strong class="tabular">${sym.indexPct}%</strong></span>` : ''}
        </div>
      </div>

      <div class="dashboard-toolbar no-print">
        <div>
          <h2>Painel de Progresso Clínico</h2>
          <p class="muted">Métricas padronizadas: Kapandji, TAM (ASSH), Wehbe & Hunter, RMSE e dor.</p>
        </div>
        <div class="toolbar-actions">
          <button type="button" class="btn btn-primary" data-dash="print">Relatório PDF</button>
          <button type="button" class="btn btn-secondary" data-dash="csv">CSV</button>
          <button type="button" class="btn btn-secondary" data-dash="export-json">Backup JSON</button>
          <label class="btn btn-secondary file-btn">
            Importar
            <input type="file" accept="application/json,.json" data-dash="import-json" hidden />
          </label>
          <button type="button" class="btn btn-ghost" data-dash="clear">
            ${this.confirmClearArmed ? 'Confirmar?' : 'Limpar'}
          </button>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card">
          <span class="kpi-label">Score Kapandji</span>
          <strong class="kpi-value tabular">${latestKap !== null ? `${latestKap}<small>/10</small>` : '—'}</strong>
          <span class="kpi-sub">Oposição clínica (1986)</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">TAM Médio (ASSH)</span>
          <strong class="kpi-value tabular">${latestTam?.tamAvgDeg !== null && latestTam?.tamAvgDeg !== undefined ? `${Math.round(latestTam.tamAvgDeg)}°` : '—'}</strong>
          <span class="kpi-sub tabular">${sym?.tamSymmetryPct ? `${sym.tamSymmetryPct}% bilateral` : sym ? `${sym.indexPct}% simetria ROM` : 'Ref. normativa 260°'}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Erro RMSE</span>
          <strong class="kpi-value tabular">${latestWave?.rmse !== null && latestWave?.rmse !== undefined ? `${(latestWave.rmse * 100).toFixed(1)}%` : '—'}</strong>
          <span class="kpi-sub tabular">${latestWave?.smoothnessPct !== null && latestWave?.smoothnessPct !== undefined ? `Suavidade ${latestWave.smoothnessPct}%` : 'Onda sinusoidal'}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Dor (0–10)</span>
          <strong class="kpi-value tabular">${latestPain !== null ? `${latestPain}<small>/10</small>` : '—'}</strong>
          <span class="kpi-sub tabular">Wehbe: ${avgWehbePct !== null ? `${avgWehbePct}%` : '—'} · Leque: ${latestFan?.fanMaxDeg ?? '—'}°</span>
        </div>
      </div>

      <div class="tam-breakdown-grid">
        <div class="glass-card">
          <div class="card-head-row">
            <h3>TAM 3D por Dedo (ASSH)</h3>
            ${latestTam?.tamAvgDeg ? asshTag(Math.round((latestTam.tamAvgDeg / NORMATIVE_FINGER_TAM_DEG) * 100)) : ''}
          </div>
          <div class="tam-finger-list">${fingerRows}</div>
        </div>
        <div class="glass-card">
          <div class="card-head-row">
            <h3>Simetria Bilateral & Protocolos</h3>
            <span class="tabular sym-pill">${sym ? `${sym.indexPct}%` : 'Pendente'}</span>
          </div>
          ${
            sym
              ? `
            <div class="sym-bars">
              <div class="sym-row"><span>Esquerda</span><div class="sym-track"><div class="sym-fill" style="width:${sym.leftRomPct}%"></div></div><strong class="tabular">${sym.leftRomPct}%</strong></div>
              <div class="sym-row"><span>Direita</span><div class="sym-track"><div class="sym-fill" style="width:${sym.rightRomPct}%"></div></div><strong class="tabular">${sym.rightRomPct}%</strong></div>
            </div>
            <p class="muted small">Diferença funcional: <strong class="tabular">${sym.differencePct}%</strong> · Leque/Pronação máx.: <strong class="tabular">${latestFan?.fanMaxDeg ?? '—'}° / ${latestFan?.pronationArcDeg ?? '—'}°</strong></p>
          `
              : `
            <p class="muted small">Calibra ambas as mãos para calcular a simetria bilateral de ROM e TAM.</p>
            <button type="button" class="btn btn-secondary small-btn no-print" data-dash="calibrate">Calibrar outra mão</button>
          `
          }
        </div>
      </div>

      <div class="charts-grid">
        <div class="chart-card">
          <h3>Evolução Kapandji (0–10)</h3>
          ${renderLineChartSvg({
            values: kapSeries.map((s) => s.kapandjiScore ?? 0),
            labels: kapSeries.map((s) => formatShortDate(s.dateIso)),
            color: '#2DD4BF',
            fillColor: 'rgba(45, 212, 191, 0.14)',
            min: 0,
            max: 10,
            emptyText: 'Sem avaliações Kapandji ainda.',
          })}
        </div>
        <div class="chart-card">
          <h3>Evolução TAM Médio (°)</h3>
          ${renderLineChartSvg({
            values: tamSeries.map((s) => s.tamAvgDeg ?? 0),
            labels: tamSeries.map((s) => formatShortDate(s.dateIso)),
            color: '#38BDF8',
            fillColor: 'rgba(56, 189, 248, 0.14)',
            min: 0,
            max: 280,
            unit: '°',
            emptyText: 'Sem medições TAM (ASSH) ainda.',
          })}
        </div>
        <div class="chart-card">
          <h3>Erro de Seguimento RMSE (%) — menor é melhor</h3>
          ${renderLineChartSvg({
            values: waveSeries.map((s) => Number(((s.rmse ?? 0) * 100).toFixed(1))),
            labels: waveSeries.map((s) => formatShortDate(s.dateIso)),
            color: '#A78BFA',
            fillColor: 'rgba(167, 139, 250, 0.14)',
            min: 0,
            unit: '%',
            emptyText: 'Realiza o exercício de Onda Visuomotora.',
          })}
        </div>
        <div class="chart-card">
          <h3>Evolução de Dor (0–10) — Antes vs Após</h3>
          ${renderPainChartSvg(sessions)}
        </div>
      </div>

      <div class="glass-card history-card">
        <h3>Histórico Clínico Recente</h3>
        ${
          sessions.length === 0
            ? '<p class="muted small">Ainda não existem sessões registadas localmente.</p>'
            : `
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Protocolo</th>
                  <th>Mão</th>
                  <th>Indicador Principal</th>
                  <th>Dor</th>
                  <th>Perfil</th>
                </tr>
              </thead>
              <tbody>${recentRows}</tbody>
            </table>
          </div>
        `
        }
      </div>

      <div class="print-footer">
        Ferramenta de treino e acompanhamento funcional aproximado (câmara 2D/2.5D).
        Não substitui avaliação clínica ou goniometria profissional. Pára imediatamente se sentires dor.
      </div>
    `;

    this.bindEvents(data);
  }

  private bindEvents(data: AppStorageData): void {
    this.container.querySelector('[data-dash="print"]')?.addEventListener('click', () => window.print());
    this.container.querySelector('[data-dash="csv"]')?.addEventListener('click', () => {
      if (data.sessions.length === 0) {
        this.callbacks.onRequestToast('Sem sessões para exportar.', 'warning');
        return;
      }
      exportSessionsCsv(data.sessions);
      this.callbacks.onRequestToast('CSV exportado.', 'success');
    });
    this.container.querySelector('[data-dash="export-json"]')?.addEventListener('click', () => {
      exportBackupJson(data);
      this.callbacks.onRequestToast('Backup JSON exportado.', 'success');
    });
    const importInput = this.container.querySelector<HTMLInputElement>('[data-dash="import-json"]');
    importInput?.addEventListener('change', () => {
      const file = importInput.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const text = typeof reader.result === 'string' ? reader.result : '';
          const updated = importBackupJson(text, 'merge');
          this.callbacks.onDataChanged(updated);
          this.callbacks.onRequestToast(`Importado (${updated.sessions.length} sessões).`, 'success');
        } catch (err) {
          this.callbacks.onRequestToast(
            err instanceof Error ? err.message : 'Ficheiro JSON inválido.',
            'warning',
          );
        } finally {
          importInput.value = '';
        }
      };
      reader.readAsText(file);
    });
    this.container.querySelector('[data-dash="calibrate"]')?.addEventListener('click', () => {
      this.callbacks.onOpenCalibration();
    });
    this.container.querySelector('[data-dash="clear"]')?.addEventListener('click', () => {
      if (!this.confirmClearArmed) {
        this.confirmClearArmed = true;
        this.render(data);
        window.setTimeout(() => {
          if (this.confirmClearArmed) {
            this.confirmClearArmed = false;
            this.render(data);
          }
        }, 4000);
        return;
      }
      this.confirmClearArmed = false;
      this.callbacks.onDataChanged(clearAllSessions());
      this.callbacks.onRequestToast('Histórico limpo.', 'info');
    });
  }
}
