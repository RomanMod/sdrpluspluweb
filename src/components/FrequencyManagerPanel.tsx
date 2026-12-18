import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { Bookmark, BookmarkDispMode, BookmarkList, DemodMode } from '../types/sdr';

interface FrequencyManagerPanelProps {
  lists: Record<string, BookmarkList>;
  selectedList: string;
  bookmarkDispMode: BookmarkDispMode;
  currentFreq: number;
  currentBw: number;
  currentMode: DemodMode;
  onSelectList: (name: string) => void;
  onChangeDispMode: (mode: BookmarkDispMode) => void;
  onAddBookmark: (name: string, bm: Bookmark) => void;
  onDeleteBookmark: (name: string) => void;
  onApplyBookmark: (bm: Bookmark) => void;
  onCreateList: (name: string) => void;
}

export const FrequencyManagerPanel: React.FC<FrequencyManagerPanelProps> = ({
  lists,
  selectedList,
  bookmarkDispMode,
  currentFreq,
  currentBw,
  currentMode,
  onSelectList,
  onChangeDispMode,
  onAddBookmark,
  onDeleteBookmark,
  onApplyBookmark,
  onCreateList,
}) => {
  const [newName, setNewName] = useState('');
  const [newListName, setNewListName] = useState('');
  const [showNewList, setShowNewList] = useState(false);

  const curList = lists[selectedList] ?? { showOnWaterfall: true, bookmarks: {} };
  const entries = Object.entries(curList.bookmarks).sort((a, b) => a[1].frequency - b[1].frequency);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5">
        <select
          value={selectedList}
          onChange={(e) => onSelectList(e.target.value)}
          className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-1 text-xs outline-none"
        >
          {Object.keys(lists).map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => setShowNewList(!showNewList)}
          title="New List"
          className="px-2 py-1 rounded bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] border border-[var(--sdr-border)]"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {showNewList && (
        <div className="flex gap-1">
          <input
            value={newListName}
            onChange={(e) => setNewListName(e.target.value)}
            placeholder="New list name"
            className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-1 text-xs"
          />
          <button
            type="button"
            onClick={() => {
              if (newListName.trim()) {
                onCreateList(newListName.trim());
                setNewListName('');
                setShowNewList(false);
              }
            }}
            className="px-2 py-1 rounded bg-[var(--sdr-tab-active)] text-white text-xs"
          >
            Create
          </button>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 text-[11px]">
        <label className="text-[var(--sdr-text-disabled)]">Waterfall Labels</label>
        <select
          value={bookmarkDispMode}
          onChange={(e) => onChangeDispMode(e.target.value as BookmarkDispMode)}
          className="bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-0.5 text-xs outline-none"
        >
          <option value="Off">Off</option>
          <option value="Top">Top</option>
          <option value="Bottom">Bottom</option>
        </select>
      </div>

      <div className="flex gap-1">
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder={`Add ${(currentFreq / 1e6).toFixed(3)} MHz (${currentMode})`}
          className="flex-1 bg-[var(--sdr-frame-bg)] border border-[var(--sdr-border)] rounded px-2 py-1 text-xs"
        />
        <button
          type="button"
          onClick={() => {
            const label = newName.trim() || `${(currentFreq / 1e6).toFixed(3)} MHz`;
            onAddBookmark(label, { frequency: currentFreq, bandwidth: currentBw, mode: currentMode });
            setNewName('');
          }}
          className="px-2 py-1 rounded bg-[var(--sdr-tab-active)] text-white text-xs"
        >
          Add
        </button>
      </div>

      <div className="max-h-44 overflow-y-auto border border-[var(--sdr-border)] rounded bg-black/20">
        {entries.length === 0 ? (
          <div className="p-2 text-center text-[11px] text-[var(--sdr-text-disabled)]">
            No bookmarks in this list
          </div>
        ) : (
          entries.map(([name, bm]) => (
            <div
              key={name}
              className="flex items-center justify-between px-2 py-1 hover:bg-white/10 border-b border-white/5 last:border-b-0"
            >
              <button
                type="button"
                onClick={() => onApplyBookmark(bm)}
                className="flex-1 text-left truncate"
              >
                <span className="font-medium">{name}</span>
                <span className="ml-1.5 font-mono text-[10px] text-[var(--sdr-text-disabled)]">
                  {(bm.frequency / 1e6).toFixed(3)}M · {bm.mode}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onDeleteBookmark(name)}
                className="p-0.5 text-[var(--sdr-text-disabled)] hover:text-red-400"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
