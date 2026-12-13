import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkPlus, Check, Plus, Power, RotateCcw, Save, Trash2, X } from 'lucide-react';
import {
  EQ_MAX_DB,
  EQ_MIN_DB,
  computeRawEqCurve,
  computeSingleBandCurve,
  dbToNormY,
  freqToNormX,
  normXToFreq,
  normYToDb,
} from '../audio/eqMath';
import {
  MAX_EQ_BANDS,
  cloneEqSettings,
  createDefaultEqSettings,
  createEqBand,
  type EqBand,
  type EqBandType,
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

type NodeSelection =
  | { kind: 'hpf' }
  | { kind: 'lpf' }
  | { kind: 'band'; id: string };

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
const CANDIDATE_FREQS = [1000, 400, 3200, 160, 6000, 1400, 200, 10000];

const PAD_LEFT = 34;
const PAD_RIGHT = 14;
const PAD_TOP = 14;
const PAD_BOTTOM = 22;

function logToSlider(val: number, min: number, max: number): number {
  return clamp((Math.log(clamp(val, min, max) / min) / Math.log(max / min)) * 100, 0, 100);
}

function sliderToLog(pos: number, min: number, max: number): number {
  return min * Math.pow(max / min, clamp(pos, 0, 100) / 100);
}

function formatFreqShort(freq: number): string {
  if (freq >= 1000) {
    const k = freq / 1000;
    return `${k >= 10 ? k.toFixed(1).replace(/\.0$/, '') : k.toFixed(2).replace(/\.?0+$/, '')} kHz`;
  }
  return `${Math.round(freq)} Hz`;
}

function formatDb(db: number): string {
  if (Math.abs(db) < 0.05) return '0.0 dB';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

function selectionMatches(a: NodeSelection | null, b: NodeSelection): boolean {
  if (!a || a.kind !== b.kind) return false;
  return a.kind === 'band' && b.kind === 'band' ? a.id === b.id : true;
}

export const EqFilterPanel = memo(function EqFilterPanel({ eq, onChange }: EqFilterPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragTargetRef = useRef<NodeSelection | null>(null);
  const hoveredTargetRef = useRef<NodeSelection | null>(null);

  const [templates, setTemplates] = useState<EqTemplate[]>(() => loadEqTemplates());
  const [selectedNode, setSelectedNode] = useState<NodeSelection | null>(() =>
    eq.bands[0] ? { kind: 'band', id: eq.bands[0].id } : { kind: 'hpf' },
  );
  const [hoveredNode, setHoveredNode] = useState<NodeSelection | null>(null);
  const [draggingNode, setDraggingNode] = useState<NodeSelection | null>(null);
  const [isSavingNew, setIsSavingNew] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState('');

  hoveredTargetRef.current = hoveredNode;

  // Keep selectedNode valid when bands are added/removed/switched via templates
  useEffect(() => {
    if (selectedNode?.kind === 'band') {
      const exists = eq.bands.some((b) => b.id === selectedNode.id);
      if (!exists) {
        setSelectedNode(eq.bands[0] ? { kind: 'band', id: eq.bands[0].id } : null);
      }
    } else if (!selectedNode && eq.bands[0]) {
      setSelectedNode({ kind: 'band', id: eq.bands[0].id });
    }
  }, [eq.bands, selectedNode]);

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

  const resolvedEditPreset = useMemo(() => {
    if (eq.preset !== 'flat' && templates.some((t) => t.id === eq.preset)) {
      return eq.preset;
    }
    return 'custom';
  }, [eq.preset, templates]);

  const applyTemplate = (tpl: EqTemplate) => {
    const cloned = cloneEqSettings(tpl.settings);
    onChange({
      ...cloned,
      enabled: tpl.id === 'flat' ? false : true,
      preset: tpl.id,
    });
    if (cloned.bands[0]) {
      setSelectedNode({ kind: 'band', id: cloned.bands[0].id });
    }
  };

  const handleSaveNewTemplate = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newTemplateName.trim();
    if (!clean) return;
    const created = createCustomTemplate(clean, eq);
    persistTemplates([...templates, created]);
    onChange(cloneEqSettings(created.settings));
    setNewTemplateName('');
    setIsSavingNew(false);
  };

  const handleUpdateCurrentTemplate = () => {
    if (!activeTemplate) return;
    const next = updateTemplateSettings(templates, activeTemplate.id, eq);
    persistTemplates(next);
    onChange({
      ...cloneEqSettings(eq),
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
    persistTemplates(resetDefaultEqTemplates(templates));
  };

  const updateBand = useCallback(
    (bandId: string, patch: Partial<EqBand>, autoEnable = true) => {
      onChange({
        ...eq,
        enabled: autoEnable ? true : eq.enabled,
        preset: resolvedEditPreset,
        bands: eq.bands.map((b) =>
          b.id === bandId
            ? {
                ...b,
                ...patch,
                freq: clamp(Math.round(patch.freq ?? b.freq), 20, 20000),
                gain: clamp(Math.round((patch.gain ?? b.gain) * 2) / 2, -12, 12),
                q: clamp(Math.round((patch.q ?? b.q) * 10) / 10, 0.3, 12),
              }
            : b,
        ),
      });
    },
    [eq, onChange, resolvedEditPreset],
  );

  const addBand = useCallback(
    (freq?: number, gain = 0) => {
      if (eq.bands.length >= MAX_EQ_BANDS) return;
      const chosenFreq =
        freq ??
        (CANDIDATE_FREQS.find((cf) =>
          eq.bands.every((b) => Math.abs(Math.log2(b.freq / cf)) > 0.35),
        ) ??
          1000);
      const newBand = createEqBand({
        type: 'peaking',
        freq: chosenFreq,
        gain,
        q: 1.4,
        enabled: true,
      });
      onChange({
        ...eq,
        enabled: true,
        preset: resolvedEditPreset,
        bands: [...eq.bands, newBand],
      });
      setSelectedNode({ kind: 'band', id: newBand.id });
    },
    [eq, onChange, resolvedEditPreset],
  );

  const removeBand = useCallback(
    (bandId: string) => {
      const idx = eq.bands.findIndex((b) => b.id === bandId);
      const remaining = eq.bands.filter((b) => b.id !== bandId);
      onChange({
        ...eq,
        preset: resolvedEditPreset,
        bands: remaining,
      });
      if (selectedNode?.kind === 'band' && selectedNode.id === bandId) {
        const nextBand = remaining[Math.min(idx, remaining.length - 1)] ?? null;
        setSelectedNode(nextBand ? { kind: 'band', id: nextBand.id } : null);
      }
    },
    [eq, onChange, resolvedEditPreset, selectedNode],
  );

  // Mouse wheel over a hovered band node adjusts Q cleanly
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      const hovered = hoveredTargetRef.current;
      if (!hovered || hovered.kind !== 'band') return;
      const band = eq.bands.find((b) => b.id === hovered.id);
      if (!band || band.type !== 'peaking') return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      updateBand(band.id, { q: band.q * factor });
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [eq.bands, updateBand]);

  // Draw Interactive 2D Frequency Response Graph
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

    ctx.fillStyle = bgApp;
    ctx.fillRect(0, 0, w, h);

    // Filter cut shaded zones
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

    // dB grid lines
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
      ctx.fillText(db > 0 ? `+${db}` : String(db), PAD_LEFT - 6, y);
    }

    // Log frequency grid lines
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

    const numSamples = Math.max(140, Math.min(320, Math.round(plotW / 2)));
    const freqs: number[] = [];
    for (let i = 0; i <= numSamples; i++) {
      freqs.push(normXToFreq(i / numSamples));
    }
    const dbCurve = computeRawEqCurve(eq, freqs);

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD_LEFT, PAD_TOP, plotW, plotH);
    ctx.clip();

    // Draw selected individual band response fill so Q/type shape is clearly visible
    if (eq.enabled && selectedNode?.kind === 'band') {
      const selBand = eq.bands.find((b) => b.id === selectedNode.id);
      if (selBand && selBand.enabled && Math.abs(selBand.gain) >= 0.1) {
        const singleCurve = computeSingleBandCurve(selBand, freqs);
        ctx.beginPath();
        ctx.moveTo(freqToX(freqs[0]), zeroY);
        for (let i = 0; i < freqs.length; i++) {
          ctx.lineTo(freqToX(freqs[i]), dbToY(singleCurve[i]));
        }
        ctx.lineTo(freqToX(freqs[freqs.length - 1]), zeroY);
        ctx.closePath();
        ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
        ctx.fill();
      }
    }

    // Combined EQ Curve
    if (eq.enabled) {
      const grad = ctx.createLinearGradient(0, PAD_TOP, 0, PAD_TOP + plotH);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.24)');
      grad.addColorStop(0.5, 'rgba(56, 189, 248, 0.05)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0.2)');

      ctx.beginPath();
      ctx.moveTo(freqToX(freqs[0]), zeroY);
      for (let i = 0; i < freqs.length; i++) {
        ctx.lineTo(freqToX(freqs[i]), dbToY(dbCurve[i]));
      }
      ctx.lineTo(freqToX(freqs[freqs.length - 1]), zeroY);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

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

    const drawNode = (
      x: number,
      y: number,
      color: string,
      isOn: boolean,
      target: NodeSelection,
      label: string,
      isFilter = false,
    ) => {
      const isSelected = selectionMatches(selectedNode, target);
      const isActiveHover =
        selectionMatches(draggingNode, target) || selectionMatches(hoveredNode, target);

      if (isSelected || isActiveHover) {
        ctx.beginPath();
        ctx.arc(x, y, isSelected ? 12 : 10, 0, Math.PI * 2);
        ctx.fillStyle = `${color}33`;
        ctx.fill();
      }

      const radius = isFilter ? 6 : isSelected ? 9 : 8;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = isOn ? color : '#334155';
      ctx.fill();
      ctx.lineWidth = isSelected ? 2 : 1.4;
      ctx.strokeStyle = isSelected ? '#ffffff' : isOn ? '#e2e8f0' : '#64748b';
      ctx.stroke();

      if (isFilter) {
        ctx.font = 'bold 12px ui-sans-serif, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = isOn ? color : textMuted;
        ctx.fillText(label, x, y - 9);
      } else {
        ctx.font = 'bold 12px ui-sans-serif, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isOn ? '#0b0f17' : textPrimary;
        ctx.fillText(label, x, y + 0.5);
      }
    };

    // Draw HPF & LPF handles
    drawNode(
      freqToX(eq.hpfFreq),
      zeroY,
      accentLoop,
      eq.enabled && eq.hpfEnabled,
      { kind: 'hpf' },
      'HPF',
      true,
    );
    drawNode(
      freqToX(eq.lpfFreq),
      zeroY,
      accentLoop,
      eq.enabled && eq.lpfEnabled,
      { kind: 'lpf' },
      'LPF',
      true,
    );

    // Draw numbered parametric band handles
    eq.bands.forEach((band, idx) => {
      const bx = freqToX(band.freq);
      const by = dbToY(band.gain);
      drawNode(
        bx,
        by,
        accentPrimary,
        eq.enabled && band.enabled,
        { kind: 'band', id: band.id },
        String(idx + 1),
        false,
      );
    });

    if (!eq.enabled) {
      ctx.font = 'bold 12px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillStyle = textMuted;
      ctx.fillText('BYPASSED', PAD_LEFT + plotW - 6, PAD_TOP + 4);
    }
  }, [draggingNode, eq, hoveredNode, selectedNode]);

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
    (rect: DOMRect): Array<{ target: NodeSelection; x: number; y: number }> => {
      const plotW = Math.max(40, rect.width - PAD_LEFT - PAD_RIGHT);
      const plotH = Math.max(40, rect.height - PAD_TOP - PAD_BOTTOM);
      const freqToX = (f: number) => PAD_LEFT + freqToNormX(f) * plotW;
      const dbToY = (db: number) => PAD_TOP + dbToNormY(clamp(db, EQ_MIN_DB, EQ_MAX_DB)) * plotH;
      const zeroY = dbToY(0);

      const nodes: Array<{ target: NodeSelection; x: number; y: number }> = [
        { target: { kind: 'hpf' }, x: freqToX(eq.hpfFreq), y: zeroY },
        { target: { kind: 'lpf' }, x: freqToX(eq.lpfFreq), y: zeroY },
      ];
      for (const band of eq.bands) {
        nodes.push({
          target: { kind: 'band', id: band.id },
          x: freqToX(band.freq),
          y: dbToY(band.gain),
        });
      }
      return nodes;
    },
    [eq.bands, eq.hpfFreq, eq.lpfFreq],
  );

  const findNearestNode = useCallback(
    (clientX: number, clientY: number): NodeSelection | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;

      let best: NodeSelection | null = null;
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
    (target: NodeSelection, clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const plotW = Math.max(40, rect.width - PAD_LEFT - PAD_RIGHT);
      const plotH = Math.max(40, rect.height - PAD_TOP - PAD_BOTTOM);
      const normX = clamp((clientX - rect.left - PAD_LEFT) / plotW, 0, 1);

      if (target.kind === 'hpf') {
        const freq = clamp(Math.round(normXToFreq(normX)), 20, 1000);
        onChange({
          ...eq,
          enabled: true,
          preset: resolvedEditPreset,
          hpfEnabled: true,
          hpfFreq: freq,
        });
      } else if (target.kind === 'lpf') {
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
        const freq = clamp(Math.round(normXToFreq(normX)), 20, 20000);
        const gain = clamp(Math.round(normYToDb(normY) * 2) / 2, -12, 12);
        updateBand(target.id, { freq, gain, enabled: true });
      }
    },
    [eq, onChange, resolvedEditPreset, updateBand],
  );

  const activeTooltip = useMemo(() => {
    const target = draggingNode ?? hoveredNode;
    if (!target) return null;
    if (target.kind === 'hpf') {
      return `HPF · ${eq.hpfFreq} Hz ${eq.hpfEnabled ? '' : '(OFF)'}`.trim();
    }
    if (target.kind === 'lpf') {
      return `LPF · ${formatFreqShort(eq.lpfFreq)} ${eq.lpfEnabled ? '' : '(OFF)'}`.trim();
    }
    const idx = eq.bands.findIndex((b) => b.id === target.id);
    if (idx === -1) return null;
    const band = eq.bands[idx];
    const qText = band.type === 'peaking' ? ` · Q ${band.q.toFixed(1)}` : '';
    return `Band ${idx + 1} · ${formatFreqShort(band.freq)} · ${formatDb(band.gain)}${qText}`;
  }, [draggingNode, eq.bands, eq.hpfEnabled, eq.hpfFreq, eq.lpfEnabled, eq.lpfFreq, hoveredNode]);

  const selectedBandIndex =
    selectedNode?.kind === 'band'
      ? eq.bands.findIndex((b) => b.id === selectedNode.id)
      : -1;
  const selectedBand = selectedBandIndex >= 0 ? eq.bands[selectedBandIndex] : null;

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
                        isSelected
                          ? 'text-slate-950'
                          : 'text-[var(--text-muted)] hover:text-[var(--accent-danger)]'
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

      {/* Interactive 2D Frequency Response Graph */}
      <div className="relative rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] overflow-hidden">
        <canvas
          ref={canvasRef}
          onPointerDown={(e) => {
            const hit = findNearestNode(e.clientX, e.clientY);
            if (!hit) return;
            setSelectedNode(hit);
            dragTargetRef.current = hit;
            setDraggingNode(hit);
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (dragTargetRef.current) {
              applyDragMove(dragTargetRef.current, e.clientX, e.clientY);
              return;
            }
            setHoveredNode(findNearestNode(e.clientX, e.clientY));
          }}
          onPointerUp={() => {
            dragTargetRef.current = null;
            setDraggingNode(null);
          }}
          onPointerCancel={() => {
            dragTargetRef.current = null;
            setDraggingNode(null);
          }}
          onPointerLeave={() => {
            if (!dragTargetRef.current) setHoveredNode(null);
          }}
          onDoubleClick={(e) => {
            const hit = findNearestNode(e.clientX, e.clientY);
            if (hit) {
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
                updateBand(hit.id, { gain: 0 });
              }
              return;
            }

            // Double-click empty plot space to add a new peaking band
            const canvas = canvasRef.current;
            if (!canvas || eq.bands.length >= MAX_EQ_BANDS) return;
            const rect = canvas.getBoundingClientRect();
            const plotW = Math.max(40, rect.width - PAD_LEFT - PAD_RIGHT);
            const plotH = Math.max(40, rect.height - PAD_TOP - PAD_BOTTOM);
            const normX = clamp((e.clientX - rect.left - PAD_LEFT) / plotW, 0, 1);
            const normY = clamp((e.clientY - rect.top - PAD_TOP) / plotH, 0, 1);
            const freq = clamp(Math.round(normXToFreq(normX)), 20, 20000);
            const gain = clamp(Math.round(normYToDb(normY) * 2) / 2, -12, 12);
            addBand(freq, gain);
          }}
          className={`w-full h-48 sm:h-52 block touch-none ${
            draggingNode || hoveredNode ? 'cursor-grab' : 'cursor-crosshair'
          }`}
          aria-label="Interactive 2D parametric EQ graph"
        />
        {activeTooltip && (
          <div className="pointer-events-none absolute top-2 left-10 px-2 py-0.5 rounded bg-[var(--bg-card)]/95 border border-[var(--border-subtle)] font-mono tabular-nums text-xs text-[var(--text-primary)] shadow">
            {activeTooltip}
          </div>
        )}
        <div className="pointer-events-none absolute bottom-6 right-3 hidden sm:block text-xs text-[var(--text-muted)]/75">
          Drag 2D · Scroll Q · Dbl-click to add
        </div>
      </div>

      {/* Band & Filter Selector Strip */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setSelectedNode({ kind: 'hpf' })}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono border transition cursor-pointer ${
            selectedNode?.kind === 'hpf'
              ? 'bg-[var(--accent-loop)] text-slate-950 border-transparent font-semibold'
              : eq.hpfEnabled && eq.enabled
                ? 'bg-[var(--bg-app)] text-[var(--accent-loop)] border-amber-500/40'
                : 'bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-subtle)]'
          }`}
        >
          <span>HPF</span>
          <span>{eq.hpfEnabled ? `${eq.hpfFreq}Hz` : 'OFF'}</span>
        </button>

        {eq.bands.map((band, idx) => {
          const isSel = selectedNode?.kind === 'band' && selectedNode.id === band.id;
          return (
            <button
              key={band.id}
              type="button"
              onClick={() => setSelectedNode({ kind: 'band', id: band.id })}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono border transition cursor-pointer ${
                isSel
                  ? 'bg-[var(--accent-primary)] text-slate-950 border-transparent font-semibold'
                  : band.enabled
                    ? 'bg-[var(--bg-app)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--accent-primary)]'
                    : 'bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-subtle)] opacity-60'
              }`}
            >
              <span>{idx + 1}</span>
              <span>·</span>
              <span>{formatFreqShort(band.freq)}</span>
            </button>
          );
        })}

        <button
          type="button"
          disabled={eq.bands.length >= MAX_EQ_BANDS}
          onClick={() => addBand()}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-[var(--bg-elevated)] text-[var(--accent-primary)] border border-[var(--border-subtle)] hover:border-[var(--accent-primary)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          title={`Add parametric EQ band (up to ${MAX_EQ_BANDS})`}
        >
          <Plus className="w-3.5 h-3.5" />
          <span>
            Band ({eq.bands.length}/{MAX_EQ_BANDS})
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSelectedNode({ kind: 'lpf' })}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono border transition cursor-pointer ${
            selectedNode?.kind === 'lpf'
              ? 'bg-[var(--accent-loop)] text-slate-950 border-transparent font-semibold'
              : eq.lpfEnabled && eq.enabled
                ? 'bg-[var(--bg-app)] text-[var(--accent-loop)] border-amber-500/40'
                : 'bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-subtle)]'
          }`}
        >
          <span>LPF</span>
          <span>{eq.lpfEnabled ? formatFreqShort(eq.lpfFreq) : 'OFF'}</span>
        </button>
      </div>

      {/* Selected Node Precision Inspector */}
      {selectedBand ? (
        <div className="bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                Band {selectedBandIndex + 1}
              </span>

              <button
                type="button"
                onClick={() => updateBand(selectedBand.id, { enabled: !selectedBand.enabled })}
                className={`px-2 py-0.5 rounded text-xs font-medium border cursor-pointer ${
                  selectedBand.enabled
                    ? 'bg-[var(--accent-pin)] text-slate-950 border-transparent font-semibold'
                    : 'bg-[var(--bg-card)] text-[var(--text-muted)] border-[var(--border-subtle)]'
                }`}
              >
                {selectedBand.enabled ? 'ON' : 'OFF'}
              </button>

              <div className="inline-flex rounded-md border border-[var(--border-subtle)] overflow-hidden bg-[var(--bg-card)]">
                {(
                  [
                    ['peaking', 'Peak'],
                    ['lowshelf', 'Low Shelf'],
                    ['highshelf', 'High Shelf'],
                  ] as Array<[EqBandType, string]>
                ).map(([typeVal, label]) => {
                  const active = selectedBand.type === typeVal;
                  return (
                    <button
                      key={typeVal}
                      type="button"
                      onClick={() => updateBand(selectedBand.id, { type: typeVal })}
                      className={`px-2 py-0.5 text-xs font-medium cursor-pointer ${
                        active
                          ? 'bg-[var(--accent-primary)] text-slate-950 font-semibold'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              onClick={() => removeBand(selectedBand.id)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-[var(--accent-danger)] bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-red-500/60 cursor-pointer"
              title="Remove this band"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Remove</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Frequency Slider (Log 20..20000 Hz) */}
            <label className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--text-muted)]">Frequency</span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {formatFreqShort(selectedBand.freq)}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={0.25}
                value={logToSlider(selectedBand.freq, 20, 20000)}
                onChange={(e) =>
                  updateBand(selectedBand.id, {
                    freq: Math.round(sliderToLog(Number(e.target.value), 20, 20000)),
                    enabled: true,
                  })
                }
                className="w-full accent-[var(--accent-primary)] cursor-pointer"
                aria-label="Band frequency"
              />
            </label>

            {/* Gain Slider (-12..+12 dB) */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--text-muted)]">Gain</span>
                <button
                  type="button"
                  onClick={() => updateBand(selectedBand.id, { gain: 0 })}
                  className="font-mono tabular-nums text-[var(--text-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                  title="Click to zero gain"
                >
                  {formatDb(selectedBand.gain)}
                </button>
              </div>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={selectedBand.gain}
                onChange={(e) =>
                  updateBand(selectedBand.id, {
                    gain: Number(e.target.value),
                    enabled: true,
                  })
                }
                className="w-full accent-[var(--accent-primary)] cursor-pointer"
                aria-label="Band gain"
              />
            </div>

            {/* Q Slider (Log 0.3..12.0) */}
            <label className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--text-muted)]">Q (Width)</span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {selectedBand.type === 'peaking' ? selectedBand.q.toFixed(1) : 'Shelf'}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={0.5}
                disabled={selectedBand.type !== 'peaking'}
                value={logToSlider(selectedBand.q, 0.3, 12)}
                onChange={(e) =>
                  updateBand(selectedBand.id, {
                    q: Number(sliderToLog(Number(e.target.value), 0.3, 12).toFixed(1)),
                    enabled: true,
                  })
                }
                className="w-full accent-[var(--accent-primary)] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                aria-label="Band Q bandwidth"
              />
            </label>
          </div>
        </div>
      ) : selectedNode?.kind === 'hpf' ? (
        <div className="bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[var(--text-primary)]">High-Pass Filter</span>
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
                {eq.hpfEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              {eq.hpfFreq} Hz
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={0.5}
            value={logToSlider(eq.hpfFreq, 20, 1000)}
            onChange={(e) =>
              onChange({
                ...eq,
                enabled: true,
                preset: resolvedEditPreset,
                hpfEnabled: true,
                hpfFreq: Math.round(sliderToLog(Number(e.target.value), 20, 1000)),
              })
            }
            className="w-full accent-[var(--accent-loop)] cursor-pointer"
            aria-label="High-pass filter frequency"
          />
        </div>
      ) : selectedNode?.kind === 'lpf' ? (
        <div className="bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[var(--text-primary)]">Low-Pass Filter</span>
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
                {eq.lpfEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              {formatFreqShort(eq.lpfFreq)}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={0.5}
            value={logToSlider(eq.lpfFreq, 1000, 20000)}
            onChange={(e) =>
              onChange({
                ...eq,
                enabled: true,
                preset: resolvedEditPreset,
                lpfEnabled: true,
                lpfFreq: Math.round(sliderToLog(Number(e.target.value), 1000, 20000)),
              })
            }
            className="w-full accent-[var(--accent-loop)] cursor-pointer"
            aria-label="Low-pass filter frequency"
          />
        </div>
      ) : (
        <div className="bg-[var(--bg-app)] border border-dashed border-[var(--border-subtle)] rounded-lg p-3 text-center text-xs text-[var(--text-muted)]">
          No EQ bands active. Double-click the graph or click{' '}
          <span className="font-semibold text-[var(--accent-primary)]">+ Band</span> to add one.
        </div>
      )}
    </div>
  );
});
