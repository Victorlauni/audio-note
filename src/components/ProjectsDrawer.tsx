import { memo } from 'react';
import type { ProjectRecord } from '../types/project';
import { formatBytes } from '../utils/time';

interface ProjectsDrawerProps {
  isOpen: boolean;
  projects: ProjectRecord[];
  activeProjectId: string | null;
  totalStorageBytes: number;
  onClose: () => void;
  onSelectProject: (id: string) => void;
  onRemoveProject: (id: string) => void;
  onRequestClearAll: () => void;
}

export const ProjectsDrawer = memo(function ProjectsDrawer({
  isOpen,
  projects,
  activeProjectId,
  totalStorageBytes,
  onClose,
  onSelectProject,
  onRemoveProject,
  onRequestClearAll,
}: ProjectsDrawerProps) {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 bg-black/60 z-40 flex justify-end"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="w-full max-w-md bg-[var(--bg-card)] border-l border-[var(--border-subtle)] h-full p-4 flex flex-col gap-4 overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-[var(--border-subtle)]">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Saved Browser Projects
            </h3>
            <p className="text-xs text-[var(--text-muted)]">Auto-saved locally in IndexedDB</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 rounded-lg text-xs bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-slate-500 cursor-pointer"
          >
            Close
          </button>
        </div>

        <div className="space-y-2.5 flex-1">
          {projects.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)] border border-dashed border-[var(--border-subtle)] rounded-lg">
              No saved projects in local IndexedDB.
            </div>
          ) : (
            projects.map((p) => {
              const isActive = p.id === activeProjectId;
              return (
                <div
                  key={p.id}
                  className={`p-3 rounded-lg border bg-[var(--bg-app)] space-y-2 ${
                    isActive ? 'border-[var(--accent-primary)]' : 'border-[var(--border-subtle)]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                        {p.title}
                      </div>
                      <div className="text-xs text-[var(--text-muted)] font-mono">
                        {p.audio.format} · {formatBytes(p.audio.fileSize)} · {p.labels.length} labels
                      </div>
                    </div>
                    {isActive && (
                      <span className="px-2 py-0.5 rounded text-xs font-semibold bg-[var(--accent-primary)] text-slate-950 shrink-0">
                        Active
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    {!isActive && (
                      <button
                        type="button"
                        onClick={() => onSelectProject(p.id)}
                        className="px-2.5 py-1 rounded text-xs font-medium bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-[var(--accent-primary)] cursor-pointer"
                      >
                        Load
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onRemoveProject(p.id)}
                      className="px-2.5 py-1 rounded text-xs font-medium bg-[var(--bg-elevated)] text-[var(--accent-danger)] border border-[var(--border-subtle)] hover:border-red-500/60 cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--text-muted)]">Cached Media Storage</span>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              {formatBytes(totalStorageBytes)}
            </span>
          </div>
          <button
            type="button"
            disabled={projects.length === 0}
            onClick={onRequestClearAll}
            className="w-full px-3 py-2 rounded-lg text-xs font-medium bg-[var(--bg-elevated)] text-[var(--accent-danger)] border border-[var(--border-subtle)] hover:border-red-500/60 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
          >
            Clear All Local Data
          </button>
        </div>
      </aside>
    </div>
  );
});
