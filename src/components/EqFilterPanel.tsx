import { Power, RotateCcw } from 'lucide-react';
import {
  EQ_BAND_LABELS,
  EQ_PRESETS,
  createDefaultEqSettings,
  type EqPresetId,
  type EqSettings,
} from '../audio/eqPresets';
import { clamp } from '../utils/time';

interface EqFilterPanelProps {
  eq: EqSettings;
  onChange: (nextEq: EqSettings) => void;
}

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

export function EqFilterPanel({ eq, onChange }: EqFilterPanelProps) {
  const applyPreset = (presetId: Exclude<EqPresetId, 'custom'>) => {
    const found = EQ_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    onChange({
      ...found.settings,
      bands: [...found.settings.bands],
    });
  };

  const updateBand = (index: number, db: number) => {
    const nextBands: [number, number, number, number, number] = [...eq.bands];
    nextBands[index] = clamp(db, -12, 12);
    onChange({
      ...eq,
      enabled: true,
      preset: 'custom',
      bands: nextBands,
    });
  };

  return (
    <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
      {/* Rack Header: Active/Bypass + Presets + Reset */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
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
            {EQ_PRESETS.map((preset) => {
              const isSelected = eq.preset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset.id)}
                  className={`px-2 py-1 rounded-md text-xs font-medium border transition cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--accent-primary)] text-slate-950 border-transparent font-semibold'
                      : 'bg-[var(--bg-app)] text-[var(--text-muted)] border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
            {eq.preset === 'custom' && (
              <span className="px-2 py-1 rounded-md text-xs font-medium bg-[var(--bg-elevated)] text-[var(--accent-primary)] border border-[var(--border-subtle)]">
                Custom
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => onChange(createDefaultEqSettings())}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--bg-app)] text-[var(--text-muted)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" />
          <span>Reset EQ</span>
        </button>
      </div>

      {/* Filters + 5-Band EQ Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* HPF & LPF Controls */}
        <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2.5 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg p-3">
          {/* High-Pass Filter */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...eq,
                    enabled: true,
                    preset: 'custom',
                    hpfEnabled: !eq.hpfEnabled,
                  })
                }
                className={`px-2 py-0.5 rounded font-medium border cursor-pointer ${
                  eq.hpfEnabled && eq.enabled
                    ? 'bg-[var(--accent-primary)] text-slate-950 border-transparent'
                    : 'bg-[var(--bg-card)] text-[var(--text-muted)] border-[var(--border-subtle)]'
                }`}
              >
                HPF {eq.hpfEnabled ? 'ON' : 'OFF'}
              </button>
              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                {eq.hpfFreq} Hz
              </span>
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
                  preset: 'custom',
                  hpfEnabled: true,
                  hpfFreq: sliderToHpfFreq(Number(e.target.value)),
                })
              }
              className="w-full accent-[var(--accent-primary)] cursor-pointer"
              aria-label="High-pass filter frequency"
            />
          </div>

          {/* Low-Pass Filter */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...eq,
                    enabled: true,
                    preset: 'custom',
                    lpfEnabled: !eq.lpfEnabled,
                  })
                }
                className={`px-2 py-0.5 rounded font-medium border cursor-pointer ${
                  eq.lpfEnabled && eq.enabled
                    ? 'bg-[var(--accent-primary)] text-slate-950 border-transparent'
                    : 'bg-[var(--bg-card)] text-[var(--text-muted)] border-[var(--border-subtle)]'
                }`}
              >
                LPF {eq.lpfEnabled ? 'ON' : 'OFF'}
              </button>
              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                {(eq.lpfFreq / 1000).toFixed(1)} kHz
              </span>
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
                  preset: 'custom',
                  lpfEnabled: true,
                  lpfFreq: sliderToLpfFreq(Number(e.target.value)),
                })
              }
              className="w-full accent-[var(--accent-primary)] cursor-pointer"
              aria-label="Low-pass filter frequency"
            />
          </div>
        </div>

        {/* 5-Band EQ */}
        <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-5 gap-2.5 bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg p-3">
          {EQ_BAND_LABELS.map((label, idx) => {
            const db = eq.bands[idx] ?? 0;
            const formatted = db > 0 ? `+${db.toFixed(1)}` : db.toFixed(1);
            return (
              <div key={label} className="flex flex-col justify-between gap-1.5">
                <div className="flex items-center justify-between sm:flex-col sm:items-start gap-1 text-xs">
                  <span className="text-[var(--text-muted)] font-mono">{label}</span>
                  <button
                    type="button"
                    onClick={() => updateBand(idx, 0)}
                    className={`font-mono tabular-nums text-xs cursor-pointer hover:underline ${
                      db !== 0 && eq.enabled
                        ? 'text-[var(--accent-primary)] font-semibold'
                        : 'text-[var(--text-primary)]'
                    }`}
                    title="Click to reset band to 0.0 dB"
                  >
                    {formatted} dB
                  </button>
                </div>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={0.5}
                  value={db}
                  onChange={(e) => updateBand(idx, Number(e.target.value))}
                  className="w-full accent-[var(--accent-primary)] cursor-pointer"
                  aria-label={`${label} EQ gain`}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
