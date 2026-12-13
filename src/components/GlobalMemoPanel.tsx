import { memo } from 'react';
import type { SongMemo } from '../types/project';

interface GlobalMemoPanelProps {
  memo: SongMemo;
  onChange: (nextMemo: SongMemo) => void;
}

export const GlobalMemoPanel = memo(function GlobalMemoPanel({ memo, onChange }: GlobalMemoPanelProps) {
  const updateField = (field: keyof SongMemo, value: string) => {
    onChange({ ...memo, [field]: value });
  };

  return (
    <section className="lg:col-span-5 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-xl p-3 sm:p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">Global Song Memo</h2>
        <span className="text-xs text-[var(--text-muted)]">Key, mode &amp; general notes</span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
        <label className="space-y-1">
          <span className="block text-xs text-[var(--text-muted)]">Key</span>
          <input
            type="text"
            value={memo.key}
            placeholder="e.g. G minor"
            onChange={(e) => updateField('key', e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-slate-500 focus:outline-none focus:border-[var(--accent-primary)]"
          />
        </label>

        <label className="space-y-1 col-span-1 sm:col-span-2">
          <span className="block text-xs text-[var(--text-muted)]">Mode / Scale</span>
          <input
            type="text"
            value={memo.mode}
            placeholder="e.g. Dorian / Harmonic Minor"
            onChange={(e) => updateField('mode', e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-slate-500 focus:outline-none focus:border-[var(--accent-primary)]"
          />
        </label>

        <label className="space-y-1 col-span-2 sm:col-span-1">
          <span className="block text-xs text-[var(--text-muted)]">Tuning</span>
          <input
            type="text"
            value={memo.tuning}
            placeholder="E A D G B E"
            onChange={(e) => updateField('tuning', e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-slate-500 focus:outline-none focus:border-[var(--accent-primary)]"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-xs text-[var(--text-muted)]">Capo</span>
          <input
            type="text"
            value={memo.capo}
            placeholder="0"
            onChange={(e) => updateField('capo', e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-slate-500 focus:outline-none focus:border-[var(--accent-primary)]"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-xs text-[var(--text-muted)]">BPM</span>
          <input
            type="text"
            value={memo.bpm}
            placeholder="e.g. 96"
            onChange={(e) => updateField('bpm', e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-slate-500 focus:outline-none focus:border-[var(--accent-primary)]"
          />
        </label>
      </div>

      <label className="space-y-1 flex-1 flex flex-col">
        <span className="block text-xs text-[var(--text-muted)]">Practice Notes</span>
        <textarea
          rows={7}
          value={memo.notes}
          placeholder="Jot down chord progressions, voicings, fingerings, or tricky phrasing..."
          onChange={(e) => updateField('notes', e.target.value)}
          className="w-full flex-1 px-2.5 py-2 rounded-lg text-xs leading-relaxed bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-slate-500 focus:outline-none focus:border-[var(--accent-primary)] resize-y"
        />
      </label>
    </section>
  );
});
