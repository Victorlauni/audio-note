import { memo } from 'react';
import {
  Download,
  FolderOpen,
  HelpCircle,
  Music2,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  Video,
  VideoOff,
} from 'lucide-react';
import type { ProjectRecord } from '../types/project';

export type SaveStatus = 'saved' | 'saving' | 'error';

interface HeaderProps {
  activeProject: ProjectRecord | null;
  projectCount: number;
  saveStatus: SaveStatus;
  showVideo: boolean;
  hasVideo: boolean;
  onOpenProjects: () => void;
  onOpenLoadMedia: () => void;
  onExportJson: () => void;
  onTriggerImportJson: () => void;
  onRequestReset: () => void;
  onRequestRemove: () => void;
  onOpenShortcuts: () => void;
  onToggleVideo: () => void;
}

export const Header = memo(function Header({
  activeProject,
  projectCount,
  saveStatus,
  showVideo,
  hasVideo,
  onOpenProjects,
  onOpenLoadMedia,
  onExportJson,
  onTriggerImportJson,
  onRequestReset,
  onRequestRemove,
  onOpenShortcuts,
  onToggleVideo,
}: HeaderProps) {
  return (
    <header className="bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-xl px-3 sm:px-4 py-3 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Brand & Primary Navigation */}
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="flex items-center gap-2 pr-3 border-r border-[var(--border-subtle)]">
            <div
              className="w-8 h-8 rounded-lg bg-[var(--accent-primary)] text-slate-950 flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <Music2 className="w-4 h-4" />
            </div>
            <div className="leading-tight">
              <div className="text-sm font-semibold tracking-tight text-[var(--text-primary)]">
                EarLab
              </div>
              <div className="text-xs text-[var(--text-muted)]">Guitar Practice</div>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenProjects}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-slate-500 transition cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
            <span>Projects</span>
            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-app)] text-[var(--text-primary)] font-mono tabular-nums text-xs">
              {projectCount}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenLoadMedia}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent-primary)] text-slate-950 hover:opacity-90 transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Load Media</span>
          </button>
        </div>

        {/* Utility & Cleanup Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!activeProject}
            onClick={onExportJson}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-slate-500 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
            title="Export song memo, loop, and timestamp labels as JSON"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Export JSON</span>
            <span className="sm:hidden">Export</span>
          </button>

          <button
            type="button"
            onClick={onTriggerImportJson}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-slate-500 transition cursor-pointer"
            title="Import a previously exported .earlab.json file"
          >
            <Upload className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Import JSON</span>
            <span className="sm:hidden">Import</span>
          </button>

          <button
            type="button"
            disabled={!activeProject}
            onClick={onRequestReset}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-elevated)] text-[var(--accent-loop)] border border-[var(--border-subtle)] hover:border-amber-500/60 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
            title="Reset loop, memo, and timestamp labels while keeping the song file"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>

          <button
            type="button"
            disabled={!activeProject}
            onClick={onRequestRemove}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-elevated)] text-[var(--accent-danger)] border border-[var(--border-subtle)] hover:border-red-500/60 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
            title="Remove this project and its cached media from browser storage"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Remove</span>
          </button>

          <button
            type="button"
            onClick={onOpenShortcuts}
            className="inline-flex items-center justify-center w-8 h-7 rounded-lg text-xs font-semibold bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-slate-500 transition cursor-pointer"
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
          >
            <HelpCircle className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Active Song Strip */}
      {activeProject && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="text-xs text-[var(--text-muted)]">Active Song:</span>
            <span className="text-sm font-semibold text-[var(--text-primary)] truncate max-w-[260px] sm:max-w-md">
              {activeProject.title}
            </span>
            <span className="px-2 py-0.5 rounded-md text-xs font-mono font-medium bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)]">
              {activeProject.audio.format}
            </span>
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-[var(--bg-app)] border border-[var(--border-subtle)] ${
                saveStatus === 'saving'
                  ? 'text-[var(--accent-loop)]'
                  : saveStatus === 'error'
                    ? 'text-[var(--accent-danger)]'
                    : 'text-[var(--accent-pin)]'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  saveStatus === 'saving'
                    ? 'bg-[var(--accent-loop)]'
                    : saveStatus === 'error'
                      ? 'bg-[var(--accent-danger)]'
                      : 'bg-[var(--accent-pin)]'
                }`}
              />
              <span>
                {saveStatus === 'saving'
                  ? 'Saving...'
                  : saveStatus === 'error'
                    ? 'Save failed'
                    : 'Autosaved'}
              </span>
            </span>
          </div>

          {hasVideo && (
            <button
              type="button"
              onClick={onToggleVideo}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-slate-500 transition cursor-pointer"
            >
              {showVideo ? <VideoOff className="w-3.5 h-3.5" /> : <Video className="w-3.5 h-3.5" />}
              <span>{showVideo ? 'Hide Video' : 'Show Video'}</span>
            </button>
          )}
        </div>
      )}
    </header>
  );
});
