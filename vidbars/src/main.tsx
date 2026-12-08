import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
// The 3D area's model handles: before the app's own listeners.
import './utils/area3dHandles'
// The lift handle on a model card's model (float height): ahead of them too.
import './utils/floatHandle'
// The row that squares a model up (quarter turns, mirror): with it.
import './utils/quarterHandle'
// Looking through a camera: ahead of the canvas's own listeners too.
import { installLookThrough } from './components/Canvas/tilt/LookThrough'
import App from './App.tsx'
import { useBoardsStore } from './store/boardsStore'
import { startLinkedCardSync } from './utils/linkedCards'
import { startStateOutputs } from './utils/stateCard'
import { startStateSpaces } from './utils/stateSpace'
import { startStateScene } from './utils/stateScene'
import { startModelGrade } from './utils/modelGrade'
import { useModelMaps } from './three/modelMaps'
import { bakeStoryline, chartOutOf, matchChart, recallChart, startChartFollow } from './utils/chartCard'
import { startArea3dFollow, startArea3dBundle, showArea3d, foldArea3d, toggleArea3d, area3dOutOf, bundleArea3dCard } from './utils/area3dCard'
import { startAreaUnder } from './utils/area3dScene'
import { startDeckUnder, startDeckHome, startDeckKeep } from './utils/deckUnder'
import { createMediaCard, createTextCard } from './utils/cardGrid'

installLookThrough()
import { installTrackpad } from './utils/trackpad'
installTrackpad()
import { startQuarterPictures } from './utils/quarterPictures'
startQuarterPictures()
import { cardOrigins } from './components/Canvas/StorylineLayer'
import { startDecksOpenRight } from './utils/deckRight'
import { startAgentDoor } from './utils/agentDoor'
import { bringHome } from './utils/bringHome'
import { useCanvasStore } from './store/canvasStore'
import { useFreeNodeStore } from './store/freeNodeStore'
import { useUserTemplateStore } from './store/userTemplateStore'
import { useViewport3DStore } from './store/viewport3dStore'
import { useMagnetPreviewStore } from './store/magnetPreviewStore'
import { usePosterMapStore } from './three/posterService'
import { useLinkDragStore } from './store/linkDragStore'
import { useLinkingStore } from './store/linkingStore'
import { usePinTravelStore } from './store/pinTravelStore'
import { useContextSheetStore } from './store/contextSheetStore'
import { useExportProjectStore } from './store/exportProjectStore'
import { exportPlan, exportDocument } from './utils/exportSelection'
import { useFxStore } from './store/fxStore'
import { useRailRunStore } from './store/railRunStore'
import { useRailUiStore } from './store/railUiStore'
import { useTiltStore, useModelScaleStore } from './store/tiltStore'
import { useCabinetUi } from './utils/cabinet'
import { usePickMode } from './utils/cabinetPick'
import { useNotesStore, useNotesUi } from './store/notesStore'
import { stickMeasures, stickCards } from './utils/stickDock'
import { models } from './components/Canvas/tilt/TiltModels'
import { usePieceStore } from './three/pieceService'
import { scenePieces } from './utils/scenePieces'
import { useManip } from './store/manipStore'
import { useRideClock } from './utils/pathRide'
import { useClipMotion } from './utils/fx/clipMotion'
import { useMapNotesUi, annotateSet, showSetNotes } from './utils/mapNotes'
import { snapshotSetMap } from './utils/mapSnapshot'
import { useAgentChat } from './utils/agentChat'
import { useAgentCursor } from './utils/agentCursor'
import { useKreaBots } from './utils/kreaBots'
import { usePlacing, startPlacingProject } from './utils/placeTool'
import { useProjectTree } from './utils/projectTree'
import { useLibraryStore, bringIn } from './utils/library'
import { prepareSnapshot, commitPrepared } from './utils/projectInsert'

// Expose stores for debugging. Anything you want to OBSERVE has to be here:
// reaching a store through a dynamic import gets a second copy of the module
// with its own state, which reads as "the feature does nothing" when the
// feature is fine.
;(window as any).__stores = {
  useBoardsStore, useCanvasStore, useFreeNodeStore, useUserTemplateStore,
  useViewport3DStore, useMagnetPreviewStore, usePosterMapStore,
  useLinkDragStore, useLinkingStore, usePinTravelStore, useContextSheetStore, useFxStore,
  // Loop strips: run progress + live preview, and the drag's drop preview.
  useRailRunStore, useRailUiStore,
  // Project cabinets, and the tilted view they rise in.
  useCabinetUi, useTiltStore, usePickMode,
  // The 3D notes tools, and the 3D view's hit test they draw through.
  useNotesStore, useNotesUi, tiltModels: models,
  // Measuring sticks docked to cards (utils/stickDock).
  stick: { stickMeasures, stickCards },
  // 3D area cards (utils/area3dCard), and the model sizes and turns they keep.
  area3d: { showArea3d, foldArea3d, toggleArea3d, area3dOutOf, bundleArea3dCard, createMediaCard }, useModelScaleStore,
  // Charts baked into cards (utils/chartCard), and a plain card to try them on.
  chart: { matchChart, recallChart, bakeStoryline, chartOutOf, cardOrigins, createTextCard },
  // A made card brought home to its card (utils/bringHome).
  home: { bringHome },
  // The manipulator's settings, and the camera looked through.
  useManip,
  // The clock the models riding paths go by (utils/pathRide).
  useRideClock,
  // A 3D set's models as pieces in the flat view, and their pictures.
  usePieceStore, scenePieces,
  // Notes on a 3D set's map (utils/mapNotes).
  useMapNotesUi, mapNotes: { annotateSet, showSetNotes, snapshotSetMap },
  // Clips played through a strip or the look mixer (utils/fx/clipMotion).
  useClipMotion,
  // A model's colour maps as pictures (three/modelMaps).
  useModelMaps,
  // Export to new project (utils/exportSelection).
  useExportProjectStore, exportSelection: { exportPlan, exportDocument },
  // The chat boxes, the agents' pointers, and the Krea bots (utils/kreaBots).
  useAgentChat, useAgentCursor, useKreaBots,
  // Saved projects set down on the canvas (utils/projectInsert, placeTool) and their list (utils/projectTree).
  usePlacing, useProjectTree, projects: { prepareSnapshot, commitPrepared, startPlacingProject },
  // The saved projects' cards (utils/library).
  useLibraryStore, library: { bringIn },
}

// One card shown in several places: an edit on one is on all (utils/linkedCards).
startLinkedCardSync()
startStateOutputs()
// State workspaces follow the time markers of the timelines dragged into them.
startStateSpaces()
startStateScene()
startModelGrade()
startChartFollow(cardOrigins)
startArea3dFollow()
// A 3D set and its card are one: deleting either deletes the other.
startArea3dBundle()
// What a 3D scene opened over stays out of it until moved by hand.
startAreaUnder()
// The same for a deck: what its cards opened over stays out of its row.
startDeckUnder()
// An open deck's cards stay that deck's (their tag), whatever row they are in.
startDeckHome()
startDeckKeep()
// Decks off every storyline open to the right (utils/deckRight).
startDecksOpenRight()
// The doorway an agent reads cards and deals new ones through (utils/agentDoor).
startAgentDoor()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
