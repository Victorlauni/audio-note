import { memo, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { TimestampLabel } from '../types/project';
import { formatTime } from '../utils/time';

interface TimestampLabelsPanelProps {
  labels: TimestampLabel[];
  currentTime: number;
  onAddLabel: (time: number, text: string) => void;
  onEditLabel: (id: string, nextText: string) => void;
  onDeleteLabel: (id: string) => void;
  onSeek: (time: number) => void;
}

export const TimestampLabelsPanel = memo(function TimestampLabelsPanel({
  labels,
  currentTime,
  onAddLabel,
  onEditLabel,
  onDeleteLabel,
  onSeek,
}: TimestampLabelsPanelProps) {
  const [draftText, setDraftText] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  const sortedLabels = useMemo(
    () => [...labels].sort((a, b) => a.time - b.time),
    [labels],
  );

  const activeLabelId = useMemo(() => {
    let found: string | null = null;
    for (const item of sortedLabels) {
      if (item.time <= currentTime + 0.1) found = item.id;
    }
    return found;
  }, [sortedLabels, currentTime]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draftText.trim();
    if (!cleaned) return;
    onAddLabel(Number(currentTime.toFixed(1)), cleaned);
    setDraftText('');
  };

  const commitEdit = (id: string) => {
    const cleaned = editingText.trim();
    if (cleaned) {
      onEditLabel(id, cleaned);
    }
    setEditingId(null);
  };

  return (
    <section className="lg:col-span-7 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-xl p-3 sm:p-4 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Timestamp Labels</h2>
          <span className="px-2 py-0.5 rounded-full text-xs font-mono tabular-nums bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
            {sortedLabels.length}
          </span>
        </div>
        <span className="text-xs text-[var(--text-muted)]">
          Press{' '}
          <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-app)] border border-[var(--border-subtle)] font-mono">
            M
          </kbd>{' '}
          to mark current time
        </span>
      </div>

      {/* Quick-Add Form */}
      <form onSubmit={handleSubmit} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
        <span className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)] font-mono tabular-nums text-xs text-[var(--accent-primary)] shrink-0">
          @ {formatTime(currentTime)}
        </span>
        <input
          type="text"
          value={draftText}
          onChange={(e) => setDraftText(e.target.value)}
          placeholder="Label at current time (e.g. Am7b5, Chorus, Solo lick)..."
          className="w-full min-w-0 px-2.5 py-1.5 rounded-lg text-xs bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-slate-500 focus:outline-none focus:border-[var(--accent-primary)]"
        />
        <button
          type="submit"
          disabled={!draftText.trim()}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent-primary)] text-slate-950 hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition shrink-0 cursor-pointer"
        >
          + Add
        </button>
      </form>

      {/* Chronological List */}
      <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1 flex-1">
        {sortedLabels.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-muted)] border border-dashed border-[var(--border-subtle)] rounded-lg">
            No timestamp labels yet. Press <span className="font-mono">M</span> or type a label
            above to mark a chord or section.
          </div>
        ) : (
          sortedLabels.map((item) => {
            const isCurrent = item.id === activeLabelId;
            const isEditing = item.id === editingId;
            return (
              <div
                key={item.id}
                className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border bg-[var(--bg-app)] transition ${
                  isCurrent ? 'border-[var(--accent-primary)]' : 'border-[var(--border-subtle)]'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => onSeek(item.time)}
                    className={`px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono tabular-nums text-xs hover:border-[var(--accent-primary)] cursor-pointer shrink-0 ${
                      isCurrent
                        ? 'text-[var(--accent-primary)] font-semibold'
                        : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {formatTime(item.time)}
                  </button>

                  {isEditing ? (
                    <input
                      type="text"
                      autoFocus
                      value={editingText}
                      onChange={(e) => setEditingText(e.target.value)}
                      onBlur={() => commitEdit(item.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitEdit(item.id);
                        } else if (e.key === 'Escape') {
                          setEditingId(null);
                        }
                      }}
                      className="w-full min-w-0 px-2 py-0.5 rounded text-xs bg-[var(--bg-card)] border border-[var(--accent-primary)] text-[var(--text-primary)] focus:outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(item.id);
                        setEditingText(item.text);
                      }}
                      className="text-left text-xs text-[var(--text-primary)] truncate hover:underline cursor-pointer flex-1"
                    >
                      {item.text}
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => onDeleteLabel(item.id)}
                  className="p-1 rounded text-xs text-[var(--text-muted)] hover:text-[var(--accent-danger)] cursor-pointer shrink-0"
                  title="Delete label"
                  aria-label={`Delete label ${item.text}`}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>

      <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
        <span>Click a timestamp to seek · Click text to edit</span>
        <span>Timeline synced · Future v2: tab editor lane</span>
      </div>
    </section>
  );
});
