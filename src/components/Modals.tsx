import { memo, useRef, useState } from 'react';
import { Upload, X } from 'lucide-react';
import { formatBytes } from '../utils/time';

export type ActiveModalType =
  | null
  | { type: 'loadMedia'; attachToExisting?: boolean; expectedFileName?: string }
  | { type: 'reset'; projectTitle: string }
  | { type: 'remove'; projectTitle: string; fileSize: number }
  | { type: 'clearAll'; count: number }
  | { type: 'shortcuts' };

interface ModalsProps {
  modal: ActiveModalType;
  onClose: () => void;
  onFileSelected: (file: File) => void;
  onConfirmReset: () => void;
  onConfirmRemove: () => void;
  onConfirmClearAll: () => void;
}

const SHORTCUTS: Array<[string, string]> = [
  ['Space', 'Play / Pause'],
  ['[  /  ]', 'Set Loop A / Loop B'],
  ['L', 'Toggle A–B Loop'],
  ['←  /  →', 'Nudge ±2 seconds'],
  ['-  /  +', 'Decrease / Increase Speed (0.05x)'],
  ['M', 'Add timestamp label at current time'],
  ['?', 'Open shortcuts'],
  ['Esc', 'Close modals / drawer'],
];

export const Modals = memo(function Modals({
  modal,
  onClose,
  onFileSelected,
  onConfirmReset,
  onConfirmRemove,
  onConfirmClearAll,
}: ModalsProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  if (!modal) return null;

  const titleMap: Record<NonNullable<ActiveModalType>['type'], string> = {
    loadMedia: modal.type === 'loadMedia' && modal.attachToExisting ? 'Attach Song File' : 'Load Audio or Video File',
    reset: 'Reset Practice Data?',
    remove: 'Remove Project & Media?',
    clearAll: 'Clear All Local Data?',
    shortcuts: 'Keyboard Shortcuts',
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-xl p-4 space-y-4 shadow-2xl">
        <div className="flex items-center justify-between pb-2 border-b border-[var(--border-subtle)]">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            {titleMap[modal.type]}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {modal.type === 'loadMedia' && (
          <div className="space-y-3 text-xs">
            {modal.expectedFileName && (
              <div className="px-3 py-2 rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                Expected file: <span className="font-mono text-[var(--text-primary)]">{modal.expectedFileName}</span>
              </div>
            )}

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const file = e.dataTransfer.files?.[0];
                if (file) onFileSelected(file);
              }}
              className={`border border-dashed rounded-lg p-6 text-center space-y-3 transition ${
                isDragging
                  ? 'border-[var(--accent-primary)] bg-[var(--bg-elevated)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-app)]'
              }`}
            >
              <div className="w-10 h-10 rounded-full bg-[var(--bg-elevated)] text-[var(--accent-primary)] flex items-center justify-center mx-auto">
                <Upload className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium text-[var(--text-primary)]">
                  Drag &amp; drop a song file here, or browse from disk
                </p>
                <p className="text-xs text-[var(--text-muted)] font-mono">
                  .mp3 · .mp4 · .flac · .wav
                </p>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".mp3,.mp4,.flac,.wav,.m4a,.webm,.ogg,audio/*,video/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onFileSelected(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--accent-primary)] text-slate-950 hover:opacity-90 transition cursor-pointer"
              >
                Choose File
              </button>
            </div>
          </div>
        )}

        {modal.type === 'reset' && (
          <div className="space-y-2 text-xs text-[var(--text-primary)]">
            <p>
              This will clear the <strong>A–B loop</strong>, <strong>global memo</strong>, and{' '}
              <strong>timestamp labels</strong> for{' '}
              <span className="font-mono text-[var(--accent-primary)]">{modal.projectTitle}</span>.
            </p>
            <p className="text-[var(--text-muted)]">
              The loaded audio/video file will remain cached in IndexedDB.
            </p>
          </div>
        )}

        {modal.type === 'remove' && (
          <div className="space-y-2 text-xs text-[var(--text-primary)]">
            <p>
              This will permanently delete{' '}
              <span className="font-mono text-[var(--accent-primary)]">{modal.projectTitle}</span>{' '}
              ({formatBytes(modal.fileSize)}) and all its notes and timestamp labels from browser
              IndexedDB storage.
            </p>
          </div>
        )}

        {modal.type === 'clearAll' && (
          <div className="space-y-2 text-xs text-[var(--text-primary)]">
            <p>
              This will permanently delete all <strong>{modal.count}</strong> saved projects and
              cached media files from this browser&apos;s IndexedDB storage.
            </p>
          </div>
        )}

        {modal.type === 'shortcuts' && (
          <div className="space-y-1.5 text-xs">
            {SHORTCUTS.map(([keys, desc]) => (
              <div
                key={keys}
                className="flex items-center justify-between py-1.5 border-b border-[var(--border-subtle)] last:border-0"
              >
                <span className="text-[var(--text-muted)]">{desc}</span>
                <kbd className="px-2 py-0.5 rounded bg-[var(--bg-app)] border border-[var(--border-subtle)] font-mono text-xs text-[var(--text-primary)]">
                  {keys}
                </kbd>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
          {modal.type === 'loadMedia' && (
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] cursor-pointer"
            >
              Cancel
            </button>
          )}

          {modal.type === 'reset' && (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg text-xs bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onConfirmReset}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent-loop)] text-slate-950 cursor-pointer"
              >
                Confirm Reset
              </button>
            </>
          )}

          {modal.type === 'remove' && (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg text-xs bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onConfirmRemove}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent-danger)] text-slate-950 cursor-pointer"
              >
                Remove Permanently
              </button>
            </>
          )}

          {modal.type === 'clearAll' && (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg text-xs bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onConfirmClearAll}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent-danger)] text-slate-950 cursor-pointer"
              >
                Clear Everything
              </button>
            </>
          )}

          {modal.type === 'shortcuts' && (
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent-primary)] text-slate-950 cursor-pointer"
            >
              Got it
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
