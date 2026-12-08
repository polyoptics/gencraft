// exportProjectStore — what the "Export to new project" dialog is open for.
// Transient (not persisted): a menu opens it, the dialog closes it, as the
// context sheet's does (store/contextSheetStore).

import { create } from 'zustand'
import type { ExportPick } from '../utils/exportSelection'

interface ExportProjectState {
  /** What was picked to export; null when closed. */
  pick: ExportPick | null
  /** Save back: the saved project the pick is written over, instead of a
   *  new one (utils/pieceFrames). */
  back: { file: string; name: string } | null
  openExport: (pick: ExportPick, back?: { file: string; name: string }) => void
  closeExport: () => void
}

export const useExportProjectStore = create<ExportProjectState>(set => ({
  pick: null,
  back: null,
  openExport: (pick, back) => set({ pick, back: back ?? null }),
  closeExport: () => set({ pick: null, back: null }),
}))
