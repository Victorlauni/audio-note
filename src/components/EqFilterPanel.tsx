import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkPlus, Check, Power, RotateCcw, Save, X } from 'lucide-react';
import {
  EQ_MAX_DB,
  EQ_MIN_DB,
  computeRawEqCurve,
  dbToNormY,
  freqToNormX,
  normXToFreq,
  normYToDb,
} from '../audio/eqMath';
import {
  EQ_BAND_FREQS,
  EQ_BAND_LABELS,
  createDefaultEqSettings,
  type EqSettings,
} from '../audio/eqPresets';
import {
  createCustomTemplate,
  deleteEqTemplate,
  eqSettingsEqual,
  loadEqTemplates,
  resetDefaultEqTemplates,
  saveEqTemplates,
  updateTemplateSettings,
  type EqTemplate,
} from '../storage/eqTemplates';
import { clamp } from '../utils/time';

interface EqFilterPanelProps {
  eq: EqSettings;
  onChange: (nextEq: EqSettings) => void;
}

type DragTarget =
  | { kind: 'hpf' }
  | { kind: 'lpf' }
  | { kind: 'band'; index: number };

const GRAPH_GRID_FREQS: Array<[number, string]> = [
  [50, '50'],
  [100, '100'],
  [200, '200'],
  [500, '500'],
  [1000, '1k'],
  [2000, '2k'],
  [5000, '5k'],
  [10000, '10k'],
];

const GRAPH_GRID_DBS = [12, 6, 0, -6, -12] as const;

const PAD_LEFT = 34;
const PAD_RIGHT = 14;
const PAD_TOP = 14;
const PAD_BOTTOM = 22;

function hpfFreqToSlider(freq: number): number {
  return clamp((Math.log(clamp(freq, 20, 1000) / 20) / Math.log(50)) * 100, 0, 100);
}

function sliderToHpfFreq(val: number): number {
  return Math.round(20 * Math.pow(50, clamp(val, 0, 100) / 100));
}

function lpfFreqToSlider(freq: number): number {
  return clamp((Math.log(clamp(freq, 1000, 20000) / 1000) / Math.log(20)) * 100, 0, 100);
}

function sliderToLpfFreq(val: number): number {
  return Math.round(1000 * Math.pow(20, clamp(val, 0, 100) / 100));
}

function formatFreqShort(freq: number): string {
  return freq >= 1000 ? `${(freq / 1000).toFixed(1).replace(/\.0$/, '')} kHz` : `${freq} Hz`;
}

function formatDb(db: number): string {
  if (Math.abs(db) < 0.05) return '0.0 dB';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

interface VerticalBandFaderProps {
  label: string;
  db: number;
  active: boolean;
  onChange: (nextDb: number) => void;
}

function VerticalBandFader({ label, db, active, onChange }: VerticalBandFaderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const clientYToDb = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return db;
    const rect = el.getBoundingClientRect();
    const norm = clamp((clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    const rawDb = 12 - norm * 24;
    return clamp(Math.round(rawDb * 2) / 2, -12, 12);
  };

  const thumbTopPct = ((12 - db) / 24) * 100;
  const zeroPct = 50;
  const fillTopPct = db >= 0 ? thumbTopPct : zeroPct;
  const fillHeightPct = Math.abs(thumbTopPct - zeroPct);

  return (
    <div className="flex flex-col items-center gap-1.5 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg px-2 py-2.5 select-none">
      <span className="text-xs font-mono text-[var(--text-muted)]">{label}</span>

      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={`${label} gain`}
        aria-valuemin={-12}
        aria-valuemax={12}
        aria-valuenow={db}
        onPointerDown={(e) => {
          draggingRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          onChange(clientYToDb(e.clientY));
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          onChange(clientYToDb(e.clientY));
        }}
        onPointerUp={() => {
          draggingRef.current = false;
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
        }}
        onDoubleClick={() => onChange(0)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
            e.preventDefault();
            onChange(clamp(db + 0.5, -12, 12));
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
            e.preventDefault();
            onChange(clamp(db - 0.5, -12, 12));
          } else if (e.key === '0' || e.key === 'Home') {
            e.preventDefault();
            onChange(0);
          }
        }}
        className="relative w-7 h-24 flex justify-center cursor-ns-resize touch-none focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)] rounded"
        title="Drag vertically to adjust gain · Double-click to reset"
      >
        {/* Rail */}
        <div className="w-1.5 h-full rounded-full bg-[var(--bg-card)] border border-[var(--border-subtle)] relative overflow-hidden">
          {/* Center 0 dB line */}
          <div className="absolute left-0 right-0 top-1/2 h-px bg-slate-500/60" />
          {/* Active delta fill from 0 dB */}
          {fillHeightPct > 0.5 && (
            <div
              style={{ top: `${fillTopPct}%`, height: `${fillHeightPct}%` }}
              className={`absolute left-0 right-0 transition-[background-color] ${
                active ? 'bg-[var(--accent-primary)]' : 'bg-slate-500/60'
              }`}
            />
          )}
        </div>

        {/* Thumb Pill */}
        <div
          style={{ top: `calc(${thumbTopPct}% - 6px)` }}
          className={`absolute w-5 h-3 rounded-sm border shadow-sm transition-colors ${
            db !== 0 && active
              ? 'bg-[var(--accent-primary)] border-sky-200'
              : 'bg-[var(--bg-elevated)] border-slate-500'
          }`}
        />
      </div>

      <button
        type="button"
        onClick={() => onChange(0)}
        className={`font-mono tabular-nums text-xs cursor-pointer hover:underline ${
          db !== 0 && active
            ? 'text-[var(--accent-primary)] font-semibold'
            : 'text-[var(--text-muted)]'
        }`}
        title="Click to reset band to 0.0 dB"
      >
        {db > 0 ? `+${db.toFixed(1)}` : db.toFixed(1)}
      </button>
    </div>
  );
}

export function EqFilterPanel({ eq, onChange }: EqFilterPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragTargetRef = useRef<DragTarget | null>(null);

  const [templates, setTemplates] = useState<EqTemplate[]>(() => loadEqTemplates());
  const [hoveredTarget, setHoveredTarget] = useState<DragTarget | null>(null);
  const [activeDragTarget, setActiveDragTarget] = useState<DragTarget | null>(null);
  const [isSavingNew, setIsSavingNew] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState('');

  const persistTemplates = useCallback((next: EqTemplate[]) => {
    setTemplates(next);
    saveEqTemplates(next);
  }, []);

  const activeTemplate = useMemo(
    () => templates.find((t) => t.id === eq.preset) ?? null,
    [templates, eq.preset],
  );

  const isActiveTemplateModified = useMemo(() => {
    if (!activeTemplate) return false;
    return !eqSettingsEqual(eq, activeTemplate.settings);
  }, [activeTemplate, eq]);

  // Keep editable preset id when tweaking a saved template so "Update" stays available
  const resolvedEditPreset = useMemo(() => {
    if (eq.preset !== 'flat' && templates.some((t) => t.id === eq.preset)) {
      return eq.preset;
    }
    return 'custom';
  }, [eq.preset, templates]);

  const applyTemplate = (tpl: EqTemplate) => {
    onChange({
      ...tpl.settings,
      enabled: tpl.id === 'flat' ? false : true,
      preset: tpl.id,
      bands: [...tpl.settings.bands],
    });
  };

  const handleSaveNewTemplate = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newTemplateName.trim();
    if (!clean) return;
    const created = createCustomTemplate(clean, eq);
    const next = [...templates, created];
    persistTemplates(next);
    onChange({ ...created.settings, bands: [...created.settings.bands] });
    setNewTemplateName('');
    setIsSavingNew(false);
  };

  const handleUpdateCurrentTemplate = () => {
    if (!activeTemplate) return;
    const next = updateTemplateSettings(templates, activeTemplate.id, eq);
    persistTemplates(next);
    onChange({
      ...eq,
      enabled: activeTemplate.id === 'flat' ? eq.enabled : true,
      preset: activeTemplate.id,
    });
  };

  const handleDeleteTemplate = (id: string) => {
    const next = deleteEqTemplate(templates, id);
    persistTemplates(next);
    if (eq.preset === id) {
      onChange({ ...eq, preset: 'custom' });
    }
  };

  const handleRestoreDefaults = () => {
    const next = resetDefaultEqTemplates(templates);
    persistTemplates(next);
  };

  const updateBand = useCallback(
    (index: number, db: number) => {
      const nextBands: [number, number, number, number, number] = [...eq.bands];
      nextBands[index] = clamp(Math.round(db * 2) / 2, -12, 12);
      onChange({
        ...eq,
        enabled: true,
        preset: resolvedEditPreset,
        bands: nextBands,
      });
    },
    [eq, onChange, resolvedEditPreset],
  );

  // Draw EQ Frequency Response Graph
  const drawGraph = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const styles = getComputedStyle(document.documentElement);
    const readVar = (name: string, fallback: string) =>
      styles.getPropertyValue(name).trim() || fallback;

    const bgApp = readVar('--bg-app', '#0b0f17');
    const borderSubtle = readVar('--border-subtle', '#243044');
    const textMuted = readVar('--text-muted', '#94a3b8');
    const textPrimary = readVar('--text-primary', '#f1f5f9');
    const accentPrimary = readVar('--accent-primary', '#38bdf8');
    const accentLoop = readVar('--accent-loop', '#f59e0b');

    const w = rect.width;
    const h = rect.height;
    const plotW = Math.max(40, w - PAD_LEFT - PAD_RIGHT);
    const plotH = Math.max(40, h - PAD_TOP - PAD_BOTTOM);

    const freqToX = (f: number) => PAD_LEFT + freqToNormX(f) * plotW;
    const dbToY = (db: number) => PAD_TOP + dbToNormY(clamp(db, EQ_MIN_DB, EQ_MAX_DB)) * plotH;
    const zeroY = dbToY(0);

    // Background
    ctx.fillStyle = bgApp;
    ctx.fillRect(0, 0, w, h);

    // Subtle filter rolloff shaded regions
    if (eq.enabled && eq.hpfEnabled) {
      const hpfX = freqToX(eq.hpfFreq);
      ctx.fillStyle = 'rgba(245, 158, 11, 0.08)';
      ctx.fillRect(PAD_LEFT, PAD_TOP, Math.max(0, hpfX - PAD_LEFT), plotH);
    }
    if (eq.enabled && eq.lpfEnabled) {
      const lpfX = freqToX(eq.lpfFreq);
      ctx.fillStyle = 'rgba(245, 158, 11, 0.08)';
      ctx.fillRect(lpfX, PAD_TOP, Math.max(0, PAD_LEFT + plotW - lpfX), plotH);
    }

    // Horizontal dB grid
    ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const db of GRAPH_GRID_DBS) {
      const y = dbToY(db);
      ctx.strokeStyle = db === 0 ? '#475569' : borderSubtle;
      ctx.lineWidth = db === 0 ? 1.2 : 1;
      ctx.beginPath();
      ctx.moveTo(PAD_LEFT, y);
      ctx.lineTo(PAD_LEFT + plotW, y);
      ctx.stroke();

      ctx.fillStyle = db === 0 ? textPrimary : textMuted;
      const lbl = db > 0 ? `+${db}` : String(db);
      ctx.fillText(lbl, PAD_LEFT - 6, y);
    }

    // Vertical log-frequency grid
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const [f, label] of GRAPH_GRID_FREQS) {
      const x = freqToX(f);
      ctx.strokeStyle = borderSubtle;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, PAD_TOP);
      ctx.lineTo(x, PAD_TOP + plotH);
      ctx.stroke();

      ctx.fillStyle = textMuted;
      ctx.fillText(label, x, PAD_TOP + plotH + 5);
    }

    // Combined Frequency Response Curve
    const numSamples = Math.max(120, Math.min(300, Math.round(plotW / 2)));
    const freqs: number[] = [];
    for (let i = 0; i <= numSamples; i++) {
      freqs.push(normXToFreq(i / numSamples));
    }
    const dbCurve = computeRawEqCurve(eq, freqs);

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD_LEFT, PAD_TOP, plotW, plotH);
    ctx.clip();

    if (eq.enabled) {
      // Translucent fill under/over 0 dB line
      const grad = ctx.createLinearGradient(0, PAD_TOP, 0, PAD_TOP + plotH);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.28)');
      grad.addColorStop(0.5, 'rgba(56, 189, 248, 0.08)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0.24)');

      ctx.beginPath();
      ctx.moveTo(freqToX(freqs[0]), zeroY);
      for (let i = 0; i < freqs.length; i++) {
        ctx.lineTo(freqToX(freqs[i]), dbToY(dbCurve[i]));
      }
      ctx.lineTo(freqToX(freqs[freqs.length - 1]), zeroY);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Main EQ stroke
      ctx.beginPath();
      for (let i = 0; i < freqs.length; i++) {
        const x = freqToX(freqs[i]);
        const y = dbToY(dbCurve[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = accentPrimary;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    } else {
      // Dimmed dashed preview when bypassed
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      for (let i = 0; i < freqs.length; i++) {
        const x = freqToX(freqs[i]);
        const y = dbToY(dbCurve[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    // Helper for drawing interactive handles
    const isTargetMatch = (a: DragTarget | null, b: DragTarget) => {
      if (!a || a.kind !== b.kind) return false;
      return a.kind === 'band' && b.kind === 'band' ? a.index === b.index : true;
    };

    const drawNode = (
      x: number,
      y: number,
      color: string,
      isOn: boolean,
      target: DragTarget,
      label?: string,
    ) => {
      const highlighted =
        isTargetMatch(activeDragTarget, target) || isTargetMatch(hoveredTarget, target);

      if (highlighted) {
        ctx.beginPath();
        ctx.arc(x, y, 10, 0, Math.PI * 2);
        ctx.fillStyle = `${color}33`;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(x, y, highlighted ? 6.5 : 5.5, 0, Math.PI * 2);
      ctx.fillStyle = isOn ? color : '#334155';
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = isOn ? '#f8fafc' : '#64748b';
      ctx.stroke();

      if (label) {
        ctx.font = 'bold 12px ui-sans-serif, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = isOn ? color : textMuted;
        ctx.fillText(label, x, y - 9);
      }
    };

    // Draw HPF & LPF handles along 0 dB line
    drawNode(
      freqToX(eq.hpfFreq),
      zeroY,
      accentLoop,
      eq.enabled && eq.hpfEnabled,
      { kind: 'hpf' },
      'HPF',
    );
    drawNode(
      freqToX(eq.lpfFreq),
      zeroY,
      accentLoop,
      eq.enabled && eq.lpfEnabled,
      { kind: 'lpf' },
      'LPF',
    );

    // Draw 5 EQ band handles
    for (let i = 0; i < EQ_BAND_FREQS.length; i++) {
      const bx = freqToX(EQ_BAND_FREQS[i]);
      const by = dbToY(eq.bands[i] ?? 0);
      drawNode(bx, by, accentPrimary, eq.enabled, { kind: 'band', index: i });
    }

    // Bypassed indicator pill
    if (!eq.enabled) {
      ctx.font = 'bold 12px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillStyle = textMuted;
      ctx.fillText('BYPASSED', PAD_LEFT + plotW - 6, PAD_TOP + 4);
    }
  }, [activeDragTarget, eq, hoveredTarget]);

  useEffect(() => {
    drawGraph();
  }, [drawGraph]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => drawGraph());
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [drawGraph]);

  const getNodePositions = useCallback(
    (rect: DOMRect): Array<{ target: DragTarget; x: number; y: number }> => {
      const plotW = Math.max(40, rect.width - PAD_LEFT - PAD_RIGHT);
      const plotH = Math.max(40, rect.height - PAD_TOP - PAD_BOTTOM);
      const freqToX = (f: number) => PAD_LEFT + freqToNormX(f) * plotW;
      const dbToY = (db: number) => PAD_TOP + dbToNormY(clamp(db, EQ_MIN_DB, EQ_MAX_DB)) * plotH;
      const zeroY = dbToY(0);

      const nodes: Array<{ target: DragTarget; x: number; y: number }> = [
        { target: { kind: 'hpf' }, x: freqToX(eq.hpfFreq), y: zeroY },
        { target: { kind: 'lpf' }, x: freqToX(eq.lpfFreq), y: zeroY },
      ];
      for (let i = 0; i < EQ_BAND_FREQS.length; i++) {
        nodes.push({
          target: { kind: 'band', index: i },
          x: freqToX(EQ_BAND_FREQS[i]),
          y: dbToY(eq.bands[i] ?? 0),
        });
      }
      return nodes;
    },
    [eq.bands, eq.hpfFreq, eq.lpfFreq],
  );

  const findNearestNode = useCallback(
    (clientX: number, clientY: number): DragTarget | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;

      let best: DragTarget | null = null;
      let bestDistSq = 16 * 16;
      for (const node of getNodePositions(rect)) {
        const dx = x - node.x;
        const dy = y - node.y;
        const distSq = dx * dx + dy * dy;
        if (distSq <= bestDistSq) {
          bestDistSq = distSq;
          best = node.target;
        }
      }
      return best;
    },
    [getNodePositions],
  );

  const applyDragMove = useCallback(
    (target: DragTarget, clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const plotW = Math.max(40, rect.width - PAD_LEFT - PAD_RIGHT);
      const plotH = Math.max(40, rect.height - PAD_TOP - PAD_BOTTOM);

      if (target.kind === 'hpf') {
        const normX = clamp((clientX - rect.left - PAD_LEFT) / plotW, 0, 1);
        const freq = clamp(Math.round(normXToFreq(normX)), 20, 1000);
        onChange({
          ...eq,
          enabled: true,
          preset: resolvedEditPreset,
          hpfEnabled: true,
          hpfFreq: freq,
        });
      } else if (target.kind === 'lpf') {
        const normX = clamp((clientX - rect.left - PAD_LEFT) / plotW, 0, 1);
        const freq = clamp(Math.round(normXToFreq(normX)), 1000, 20000);
        onChange({
          ...eq,
          enabled: true,
          preset: resolvedEditPreset,
          lpfEnabled: true,
          lpfFreq: freq,
        });
      } else {
        const normY = clamp((clientY - rect.top - PAD_TOP) / plotH, 0, 1);
        const db = normYToDb(normY);
        updateBand(target.index, db);
      }
    },
    [eq, onChange, resolvedEditPreset, updateBand],
  );

  const activeTooltip = useMemo(() => {
    const target = activeDragTarget ?? hoveredTarget;
    if (!target) return null;
    if (target.kind === 'hpf') {
      return `HPF · ${eq.hpfFreq} Hz ${eq.hpfEnabled ? '' : '(OFF)'}`.trim();
    }
    if (target.kind === 'lpf') {
      return `LPF · ${formatFreqShort(eq.lpfFreq)} ${eq.lpfEnabled ? '' : '(OFF)'}`.trim();
    }
    const idx = target.index;
    return `${EQ_BAND_LABELS[idx]} · ${formatDb(eq.bands[idx] ?? 0)}`;
  }, [activeDragTarget, eq.bands, eq.hpfEnabled, eq.hpfFreq, eq.lpfEnabled, eq.lpfFreq, hoveredTarget]);

  return (
    <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
      {/* Top Bar: Bypass + Local Templates + Save/Update/Defaults */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => onChange({ ...eq, enabled: !eq.enabled })}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border transition cursor-pointer ${
              eq.enabled
                ? 'bg-[var(--accent-pin)] text-slate-950 border-transparent'
                : 'bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            <span>{eq.enabled ? 'EQ Active' : 'Bypassed'}</span>
          </button>

          <div className="flex flex-wrap items-center gap-1">
            {templates.map((tpl) => {
              const isSelected = eq.preset === tpl.id;
              const modified = isSelected && isActiveTemplateModified;
              return (
                <div
                  key={tpl.id}
                  className={`inline-flex items-center rounded-md border text-xs transition ${
                    isSelected
                      ? 'bg-[var(--accent-primary)] text-slate-950 border-transparent font-semibold'
                      : 'bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className="inline-flex items-center gap-1 px-2 py-1 cursor-pointer"
                  >
                    <span>{tpl.name}</span>
                    {modified && (
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-amber-950"
                        title="Unsaved tweaks to this template"
                      />
                    )}
                  </button>
                  {tpl.id !== 'flat' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteTemplate(tpl.id);
                      }}
                      className={`pr-1.5 pl-0.5 py-1 cursor-pointer opacity-70 hover:opacity-100 ${
                        isSelected ? 'text-slate-950' : 'text-[var(--text-muted)] hover:text-[var(--accent-danger)]'
                      }`}
                      title={`Delete template "${tpl.name}"`}
                      aria-label={`Delete template ${tpl.name}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}

            {eq.preset === 'custom' && (
              <span className="px-2 py-1 rounded-md text-xs font-medium bg-[var(--bg-elevated)] text-[var(--accent-primary)] border border-[var(--border-subtle)]">
                Custom
              </span>
            )}
          </div>

          {activeTemplate && isActiveTemplateModified && (
            <button
              type="button"
              onClick={handleUpdateCurrentTemplate}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium bg-[var(--bg-elevated)] text-[var(--accent-loop)] border border-amber-500/50 hover:border-amber-400 cursor-pointer"
              title={`Save current curve into "${activeTemplate.name}"`}
            >
              <Save className="w-3 h-3" />
              <span>Update</span>
            </button>
          )}

          {!isSavingNew ? (
            <button
              type="button"
              onClick={() => setIsSavingNew(true)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium bg-[var(--bg-app)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-[var(--accent-primary)] cursor-pointer"
              title="Save current EQ curve as a new local template"
            >
              <BookmarkPlus className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
              <span>Save As</span>
            </button>
          ) : (
            <form onSubmit={handleSaveNewTemplate} className="inline-flex items-center gap-1">
              <input
                type="text"
                autoFocus
                value={newTemplateName}
                onChange={(e) => setNewTemplateName(e.target.value)}
                placeholder="Template name..."
                maxLength={28}
                className="w-32 px-2 py-1 rounded-md text-xs bg-[var(--bg-app)] border border-[var(--accent-primary)] text-[var(--text-primary)] placeholder:text-slate-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!newTemplateName.trim()}
                className="p-1 rounded-md bg-[var(--accent-primary)] text-slate-950 disabled:opacity-40 cursor-pointer"
                title="Save template"
                aria-label="Confirm save template"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsSavingNew(false);
                  setNewTemplateName('');
                }}
                className="p-1 rounded-md bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-muted)] cursor-pointer"
                title="Cancel"
                aria-label="Cancel save template"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </form>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onChange(createDefaultEqSettings())}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--bg-app)] text-[var(--text-muted)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
            title="Reset current song EQ to Flat"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset</span>
          </button>
          <button
            type="button"
            onClick={handleRestoreDefaults}
            className="px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--bg-app)] text-[var(--text-muted)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
            title="Restore built-in templates (keeps custom templates)"
          >
            Defaults
          </button>
        </div>
      </div>

      {/* Interactive Frequency Response Graph */}
      <div className="relative rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] overflow-hidden">
        <canvas
          ref={canvasRef}
          onPointerDown={(e) => {
            const hit = findNearestNode(e.clientX, e.clientY);
            if (!hit) return;
            dragTargetRef.current = hit;
            setActiveDragTarget(hit);
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (dragTargetRef.current) {
              applyDragMove(dragTargetRef.current, e.clientX, e.clientY);
              return;
            }
            setHoveredTarget(findNearestNode(e.clientX, e.clientY));
          }}
          onPointerUp={() => {
            dragTargetRef.current = null;
            setActiveDragTarget(null);
          }}
          onPointerCancel={() => {
            dragTargetRef.current = null;
            setActiveDragTarget(null);
          }}
          onPointerLeave={() => {
            if (!dragTargetRef.current) setHoveredTarget(null);
          }}
          onDoubleClick={(e) => {
            const hit = findNearestNode(e.clientX, e.clientY);
            if (!hit) return;
            if (hit.kind === 'hpf') {
              onChange({
                ...eq,
                enabled: true,
                preset: resolvedEditPreset,
                hpfEnabled: !eq.hpfEnabled,
              });
            } else if (hit.kind === 'lpf') {
              onChange({
                ...eq,
                enabled: true,
                preset: resolvedEditPreset,
                lpfEnabled: !eq.lpfEnabled,
              });
            } else {
              updateBand(hit.index, 0);
            }
          }}
          className={`w-full h-44 sm:h-48 block touch-none ${
            activeDragTarget || hoveredTarget ? 'cursor-grab' : 'cursor-crosshair'
          }`}
          aria-label="Interactive EQ frequency response graph"
        />
        {activeTooltip && (
          <div className="pointer-events-none absolute top-2 left-10 px-2 py-0.5 rounded bg-[var(--bg-card)]/95 border border-[var(--border-subtle)] font-mono tabular-nums text-xs text-[var(--text-primary)] shadow">
            {activeTooltip}
          </div>
        )}
      </div>

      {/* Compact 7-Column Control Strip: HPF | 5 Vertical Band Faders | LPF */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
        {/* HPF Column */}
        <div className="flex flex-col justify-between gap-2 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg p-2.5">
          <div className="flex items-center justify-between gap-1 text-xs">
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...eq,
                  enabled: true,
                  preset: resolvedEditPreset,
                  hpfEnabled: !eq.hpfEnabled,
                })
              }
              className={`px-2 py-0.5 rounded font-semibold border cursor-pointer ${
                eq.hpfEnabled && eq.enabled
                  ? 'bg-[var(--accent-loop)] text-slate-950 border-transparent'
                  : 'bg-[var(--bg-card)] text-[var(--text-muted)] border-[var(--border-subtle)]'
              }`}
            >
              HPF {eq.hpfEnabled ? 'ON' : 'OFF'}
            </button>
          </div>
          <div className="text-center font-mono tabular-nums text-xs text-[var(--text-primary)]">
            {eq.hpfFreq} Hz
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={0.5}
            value={hpfFreqToSlider(eq.hpfFreq)}
            onChange={(e) =>
              onChange({
                ...eq,
                enabled: true,
                preset: resolvedEditPreset,
                hpfEnabled: true,
                hpfFreq: sliderToHpfFreq(Number(e.target.value)),
              })
            }
            className="w-full accent-[var(--accent-loop)] cursor-pointer"
            aria-label="High-pass filter frequency"
          />
        </div>

        {/* 5 Vertical EQ Band Faders */}
        {EQ_BAND_LABELS.map((label, idx) => (
          <VerticalBandFader
            key={label}
            label={label}
            db={eq.bands[idx] ?? 0}
            active={eq.enabled}
            onChange={(nextDb) => updateBand(idx, nextDb)}
          />
        ))}

        {/* LPF Column */}
        <div className="flex flex-col justify-between gap-2 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg p-2.5 col-span-2 sm:col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between gap-1 text-xs">
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...eq,
                  enabled: true,
                  preset: resolvedEditPreset,
                  lpfEnabled: !eq.lpfEnabled,
                })
              }
              className={`px-2 py-0.5 rounded font-semibold border cursor-pointer ${
                eq.lpfEnabled && eq.enabled
                  ? 'bg-[var(--accent-loop)] text-slate-950 border-transparent'
                  : 'bg-[var(--bg-card)] text-[var(--text-muted)] border-[var(--border-subtle)]'
              }`}
            >
              LPF {eq.lpfEnabled ? 'ON' : 'OFF'}
            </button>
          </div>
          <div className="text-center font-mono tabular-nums text-xs text-[var(--text-primary)]">
            {formatFreqShort(eq.lpfFreq)}
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={0.5}
            value={lpfFreqToSlider(eq.lpfFreq)}
            onChange={(e) =>
              onChange({
                ...eq,
                enabled: true,
                preset: resolvedEditPreset,
                lpfEnabled: true,
                lpfFreq: sliderToLpfFreq(Number(e.target.value)),
              })
            }
            className="w-full accent-[var(--accent-loop)] cursor-pointer"
            aria-label="Low-pass filter frequency"
          />
        </div>
      </div>
    </div>
  );
}
