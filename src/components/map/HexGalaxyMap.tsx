import React, { useState, useRef, useEffect, useMemo } from 'react';
import { GameState } from '../../engine/types/state';
import { SectorTile, SectorShip, HexCoord, HexEdge } from '../../engine/types/galaxy';
import {
  hexToPixel,
  getHexCornerPoints,
  getHexEdgeCenter,
  areCoordsEqual,
  areCoordsAdjacent,
  areSectorsConnected,
  isLegallyConnectedToPlayerSectors,
  getNeighborCoord,
  hasWormholeOnEdge,
  HEX_DIRECTIONS,
  getRingFromCoord,
  getExplorableHexes,
  getEdgeBetween,
} from '../../engine/rules/hexMath';
import {
  playerHasWormholeGenerator,
  getPlayerShortName,
  getSeatedPlayerName,
  hasOpponentShipsForUpkeepColonize,
} from '../../engine/rules/gameReducer';
import { getWarpConduitForSectorEdge, getWarpConduitSpline } from '../../engine/rules/warpedUniverse';
import { getNebulaSubsectorForOuterEdge, getSubsectorCenterPixel } from '../../engine/rules/galacticEvents';
import {
  Rocket,
  Compass,
  RotateCw,
  RotateCcw,
  Check,
  X,
  Crosshair,
  Shield,
  Zap,
  Hammer,
  Hexagon,
} from 'lucide-react';
import { useLanguage } from '../../i18n/LanguageContext';
import { getShipIconBoxes, ShipTypeSvgBoxes, shouldShowShipTypeIcon } from '../common/ShipTypeIcon';

export interface HexMapBuildMode {
  eligibleSectorIds: string[];
  selectedSectorId: string | null;
  queuedSectors: { sectorId: string; summary: string }[];
  onSelectSector: (sectorId: string) => void;
}

export interface HexMapMoveMode {
  playerShipSectorIds: string[];
  selectedShipId: string | null;
  currentSimSectorId: string | null;
  currentSimSubsector?: 1 | 2 | 3;
  connectedDestinationSectorIds: string[];
  plannedMoves: {
    id: string;
    shipId: string;
    shipType: string;
    fromSectorId: string;
    toSectorId: string;
    fromSectorNumber: number;
    fromSubsector?: 1 | 2 | 3;
    toSectorNumber: number;
    activationIndex?: number;
    stepInActivation?: number;
    driveSpeed?: number;
    targetSubsector?: 1 | 2 | 3;
  }[];
  onSelectShipSector: (sectorId: string, subsector?: 1 | 2 | 3) => void;
  onSelectDestinationSector: (sectorId: string, targetSubsector?: 1 | 2 | 3) => void;
  onRemovePlannedMove?: (index: number) => void;
}

interface HexGalaxyMapProps {
  state: GameState;
  selectedSectorId: string | null;
  selectedSubsector?: 1 | 2 | 3 | null;
  onSelectSector: (sector: SectorTile, subsector?: 1 | 2 | 3) => void;
  onExploreTarget?: (fromCoord: HexCoord, targetCoord: HexCoord) => void;
  isExploreMode?: boolean;
  onColonizePlanet?: (
    sectorId: string,
    planetIndex: number,
    chosenResource?: 'money' | 'science' | 'material'
  ) => void;
  pendingExplore?: {
    from: HexCoord;
    target: HexCoord;
    candidateTile: SectorTile;
    rotation: number;
  } | null;
  onRotateExplore?: (delta: number) => void;
  buildMode?: HexMapBuildMode | null;
  moveMode?: HexMapMoveMode | null;
  stagedAbandonedSectorIds?: string[];
  blackHoleReturnMode?: {
    legalSectorIds: string[];
    selectedSectorId: string | null;
    onSelectSector?: (sectorId: string) => void;
  } | null;
  initialShowGrid?: boolean;
  hoveredHighlightSectorId?: string | null;
  effectivePlayerId?: string;
  currentSeat?: number | 'all' | 'spectator';
}

const HEX_RADIUS = 78;

/**
 * Calculates responsive SVG coordinates for planet / population / orbital slots.
 * Supports 1-8+ slots cleanly distributed into 1 or 2 centered rows without overlapping.
 */
export function getPlanetSlotOffset(pIdx: number, totalPlanets: number): { offsetX: number; offsetY: number } {
  if (totalPlanets <= 4) {
    const offsetX = (pIdx - (totalPlanets - 1) / 2) * 20;
    return { offsetX, offsetY: 0 };
  }
  const row0Count = Math.ceil(totalPlanets / 2);
  const isRow0 = pIdx < row0Count;
  const countInRow = isRow0 ? row0Count : totalPlanets - row0Count;
  const col = isRow0 ? pIdx : pIdx - row0Count;
  const spacingX = countInRow >= 4 ? 18.5 : 20;
  const offsetX = (col - (countInRow - 1) / 2) * spacingX;
  const offsetY = isRow0 ? -10 : 11;
  return { offsetX, offsetY };
}

export function getNebulaShipSubsector(ship: SectorShip): 1 | 2 | 3 {
  if (ship.subsector === 2) return 2;
  if (ship.subsector === 3) return 3;
  if (ship.ownerId === 'ancient') return 3;
  return 1;
}

function getNebulaWedgeAnchor(
  hexCenter: { x: number; y: number },
  subsector: 1 | 2 | 3,
  rotation: number = 0
): { cx: number; cy: number; isUpper: boolean } {
  const raw = getSubsectorCenterPixel(hexCenter, subsector, rotation);
  const isUpper = raw.y < hexCenter.y - 16;
  return {
    cx: raw.x,
    cy: isUpper
      ? Math.max(raw.y, hexCenter.y - 24)
      : Math.min(raw.y, hexCenter.y + 22),
    isUpper,
  };
}

// Deterministic pseudorandom generator for authentic spectral-temperature starfield
function createStars(
  count: number,
  width: number,
  height: number,
  seed: number,
  options?: { minR?: number; maxR?: number; minOp?: number; maxOp?: number; crossThreshold?: number }
) {
  let s = seed;
  const next = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };

  // Realistic stellar spectral palette matching dark slate/cyan/indigo theme
  const colors = ['#f8fafc', '#e0f2fe', '#bfdbfe', '#c7d2fe', '#e9d5ff', '#fde68a', '#fed7aa', '#fbcfe8'];
  const minR = options?.minR ?? 0.5;
  const maxR = options?.maxR ?? 1.8;
  const minOp = options?.minOp ?? 0.3;
  const maxOp = options?.maxOp ?? 0.9;
  const crossThreshold = options?.crossThreshold ?? 0.82;
  const stars = [];

  for (let i = 0; i < count; i++) {
    const x = Math.floor(next() * width);
    const y = Math.floor(next() * height);
    const r = parseFloat((minR + Math.pow(next(), 2.2) * (maxR - minR)).toFixed(2));
    const opacity = parseFloat((minOp + next() * (maxOp - minOp)).toFixed(2));
    const color = colors[Math.floor(next() * colors.length)];
    const hasCross = next() > crossThreshold;
    stars.push({ x, y, r, opacity, color, hasCross });
  }
  return stars;
}

const DISTANT_STARS = createStars(260, 720, 720, 12345, { minR: 0.4, maxR: 1.0, minOp: 0.2, maxOp: 0.65, crossThreshold: 2 });
const MID_STARS = createStars(95, 900, 900, 54321, { minR: 0.7, maxR: 1.5, minOp: 0.35, maxOp: 0.85, crossThreshold: 0.94 });
const BRIGHT_STARS = createStars(32, 1024, 1024, 67890, { minR: 1.1, maxR: 2.1, minOp: 0.55, maxOp: 0.95, crossThreshold: 0.68 });

export const HexGalaxyMap: React.FC<HexGalaxyMapProps> = ({
  state,
  selectedSectorId,
  selectedSubsector = null,
  onSelectSector,
  onExploreTarget,
  isExploreMode = false,
  onColonizePlanet,
  pendingExplore,
  onRotateExplore,
  buildMode = null,
  moveMode = null,
  stagedAbandonedSectorIds = [],
  blackHoleReturnMode = null,
  initialShowGrid = false,
  hoveredHighlightSectorId = null,
  effectivePlayerId,
  currentSeat,
}) => {
  const { l } = useLanguage();
  const containerRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 450, y: 350 });
  const [isDragging, setIsDragging] = useState(false);
  const [isInteracting, setIsInteracting] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [showGrid, setShowGrid] = useState(initialShowGrid);

  const panRef = useRef(pan);
  panRef.current = pan;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const hasMovedRef = useRef(false);
  const mouseDragDistanceRef = useRef(0);
  const touchStateRef = useRef<{
    mode: 'none' | 'pan' | 'pinch';
    startX: number;
    startY: number;
    initialPan: { x: number; y: number };
    initialDist: number;
    initialZoom: number;
    focalPoint: { x: number; y: number };
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    initialPan: { x: 450, y: 350 },
    initialDist: 0,
    initialZoom: 1,
    focalPoint: { x: 0, y: 0 },
  });

  const unoccupiedCoords = useMemo(() => {
    const list: HexCoord[] = [];
    const warpHexes = state.warpedUniverse?.warpSectors.flatMap((ws) => ws.hexes) || [];
    for (let q = -3; q <= 3; q++) {
      for (let r = -3; r <= 3; r++) {
        if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) <= 3) {
          const coord = { q, r };
          const exists = state.sectors.some((s) => areCoordsEqual(s.coord, coord));
          const isWarp = warpHexes.some((h) => areCoordsEqual(h, coord));
          if (!exists && !isWarp) {
            list.push(coord);
          }
        }
      }
    }
    return list;
  }, [state.sectors, state.warpedUniverse]);

  const ring1SlotsRemaining = useMemo(() => {
    return unoccupiedCoords.filter((c) => getRingFromCoord(c) === 1).length;
  }, [unoccupiedCoords]);

  const ring2SlotsRemaining = useMemo(() => {
    return unoccupiedCoords.filter((c) => getRingFromCoord(c) === 2).length;
  }, [unoccupiedCoords]);

  const ring3SlotsRemaining = useMemo(() => {
    return unoccupiedCoords.filter((c) => getRingFromCoord(c) === 3).length;
  }, [unoccupiedCoords]);

  const isRing1Possible = ring1SlotsRemaining > 0 && (state.sectorDecks?.ring1?.length ?? 0) > 0;
  const isRing2Possible = ring2SlotsRemaining > 0 && (state.sectorDecks?.ring2?.length ?? 0) > 0;
  const isRing3Possible = ring3SlotsRemaining > 0 && (state.sectorDecks?.ring3?.length ?? 0) > 0;

  const activePlayer = state.players[state.activePlayerIndex];
  const colonizingPlayer = (
    effectivePlayerId
      ? state.players.find((p) => p.id === effectivePlayerId)
      : typeof currentSeat === 'number'
      ? state.players[currentSeat]
      : null
  ) || activePlayer;

  // Center pan on initial load
  useEffect(() => {
    if (containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      setPan({ x: rect.width / 2, y: rect.height / 2 });
    }
  }, []);

  // Auto-center view on candidate hex when exploration target is selected
  const lastExploreTargetRef = useRef<string | null>(null);
  useEffect(() => {
    if (pendingExplore) {
      const key = `${pendingExplore.target.q},${pendingExplore.target.r}`;
      if (lastExploreTargetRef.current !== key) {
        lastExploreTargetRef.current = key;
        if (containerRef.current) {
          const rect = containerRef.current.getBoundingClientRect();
          const pFrom = hexToPixel(pendingExplore.from, HEX_RADIUS);
          const pTarget = hexToPixel(pendingExplore.target, HEX_RADIUS);
          const midX = (pFrom.x + pTarget.x) / 2;
          const midY = (pFrom.y + pTarget.y) / 2;
          setPan({
            x: rect.width / 2 - midX * zoom,
            y: rect.height * 0.42 - midY * zoom,
          });
        }
      }
    } else {
      lastExploreTargetRef.current = null;
    }
  }, [pendingExplore, zoom]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const zoomFactor = e.deltaY > 0 ? 0.9 : 1.1;
    setZoom((z) => Math.min(2.5, Math.max(0.4, z * zoomFactor)));
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button === 0) {
      setIsDragging(true);
      setIsInteracting(true);
      setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
      mouseDragDistanceRef.current = 0;
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isDragging) {
      mouseDragDistanceRef.current += Math.hypot(e.movementX, e.movementY);
      if (mouseDragDistanceRef.current > 6) {
        hasMovedRef.current = true;
      }
      setPan({
        x: e.clientX - dragStart.x,
        y: e.clientY - dragStart.y,
      });
    }
  };

  const handleMouseUp = () => {
    setIsDragging(false);
    setIsInteracting(false);
    if (hasMovedRef.current) {
      setTimeout(() => {
        hasMovedRef.current = false;
      }, 120);
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    setIsInteracting(true);
    if (e.touches.length === 1) {
      const touch = e.touches[0];
      hasMovedRef.current = false;
      touchStateRef.current = {
        mode: 'pan',
        startX: touch.clientX,
        startY: touch.clientY,
        initialPan: { ...panRef.current },
        initialDist: 0,
        initialZoom: zoomRef.current,
        focalPoint: { x: 0, y: 0 },
      };
    } else if (e.touches.length >= 2) {
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      const rect = containerRef.current?.getBoundingClientRect() ?? { left: 0, top: 0 };
      const cx = (t1.clientX + t2.clientX) / 2 - rect.left;
      const cy = (t1.clientY + t2.clientY) / 2 - rect.top;

      hasMovedRef.current = true;
      touchStateRef.current = {
        mode: 'pinch',
        startX: cx,
        startY: cy,
        initialPan: { ...panRef.current },
        initialDist: Math.max(dist, 1),
        initialZoom: zoomRef.current,
        focalPoint: {
          x: (cx - panRef.current.x) / zoomRef.current,
          y: (cy - panRef.current.y) / zoomRef.current,
        },
      };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 1 && touchStateRef.current.mode === 'pan') {
      const touch = e.touches[0];
      const dx = touch.clientX - touchStateRef.current.startX;
      const dy = touch.clientY - touchStateRef.current.startY;
      if (Math.hypot(dx, dy) > 8) {
        hasMovedRef.current = true;
      }
      setPan({
        x: touchStateRef.current.initialPan.x + dx,
        y: touchStateRef.current.initialPan.y + dy,
      });
    } else if (e.touches.length >= 2) {
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      const rect = containerRef.current?.getBoundingClientRect() ?? { left: 0, top: 0 };
      const currentCenterX = (t1.clientX + t2.clientX) / 2 - rect.left;
      const currentCenterY = (t1.clientY + t2.clientY) / 2 - rect.top;

      if (touchStateRef.current.mode !== 'pinch' || touchStateRef.current.initialDist <= 0) {
        touchStateRef.current = {
          mode: 'pinch',
          startX: currentCenterX,
          startY: currentCenterY,
          initialPan: { ...panRef.current },
          initialDist: Math.max(dist, 1),
          initialZoom: zoomRef.current,
          focalPoint: {
            x: (currentCenterX - panRef.current.x) / zoomRef.current,
            y: (currentCenterY - panRef.current.y) / zoomRef.current,
          },
        };
        return;
      }

      const scale = dist / touchStateRef.current.initialDist;
      const nextZoom = Math.min(2.5, Math.max(0.4, touchStateRef.current.initialZoom * scale));
      const worldX = touchStateRef.current.focalPoint.x;
      const worldY = touchStateRef.current.focalPoint.y;

      const nextPanX = currentCenterX - worldX * nextZoom;
      const nextPanY = currentCenterY - worldY * nextZoom;

      hasMovedRef.current = true;
      setZoom(nextZoom);
      setPan({ x: nextPanX, y: nextPanY });
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      const touch = e.touches[0];
      touchStateRef.current = {
        mode: 'pan',
        startX: touch.clientX,
        startY: touch.clientY,
        initialPan: { ...panRef.current },
        initialDist: 0,
        initialZoom: zoomRef.current,
        focalPoint: { x: 0, y: 0 },
      };
    } else if (e.touches.length === 0) {
      setIsInteracting(false);
      touchStateRef.current.mode = 'none';
      if (hasMovedRef.current) {
        setTimeout(() => {
          hasMovedRef.current = false;
        }, 120);
      }
    }
  };

  const handleClickCapture = (e: React.MouseEvent) => {
    if (hasMovedRef.current) {
      e.stopPropagation();
      e.preventDefault();
      hasMovedRef.current = false;
    }
  };

  const resetView = () => {
    if (containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      setPan({ x: rect.width / 2, y: rect.height / 2 });
      setZoom(1);
    }
  };

  // Compute legal unexplored target hexes adjacent to explored sectors where active player has presence
  const explorableHexes = useMemo(() => {
    if (!isExploreMode || !activePlayer) return [];
    const hasWormholeGen = playerHasWormholeGenerator(activePlayer);
    return getExplorableHexes(
      state.sectors,
      activePlayer.id,
      hasWormholeGen,
      state.sectorDecks,
      state.warpedUniverse?.conduits,
      state.warpedUniverse?.warpSectors
    );
  }, [state.sectors, activePlayer, isExploreMode, state.sectorDecks, state.warpedUniverse]);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full bg-slate-950 overflow-hidden cursor-grab active:cursor-grabbing select-none touch-none"
      style={{ touchAction: 'none' }}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      onClickCapture={handleClickCapture}
    >
      {/* Deep Space Background with Parallax Nebulae */}
      <div
        className="absolute inset-0 pointer-events-none overflow-hidden z-0"
        style={{ backgroundColor: '#020617' }}
      >
        {/* Layered Cosmic Nebulae Gas Clouds (outer deep space parallax) */}
        <div
          className="absolute -inset-[35%] pointer-events-none opacity-60 transition-transform duration-75 ease-out"
          style={{
            transform: `translate(${pan.x * 0.05}px, ${pan.y * 0.05}px)`,
            backgroundImage: `
              radial-gradient(ellipse 1100px 760px at 26% 26%, rgba(88, 28, 135, 0.18), transparent 72%),
              radial-gradient(ellipse 1280px 840px at 74% 70%, rgba(14, 116, 144, 0.16), transparent 72%),
              radial-gradient(circle 920px at 50% 50%, rgba(55, 48, 163, 0.14), transparent 68%),
              radial-gradient(ellipse 880px 580px at 80% 20%, rgba(157, 23, 77, 0.09), transparent 70%),
              radial-gradient(ellipse 860px 600px at 18% 76%, rgba(3, 105, 161, 0.11), transparent 70%)
            `,
          }}
        />

        {/* High-Resolution Astrophotography Spiral Galaxy Backdrop synced to (0, 0) */}
        <div
          data-testid="realistic-galaxy-backdrop"
          className={`absolute left-0 top-0 pointer-events-none ${isInteracting ? '' : 'transition-transform duration-75 ease-out'}`}
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: '0 0',
          }}
        >
          <img
            src="/backgrounds/galaxy_core.jpg"
            alt=""
            draggable={false}
            className="absolute select-none max-w-none"
            style={{
              width: '1320px',
              height: '1320px',
              left: '-660px',
              top: '-660px',
              opacity: 0.72,
              mixBlendMode: 'screen',
              filter: 'brightness(0.82) contrast(1.08) saturate(1.08)',
              maskImage: 'radial-gradient(circle, rgba(0,0,0,1) 42%, rgba(0,0,0,0.68) 57%, rgba(0,0,0,0) 72%)',
              WebkitMaskImage: 'radial-gradient(circle, rgba(0,0,0,1) 42%, rgba(0,0,0,0.68) 57%, rgba(0,0,0,0) 72%)',
            }}
          />
        </div>

        {/* Subtle Vignette for Crisp Edge Framing & UI Contrast */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background: 'radial-gradient(circle at 50% 50%, transparent 45%, rgba(2, 6, 23, 0.58) 100%)',
          }}
        />

        {/* High-Tech Tactical Astrogation Dotted Grid */}
        <div
          className="absolute inset-0 opacity-12 pointer-events-none"
          style={{
            backgroundImage: `radial-gradient(circle at 1px 1px, rgba(148, 163, 184, 0.35) 1px, transparent 0)`,
            backgroundSize: '48px 48px',
            transform: `translate(${(pan.x * 0.15) % 48}px, ${(pan.y * 0.15) % 48}px)`,
          }}
        />
      </div>

      {/* Map Controls & Status HUD */}
      <div
        className="absolute top-4 right-4 z-20 flex items-center gap-2"
        onMouseDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        {/* Sector Deck Counter Badge */}
        <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 bg-slate-900/85 backdrop-blur-md border border-slate-700/80 rounded-lg text-xs font-mono shadow-md">
          <span className="text-slate-400 font-bold text-[11px]">{l('DECKS:', '星区牌堆:')}</span>
          <span
            data-testid="deck-counter-r1"
            className={`transition-opacity ${
              isRing1Possible ? 'text-amber-400 font-bold' : 'text-slate-500 opacity-40 line-through font-bold'
            }`}
            title={
              !isRing1Possible
                ? l(
                    `Ring 1: ${ring1SlotsRemaining === 0 ? 'No slots remaining to explore' : 'Deck empty'}`,
                    `第 I 环：${ring1SlotsRemaining === 0 ? '已无剩余可探索空位' : '牌堆已空'}`
                  )
                : l(
                    `Ring 1 Sector Stack (${state.sectorDecks?.ring1?.length ?? 0} tiles, ${ring1SlotsRemaining} slots open)`,
                    `第 I 环星区牌堆（剩余 ${state.sectorDecks?.ring1?.length ?? 0} 枚，可探索空位 ${ring1SlotsRemaining}）`
                  )
            }
          >
            R1: {state.sectorDecks?.ring1?.length ?? 0}
          </span>
          <span className="text-slate-600">|</span>
          <span
            data-testid="deck-counter-r2"
            className={`transition-opacity ${
              isRing2Possible ? 'text-cyan-400 font-bold' : 'text-slate-500 opacity-40 line-through font-bold'
            }`}
            title={
              !isRing2Possible
                ? l(
                    `Ring 2: ${ring2SlotsRemaining === 0 ? 'No slots remaining to explore' : 'Deck empty'}`,
                    `第 II 环：${ring2SlotsRemaining === 0 ? '已无剩余可探索空位' : '牌堆已空'}`
                  )
                : l(
                    `Ring 2 Sector Stack (${state.sectorDecks?.ring2?.length ?? 0} tiles, ${ring2SlotsRemaining} slots open)`,
                    `第 II 环星区牌堆（剩余 ${state.sectorDecks?.ring2?.length ?? 0} 枚，可探索空位 ${ring2SlotsRemaining}）`
                  )
            }
          >
            R2: {state.sectorDecks?.ring2?.length ?? 0}
          </span>
          <span className="text-slate-600">|</span>
          <span
            data-testid="deck-counter-r3"
            className={`transition-opacity ${
              isRing3Possible ? 'text-indigo-400 font-bold' : 'text-slate-500 opacity-40 line-through font-bold'
            }`}
            title={
              !isRing3Possible
                ? l(
                    `Ring 3: ${ring3SlotsRemaining === 0 ? 'No slots remaining to explore' : 'Deck empty'}`,
                    `第 III 环：${ring3SlotsRemaining === 0 ? '已无剩余可探索空位' : '牌堆已空'}`
                  )
                : l(
                    `Ring 3 Sector Stack (${state.sectorDecks?.ring3?.length ?? 0} tiles, ${ring3SlotsRemaining} slots open)`,
                    `第 III 环星区牌堆（剩余 ${state.sectorDecks?.ring3?.length ?? 0} 枚，可探索空位 ${ring3SlotsRemaining}）`
                  )
            }
          >
            R3: {state.sectorDecks?.ring3?.length ?? 0}
          </span>
        </div>

        {/* Grid Outline Toggle */}
        <button
          type="button"
          onClick={() => setShowGrid((g) => !g)}
          className={`px-3 py-1.5 rounded-lg border text-xs font-semibold shadow transition-all flex items-center gap-1.5 ${
            showGrid
              ? 'bg-cyan-500/25 border-cyan-400 text-cyan-200 shadow-cyan-500/20'
              : 'bg-slate-900/80 hover:bg-slate-800 border-slate-700 text-slate-300'
          }`}
          title={l('Toggle Dashed Hexagonal Grid Outlines for Unexplored Sectors', '切换未探索星区六边形网格虚线框')}
        >
          <Hexagon className="w-3.5 h-3.5" />
          <span>{l('Grid', '网格')}</span>
        </button>

        <button
          onClick={() => setZoom((z) => Math.min(2.5, z * 1.2))}
          className="p-2 bg-slate-900/80 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded text-sm font-bold shadow"
          title={l('Zoom In', '放大')}
        >
          +
        </button>
        <button
          onClick={() => setZoom((z) => Math.max(0.4, z * 0.8))}
          className="p-2 bg-slate-900/80 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded text-sm font-bold shadow"
          title={l('Zoom Out', '缩小')}
        >
          -
        </button>
        <button
          onClick={resetView}
          className="px-3 py-2 bg-slate-900/80 hover:bg-slate-800 border border-slate-700 text-cyan-400 rounded text-xs font-semibold shadow"
          title={l('Center Galaxy', '重置视角居中')}
        >
          {l('Center', '居中')}
        </button>
      </div>

      {/* Galaxy SVG */}
      <svg className="absolute inset-0 w-full h-full pointer-events-none z-10">
        <defs>
          {/* Galactic Core Glow Gradient */}
          <radialGradient id="galactic_core_glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.45" />
            <stop offset="18%" stopColor="#38bdf8" stopOpacity="0.32" />
            <stop offset="42%" stopColor="#8b5cf6" stopOpacity="0.22" />
            <stop offset="70%" stopColor="#3b82f6" stopOpacity="0.10" />
            <stop offset="100%" stopColor="#020617" stopOpacity="0" />
          </radialGradient>

          {/* Outer Nebula Halo Gradient */}
          <radialGradient id="galactic_nebula_halo" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#a855f7" stopOpacity="0.22" />
            <stop offset="35%" stopColor="#06b6d4" stopOpacity="0.14" />
            <stop offset="65%" stopColor="#4f46e5" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#000000" stopOpacity="0" />
          </radialGradient>

          {/* Soft Blur Filter for Core Glow */}
          <filter id="core_blur" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="16" />
          </filter>

          {/* Distant Micro-Star Dust Pattern */}
          <pattern
            id="starfield_distant"
            width="720"
            height="720"
            patternUnits="userSpaceOnUse"
            patternTransform={`translate(${pan.x * 0.08}, ${pan.y * 0.08})`}
          >
            {DISTANT_STARS.map((star, i) => (
              <circle
                key={`dist_star_${i}`}
                cx={star.x}
                cy={star.y}
                r={star.r}
                fill={star.color}
                opacity={star.opacity}
              />
            ))}
          </pattern>

          {/* Mid-Field Spectral Star Pattern */}
          <pattern
            id="starfield_mid"
            width="900"
            height="900"
            patternUnits="userSpaceOnUse"
            patternTransform={`translate(${pan.x * 0.16}, ${pan.y * 0.16})`}
          >
            {MID_STARS.map((star, i) => (
              <g key={`mid_star_${i}`}>
                <circle
                  cx={star.x}
                  cy={star.y}
                  r={star.r * 1.9}
                  fill={star.color}
                  opacity={star.opacity * 0.18}
                />
                <circle
                  cx={star.x}
                  cy={star.y}
                  r={star.r}
                  fill={star.color}
                  opacity={star.opacity}
                />
                {star.hasCross && (
                  <g stroke={star.color} strokeWidth="0.45" opacity={star.opacity * 0.45}>
                    <line x1={star.x - star.r * 3} y1={star.y} x2={star.x + star.r * 3} y2={star.y} />
                    <line x1={star.x} y1={star.y - star.r * 3} x2={star.x} y2={star.y + star.r * 3} />
                  </g>
                )}
              </g>
            ))}
          </pattern>

          {/* Closer Bright Hero Stars with Soft Halos & Diffraction Spikes */}
          <pattern
            id="starfield_bright"
            width="1024"
            height="1024"
            patternUnits="userSpaceOnUse"
            patternTransform={`translate(${pan.x * 0.28}, ${pan.y * 0.28})`}
          >
            {BRIGHT_STARS.map((star, i) => (
              <g key={`bright_star_${i}`}>
                <circle
                  cx={star.x}
                  cy={star.y}
                  r={star.r * 3.4}
                  fill={star.color}
                  opacity={star.opacity * 0.14}
                />
                <circle
                  cx={star.x}
                  cy={star.y}
                  r={star.r * 1.8}
                  fill={star.color}
                  opacity={star.opacity * 0.28}
                />
                <circle
                  cx={star.x}
                  cy={star.y}
                  r={star.r}
                  fill={star.color}
                  opacity={star.opacity}
                />
                {star.hasCross && (
                  <g stroke={star.color} strokeWidth="0.55" opacity={star.opacity * 0.65}>
                    <line x1={star.x - star.r * 4.2} y1={star.y} x2={star.x + star.r * 4.2} y2={star.y} />
                    <line x1={star.x} y1={star.y - star.r * 4.2} x2={star.x} y2={star.y + star.r * 4.2} />
                  </g>
                )}
              </g>
            ))}
          </pattern>

          {/* Arrowhead marker for fleet movement vectors */}
          <marker
            id="move_arrow_cyan"
            viewBox="0 0 10 10"
            refX="7"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto"
          >
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#38bdf8" />
          </marker>
        </defs>

        {/* Infinite Seamless Parallax Starfield Layers */}
        <rect width="100%" height="100%" fill="url(#starfield_distant)" opacity="0.9" />
        <rect width="100%" height="100%" fill="url(#starfield_mid)" opacity="0.9" />
        <rect width="100%" height="100%" fill="url(#starfield_bright)" opacity="0.95" />

        <g
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: '0 0',
          }}
          className={`pointer-events-auto ${isInteracting ? '' : 'transition-transform duration-75 ease-out'}`}
        >
          {/* Galactic Center Core Subtle Radiance & Astrogation Guides at (0, 0) */}
          <g className="pointer-events-none">
            {/* Soft Atmospheric Outer Halo */}
            <circle cx="0" cy="0" r="620" fill="url(#galactic_nebula_halo)" opacity="0.38" />
            {/* Mid Core Accretion Glow */}
            <circle cx="0" cy="0" r="240" fill="url(#galactic_core_glow)" opacity="0.45" />
            {/* Center Nucleus Soft Glow */}
            <circle cx="0" cy="0" r="85" fill="rgba(224, 242, 254, 0.14)" filter="url(#core_blur)" />

            {/* 6 Hexagonal Cardinal Axis Guides (0°, 60°, 120°, 180°, 240°, 300°) */}
            {[0, 60, 120, 180, 240, 300].map((deg) => {
              const rad = (deg * Math.PI) / 180;
              const x1 = Math.cos(rad) * (HEX_RADIUS * 1.732 * 0.85);
              const y1 = Math.sin(rad) * (HEX_RADIUS * 1.732 * 0.85);
              const x2 = Math.cos(rad) * (HEX_RADIUS * 1.732 * 3.3);
              const y2 = Math.sin(rad) * (HEX_RADIUS * 1.732 * 3.3);
              return (
                <line
                  key={`axis_ray_${deg}`}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="rgba(148, 163, 184, 0.12)"
                  strokeWidth="1"
                  strokeDasharray="3 7"
                />
              );
            })}

            {/* Ring 1 (Inner) Orbital Boundary */}
            <circle
              cx="0"
              cy="0"
              r={HEX_RADIUS * 1.732 * 1}
              fill="none"
              stroke="rgba(56, 189, 248, 0.26)"
              strokeDasharray="4 8"
              strokeWidth="1.2"
            />
            <text
              x={HEX_RADIUS * 1.732 * 1 * 0.72}
              y={-HEX_RADIUS * 1.732 * 1 * 0.72}
              fill="rgba(56, 189, 248, 0.45)"
              fontSize="8"
              fontWeight="bold"
              fontFamily="monospace"
              letterSpacing="1"
            >
              RING I
            </text>

            {/* Ring 2 (Middle) Orbital Boundary */}
            <circle
              cx="0"
              cy="0"
              r={HEX_RADIUS * 1.732 * 2}
              fill="none"
              stroke="rgba(168, 85, 247, 0.22)"
              strokeDasharray="6 10"
              strokeWidth="1.2"
            />
            <text
              x={HEX_RADIUS * 1.732 * 2 * 0.72}
              y={-HEX_RADIUS * 1.732 * 2 * 0.72}
              fill="rgba(168, 85, 247, 0.40)"
              fontSize="8"
              fontWeight="bold"
              fontFamily="monospace"
              letterSpacing="1"
            >
              RING II
            </text>

            {/* Ring 3 (Outer) Orbital Boundary */}
            <circle
              cx="0"
              cy="0"
              r={HEX_RADIUS * 1.732 * 3}
              fill="none"
              stroke="rgba(99, 102, 241, 0.18)"
              strokeDasharray="8 12"
              strokeWidth="1.2"
            />
            <text
              x={HEX_RADIUS * 1.732 * 3 * 0.72}
              y={-HEX_RADIUS * 1.732 * 3 * 0.72}
              fill="rgba(99, 102, 241, 0.35)"
              fontSize="8"
              fontWeight="bold"
              fontFamily="monospace"
              letterSpacing="1"
            >
              RING III
            </text>
          </g>

          {/* Dashed Hexagonal Outlines for Unexplored Sectors (when showGrid is enabled) */}
          {showGrid &&
            unoccupiedCoords.map((coord) => {
              const { x, y } = hexToPixel(coord, HEX_RADIUS);
              const ring = getRingFromCoord(coord);
              const hexPoints = getHexCornerPoints(x, y, HEX_RADIUS - 2);
              return (
                <g key={`dash_grid_${coord.q}_${coord.r}`} className="pointer-events-none">
                  <polygon
                    points={hexPoints}
                    fill="rgba(15, 23, 42, 0.22)"
                    stroke={
                      ring === 1
                        ? 'rgba(251, 191, 36, 0.35)'
                        : ring === 2
                        ? 'rgba(56, 189, 248, 0.35)'
                        : 'rgba(129, 140, 248, 0.35)'
                    }
                    strokeWidth="1.5"
                    strokeDasharray="6 4"
                  />
                  <text
                    x={x}
                    y={y - 3}
                    textAnchor="middle"
                    fill={
                      ring === 1
                        ? 'rgba(251, 191, 36, 0.55)'
                        : ring === 2
                        ? 'rgba(56, 189, 248, 0.55)'
                        : 'rgba(129, 140, 248, 0.55)'
                    }
                    fontSize="11"
                    fontFamily="monospace"
                    fontWeight="bold"
                    letterSpacing="0.5"
                  >
                    R{ring}
                  </text>
                  <text
                    x={x}
                    y={y + 11}
                    textAnchor="middle"
                    fill={
                      ring === 1
                        ? 'rgba(251, 191, 36, 0.8)'
                        : ring === 2
                        ? 'rgba(56, 189, 248, 0.8)'
                        : 'rgba(129, 140, 248, 0.8)'
                    }
                    fontSize="9.5"
                    fontFamily="monospace"
                    fontWeight="bold"
                    letterSpacing="0.3"
                  >
                    {`(${coord.q}, ${coord.r})`}
                  </text>
                </g>
              );
            })}

          {/* Explorable Target Hexes in Explore Mode */}
          {explorableHexes.map((target, idx) => {
            if (pendingExplore && areCoordsEqual(target.target, pendingExplore.target)) {
              return null;
            }
            const { x, y } = hexToPixel(target.target, HEX_RADIUS);
            return (
              <g
                key={`explore_target_${idx}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onExploreTarget?.(target.from, target.target);
                }}
                className="cursor-pointer group"
              >
                <polygon
                  points={getHexCornerPoints(x, y, HEX_RADIUS - 4)}
                  fill="rgba(6, 182, 212, 0.08)"
                  stroke="rgba(6, 182, 212, 0.6)"
                  strokeWidth="2"
                  strokeDasharray="6 4"
                  className="group-hover:fill-cyan-500/20 group-hover:stroke-cyan-300 transition-all"
                />
                <circle cx={x} cy={y} r="16" fill="rgba(15, 23, 42, 0.8)" stroke="#06b6d4" strokeWidth="1.5" />
                <Compass className="text-cyan-400 group-hover:scale-125 transition-transform" x={x - 8} y={y - 8} width="16" height="16" />
                <text x={x} y={y + 26} textAnchor="middle" fill="#06b6d4" fontSize="10" fontWeight="bold">
                  Ring {target.ring}
                </text>
                <text x={x} y={y + 38} textAnchor="middle" fill="#67e8f9" fontSize="9" fontFamily="monospace" fontWeight="bold">
                  {`(${target.target.q}, ${target.target.r})`}
                </text>
              </g>
            );
          })}

          {/* Warped Universe: Large Warp Sectors */}
          {state.warpedUniverse?.active &&
            state.warpedUniverse.warpSectors.map((ws) => (
              <g key={`warp_sector_${ws.id}`} data-warp-sector={ws.id} className="pointer-events-none">
                {/* 18 Dark Hex Tiles of the Large Warp Sector */}
                {ws.hexes.map((h, hIdx) => {
                  const { x, y } = hexToPixel(h, HEX_RADIUS);
                  const points = getHexCornerPoints(x, y, HEX_RADIUS - 2);
                  const innerPoints = getHexCornerPoints(x, y, HEX_RADIUS - 6);
                  return (
                    <g key={`ws_${ws.id}_hex_${h.q}_${h.r}_${hIdx}`}>
                      {/* Dark space void background for warp sector */}
                      <polygon
                        points={points}
                        fill="#16141a"
                        stroke="#2b2735"
                        strokeWidth="1.8"
                      />
                      {/* Inner subtle concentric hex line */}
                      <polygon
                        points={innerPoints}
                        fill="none"
                        stroke="#231f2b"
                        strokeWidth="1"
                        strokeDasharray="4 3"
                      />
                    </g>
                  );
                })}
              </g>
            ))}

          {/* Render Explored Sectors */}
          {state.sectors.map((sector) => {
            const { x, y } = hexToPixel(sector.coord, HEX_RADIUS);
            const isSelected = selectedSectorId === sector.id;
            const owner = state.players.find((p) => p.id === sector.discOwner);
            const isCenter = sector.sectorNumber === 1;

            // Build mode status
            const isBuildEligible = buildMode ? buildMode.eligibleSectorIds.includes(sector.id) : false;
            const isBuildSelected = buildMode ? buildMode.selectedSectorId === sector.id : false;
            const queuedBuild = buildMode ? buildMode.queuedSectors.find((q) => q.sectorId === sector.id) : null;

            // Move mode status
            const hasMoveableShips = moveMode ? moveMode.playerShipSectorIds.includes(sector.id) : false;
            const isMoveOrigin = moveMode ? moveMode.currentSimSectorId === sector.id : false;
            const isMoveConnectedDest = moveMode ? moveMode.connectedDestinationSectorIds.includes(sector.id) : false;

            // Combat status & Conquest status (Bug 105)
            const isConquestSector = state.pendingCombatConquest?.sectorId === sector.id;
            const isCombatSector = state.activeCombat?.sectorId === sector.id || isConquestSector;
            // Explore sector control decision highlight
            const isExploreControlSector = state.pendingExploreControl?.sectorId === sector.id;
            // Recent action highlight (Bug 87: other players see highlights about what player just did)
            const isActionHighlight = !!(state.lastConfirmedAction?.sectorIds?.includes(sector.id));
            // Staged for abandonment in bankruptcy plan (Bug 111)
            const isStagedAbandon = stagedAbandonedSectorIds?.includes(sector.id);

            const isBlackOwner = Boolean(owner && (owner.color === '#18181b' || owner.color === '#000000'));
            const isWhiteOwner = Boolean(owner && (owner.color === '#f8fafc' || owner.color === '#ffffff'));

            let hexFill = isCombatSector
              ? isConquestSector
                ? 'rgba(245, 158, 11, 0.22)'
                : 'rgba(225, 29, 72, 0.25)'
              : isExploreControlSector
              ? 'rgba(6, 182, 212, 0.28)'
              : sector.isSupernovaExploded
              ? 'rgba(239, 68, 68, 0.22)'
              : sector.isSupernova
              ? 'rgba(249, 115, 22, 0.16)'
              : sector.isBlackHole
              ? 'rgba(30, 27, 75, 0.92)'
              : sector.isNebula
              ? 'rgba(6, 78, 59, 0.20)'
              : sector.isPulsar
              ? 'rgba(3, 105, 161, 0.16)'
              : isActionHighlight
              ? 'rgba(234, 179, 8, 0.20)'
              : isStagedAbandon
              ? 'rgba(244, 63, 94, 0.22)'
              : owner
              ? (isBlackOwner ? 'rgba(63, 63, 70, 0.38)' : `${owner.color}15`)
              : isCenter
              ? 'rgba(15, 23, 42, 0.98)'
              : 'rgba(15, 23, 42, 0.95)';

            let hexStroke = isCombatSector
              ? isConquestSector
                ? '#f59e0b'
                : '#f43f5e'
              : isExploreControlSector
              ? '#06b6d4'
              : sector.isSupernovaExploded
              ? '#ef4444'
              : sector.isSupernova
              ? '#f97316'
              : sector.isBlackHole
              ? '#818cf8'
              : sector.isNebula
              ? '#10b981'
              : sector.isPulsar
              ? '#38bdf8'
              : isActionHighlight
              ? '#fbbf24'
              : isSelected
              ? '#38bdf8'
              : isStagedAbandon
              ? '#f43f5e'
              : owner
              ? (isBlackOwner ? '#000000' : owner.color)
              : isCenter
              ? '#cbd5e1'
              : '#334155';

            let hexStrokeWidth = isCombatSector
              ? '4.5'
              : isExploreControlSector
              ? '4.5'
              : isActionHighlight
              ? '3.5'
              : isSelected && !(sector.isNebula && selectedSubsector)
              ? '3'
              : isStagedAbandon
              ? '3'
              : owner
              ? (isBlackOwner ? '3.5' : '2.5')
              : isCenter
              ? '2.2'
              : '1.5';
            let hexStrokeDasharray: string | undefined = isStagedAbandon ? '4 3' : undefined;

            if (buildMode) {
              if (isBuildSelected) {
                hexFill = 'rgba(245, 158, 11, 0.22)';
                hexStroke = '#fbbf24';
                hexStrokeWidth = '3.5';
              } else if (isBuildEligible) {
                hexFill = 'rgba(245, 158, 11, 0.08)';
                hexStroke = '#f59e0b';
                hexStrokeWidth = '2.5';
                hexStrokeDasharray = '5 3';
              }
            } else if (moveMode) {
              if (isMoveConnectedDest) {
                hexFill = 'rgba(16, 185, 129, 0.22)';
                hexStroke = '#10b981';
                hexStrokeWidth = '3.2';
              } else if (isMoveOrigin) {
                if (!sector.isNebula) {
                  hexFill = 'rgba(6, 182, 212, 0.22)';
                  hexStroke = '#06b6d4';
                  hexStrokeWidth = '3.5';
                }
              } else if (hasMoveableShips) {
                hexStroke = '#38bdf8';
                hexStrokeWidth = '2.5';
                hexStrokeDasharray = '5 3';
              }
            } else if (blackHoleReturnMode) {
              const isBHReturnDest = blackHoleReturnMode.legalSectorIds.includes(sector.id);
              const isBHReturnSelected = blackHoleReturnMode.selectedSectorId === sector.id;
              if (isBHReturnSelected) {
                hexFill = 'rgba(99, 102, 241, 0.28)';
                hexStroke = '#a5b4fc';
                hexStrokeWidth = '4';
              } else if (isBHReturnDest) {
                hexFill = 'rgba(99, 102, 241, 0.12)';
                hexStroke = '#818cf8';
                hexStrokeWidth = '2.5';
                hexStrokeDasharray = '5 3';
              }
            }

            return (
              <g
                key={sector.id}
                onClick={(e) => {
                  e.stopPropagation();
                  if (blackHoleReturnMode && blackHoleReturnMode.legalSectorIds.includes(sector.id)) {
                    blackHoleReturnMode.onSelectSector?.(sector.id);
                    onSelectSector(sector);
                    return;
                  }
                  if (buildMode && isBuildEligible) {
                    buildMode.onSelectSector(sector.id);
                    return;
                  }
                  if (moveMode) {
                    if (isMoveConnectedDest) {
                      moveMode.onSelectDestinationSector(sector.id);
                      return;
                    }
                    if (hasMoveableShips) {
                      moveMode.onSelectShipSector(sector.id);
                      return;
                    }
                  }
                  onSelectSector(sector);
                }}
                className="cursor-pointer group"
              >
                {/* Sector Hexagon Polygon */}
                <polygon
                  points={getHexCornerPoints(x, y, HEX_RADIUS - 2)}
                  fill={hexFill}
                  stroke={hexStroke}
                  strokeWidth={hexStrokeWidth}
                  strokeDasharray={hexStrokeDasharray}
                  className="transition-colors group-hover:stroke-slate-200"
                />

                {/* Pulsating interactive halo for selected shipyard or destination */}
                {blackHoleReturnMode && blackHoleReturnMode.legalSectorIds.includes(sector.id) && (
                  <polygon
                    points={getHexCornerPoints(x, y, HEX_RADIUS + 3)}
                    fill="none"
                    stroke={blackHoleReturnMode.selectedSectorId === sector.id ? '#c7d2fe' : '#818cf8'}
                    strokeWidth={blackHoleReturnMode.selectedSectorId === sector.id ? 2.5 : 1.5}
                    strokeDasharray={blackHoleReturnMode.selectedSectorId === sector.id ? undefined : '4 3'}
                    className="animate-pulse pointer-events-none"
                  />
                )}
                {isBuildSelected && (
                  <polygon
                    points={getHexCornerPoints(x, y, HEX_RADIUS + 3)}
                    fill="none"
                    stroke="#fbbf24"
                    strokeWidth="2.5"
                    strokeDasharray="5 3"
                    className="animate-pulse pointer-events-none"
                  />
                )}
                {isMoveConnectedDest && (
                  <polygon
                    points={getHexCornerPoints(x, y, HEX_RADIUS + 3)}
                    fill="rgba(16, 185, 129, 0.12)"
                    stroke="#34d399"
                    strokeWidth="2.5"
                    strokeDasharray="5 3"
                    className="animate-pulse pointer-events-none"
                  />
                )}
                {isMoveOrigin && (
                  <polygon
                    points={getHexCornerPoints(x, y, HEX_RADIUS + 3)}
                    fill="none"
                    stroke="#06b6d4"
                    strokeWidth="2.5"
                    strokeDasharray="5 3"
                    className="animate-pulse pointer-events-none"
                  />
                )}
                {isCombatSector && (
                  <polygon
                    points={getHexCornerPoints(x, y, HEX_RADIUS + 4)}
                    fill="none"
                    stroke={isConquestSector ? '#f59e0b' : '#f43f5e'}
                    strokeWidth="3.5"
                    strokeDasharray="6 3"
                    className="animate-pulse pointer-events-none"
                  />
                )}
                {isExploreControlSector && !isCombatSector && (
                  <polygon
                    points={getHexCornerPoints(x, y, HEX_RADIUS + 4)}
                    fill="rgba(6, 182, 212, 0.18)"
                    stroke="#06b6d4"
                    strokeWidth="3.5"
                    strokeDasharray="6 3"
                    className="animate-pulse pointer-events-none"
                  />
                )}
                {isActionHighlight && !isCombatSector && (
                  <polygon
                    points={getHexCornerPoints(x, y, HEX_RADIUS + 3)}
                    fill="rgba(234, 179, 8, 0.10)"
                    stroke="#fbbf24"
                    strokeWidth="2.5"
                    strokeDasharray="4 2"
                    className="animate-pulse pointer-events-none"
                  />
                )}
                {hoveredHighlightSectorId === sector.id && (
                  <polygon
                    data-testid={`hovered-sector-highlight-${sector.id}`}
                    points={getHexCornerPoints(x, y, HEX_RADIUS + 6)}
                    fill="rgba(251, 146, 60, 0.18)"
                    stroke="#fb923c"
                    strokeWidth="4"
                    strokeDasharray="7 3"
                    className="animate-pulse pointer-events-none"
                  />
                )}

                {/* Wormholes on 6 Edges */}
                {([0, 1, 2, 3, 4, 5] as HexEdge[]).map((edge) => {
                  const hasWormhole = hasWormholeOnEdge(sector, edge);
                  if (!hasWormhole) return null;
                  const edgePos = getHexEdgeCenter(x, y, HEX_RADIUS - 2, edge);

                  // Check if adjacent sector exists and shares a connected wormhole (including rotating candidate tile)
                  const neighborCoord = getNeighborCoord(sector.coord, edge);
                  const candidateNeighbor =
                    pendingExplore && areCoordsEqual(neighborCoord, pendingExplore.target)
                      ? {
                          ...pendingExplore.candidateTile,
                          coord: pendingExplore.target,
                          rotation: pendingExplore.rotation,
                        }
                      : null;
                  const neighborSector =
                    state.sectors.find((s) => areCoordsEqual(s.coord, neighborCoord)) ||
                    candidateNeighbor;
                  const hasWormholeGen =
                    activePlayer ? playerHasWormholeGenerator(activePlayer) : false;
                  let isConnected = neighborSector
                    ? areSectorsConnected(sector, neighborSector, hasWormholeGen, state.warpedUniverse?.conduits)
                    : false;

                  // Bug 138: Check if this edge connects across a Warped Universe conduit to another half-wormhole
                  if (!isConnected && state.warpedUniverse?.conduits) {
                    const conduitInfo = getWarpConduitForSectorEdge(sector.coord, edge, state.warpedUniverse.conduits);
                    if (conduitInfo) {
                      const targetSector =
                        state.sectors.find((s) => areCoordsEqual(s.coord, conduitInfo.targetCoord)) ||
                        (candidateNeighbor && areCoordsEqual(candidateNeighbor.coord, conduitInfo.targetCoord)
                          ? candidateNeighbor
                          : null);
                      if (targetSector) {
                        const targetHasWormhole = hasWormholeOnEdge(targetSector, conduitInfo.targetEdge);
                        if (hasWormhole && (targetHasWormhole || hasWormholeGen)) {
                          isConnected = true;
                        }
                      }
                    }
                  }

                  return (
                    <g
                      key={`wormhole_${edge}`}
                      transform={`translate(${edgePos.x}, ${edgePos.y}) rotate(${edgePos.angle})`}
                    >
                      {/* Semicircle curving INWARD into the hex towards local -X */}
                      <path
                        d="M 0 -13 A 13 13 0 0 0 0 13 Z"
                        fill={isConnected ? 'rgba(255, 255, 255, 0.9)' : 'rgba(255, 255, 255, 0.25)'}
                        stroke="#ffffff"
                        strokeWidth={isConnected ? '2.5' : '2'}
                        strokeDasharray={isConnected ? undefined : '3.5 2'}
                      />
                      {/* Inner concentric portal arc in pure white */}
                      <path
                        d="M 0 -7 A 7 7 0 0 0 0 7"
                        fill="none"
                        stroke="#ffffff"
                        strokeWidth="1.5"
                      />
                      {/* Setup Arrow pointing toward Galactic Center on Home Sectors */}
                      {sector.sectorNumber >= 221 && sector.sectorNumber <= 238 && ((edge - sector.rotation) % 6 + 6) % 6 === 0 && (
                        <path
                          d="M -18 -4 L -13 0 L -18 4"
                          fill="none"
                          stroke="#f59e0b"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}
                    </g>
                  );
                })}

                {/* Sector Number High-Contrast Badge */}
                <g transform={`translate(${x}, ${y - HEX_RADIUS + (showGrid ? 16 : 15)})`} className="pointer-events-none">
                  <rect
                    x={isCenter ? -28 : -25}
                    y={showGrid ? -12 : -9}
                    width={isCenter ? 56 : 50}
                    height={showGrid ? 24 : 18}
                    rx="4"
                    fill="rgba(2, 6, 23, 0.94)"
                    stroke={isCenter ? '#cbd5e1' : '#38bdf8'}
                    strokeWidth="1.3"
                  />
                  <text
                    x="0"
                    y={showGrid ? -1 : 3.5}
                    textAnchor="middle"
                    fill={isCenter ? '#f8fafc' : '#f0f9ff'}
                    fontSize={showGrid ? '9.5' : '11'}
                    fontFamily="monospace"
                    fontWeight="900"
                    letterSpacing="0.5"
                  >
                    {`SEC ${sector.sectorNumber}`}
                  </text>
                  {showGrid && (
                    <text
                      x="0"
                      y="9"
                      textAnchor="middle"
                      fill={isCenter ? '#cbd5e1' : '#38bdf8'}
                      fontSize="8.5"
                      fontFamily="monospace"
                      fontWeight="bold"
                      letterSpacing="0.3"
                    >
                      {`(${sector.coord.q}, ${sector.coord.r})`}
                    </text>
                  )}
                </g>

                {/* Sector VP Badge */}
                {((sector.victoryPoints || 0) > 0 || sector.structures?.monolith || sector.hasMonolith || sector.hasRareWarpPortal || sector.hasDiscoveryWarpPortal) && (() => {
                  const baseVP = sector.victoryPoints || 0;
                  const hasMonolith = !!(sector.structures?.monolith || sector.hasMonolith);
                  const warpVP = sector.hasRareWarpPortal ? 1 : (sector.hasDiscoveryWarpPortal ? 2 : 0);
                  const totalVP = baseVP + (hasMonolith ? 3 : 0) + warpVP;
                  const bonusParts: string[] = [];
                  if (hasMonolith) bonusParts.push('+3');
                  if (warpVP > 0) bonusParts.push(`+${warpVP}`);
                  const vpText = bonusParts.length > 0
                    ? (baseVP > 0 ? `★ ${baseVP}${bonusParts.join('')} VP` : `★ ${totalVP} VP`)
                    : `★ ${baseVP} VP`;
                  const rectWidth = bonusParts.length > 0 ? (baseVP > 0 ? 56 : 40) : 36;
                  return (
                    <g transform={`translate(${x}, ${y - HEX_RADIUS + (showGrid ? 37 : 32)})`} className="pointer-events-none">
                      <rect
                        x={-rectWidth / 2}
                        y="-7"
                        width={rectWidth}
                        height="14"
                        rx="3.5"
                        fill="#1e1b4b"
                        stroke={hasMonolith ? '#818cf8' : warpVP > 0 ? '#c084fc' : '#f59e0b'}
                        strokeWidth="1.2"
                      />
                      <text
                        x="0"
                        y="3.5"
                        textAnchor="middle"
                        fill={hasMonolith ? '#c7d2fe' : warpVP > 0 ? '#f3e8ff' : '#fbbf24'}
                        fontSize="9"
                        fontWeight="900"
                        letterSpacing="0.3"
                      >
                        {vpText}
                      </text>
                    </g>
                  );
                })()}

                {/* Active Combat Badge */}
                {isCombatSector && (
                  <g transform={`translate(${x}, ${y - HEX_RADIUS + (showGrid ? 51 : 46)})`} className="pointer-events-none">
                    <rect
                      x="-38"
                      y="-8"
                      width="76"
                      height="16"
                      rx="8"
                      fill="#881337"
                      stroke="#f43f5e"
                      strokeWidth="1.5"
                    />
                    <text
                      x="0"
                      y="3.5"
                      textAnchor="middle"
                      fill="#ffe4e6"
                      fontSize="9"
                      fontFamily="monospace"
                      fontWeight="900"
                      letterSpacing="0.8"
                    >
                      ⚔️ COMBAT
                    </text>
                  </g>
                )}

                {/* Recent Action Highlight Badge (Bug 87) */}
                {isActionHighlight && !isCombatSector && (
                  <g transform={`translate(${x}, ${y - 48})`} className="pointer-events-none">
                    <rect
                      x="-38"
                      y="-8"
                      width="76"
                      height="16"
                      rx="8"
                      fill="#78350f"
                      stroke="#fbbf24"
                      strokeWidth="1.5"
                    />
                    <text
                      x="0"
                      y="3.5"
                      textAnchor="middle"
                      fill="#fef3c7"
                      fontSize="8.5"
                      fontFamily="monospace"
                      fontWeight="900"
                      letterSpacing="0.6"
                    >
                      {state.lastConfirmedAction?.actionType === 'BUILD'
                        ? '🔨 BUILT'
                        : state.lastConfirmedAction?.actionType === 'MOVE'
                        ? '🚀 MOVED'
                        : '✨ ACTION'}
                    </text>
                  </g>
                )}

                {/* Warp Portal Structure / Tile Icon (Bug 61 & Bug 208) */}
                {(sector.hasWarpPortal || sector.structures?.warpPortal || sector.hasRareWarpPortal || sector.hasDiscoveryWarpPortal || sector.sectorNumber === 281 || sector.sectorNumber === 381 || sector.sectorNumber === 382) && (
                  <g
                    transform={`translate(${
                      sector.structures?.monolith || sector.hasMonolith
                        ? x - 24
                        : sector.ancientsCount > 0
                        ? x - 24
                        : sector.hasArtifact || sector.discoveryTile
                        ? x + 24
                        : x - 20
                    }, ${y - 12})`}
                    className="pointer-events-none"
                  >
                    {/* Glowing outer portal ring */}
                    <circle cx="0" cy="0" r="10" fill="#2e1065" stroke="#a855f7" strokeWidth="1.5" className="animate-pulse" />
                    <circle cx="0" cy="0" r="7" fill="#3b0764" stroke="#c084fc" strokeWidth="1" strokeDasharray="3 2" />
                    <circle cx="0" cy="0" r="4" fill="#0f172a" stroke="#e9d5ff" strokeWidth="0.8" />
                    <circle cx="0" cy="0" r="1.5" fill="#f3e8ff" />
                    {sector.hasRareWarpPortal && (
                      <g transform="translate(0, 15)">
                        <rect x="-11" y="-5" width="22" height="10" rx="2.5" fill="#581c87" stroke="#d8b4fe" strokeWidth="0.8" />
                        <text x="0" y="3" textAnchor="middle" fill="#f5d0fe" fontSize="7" fontWeight="900">
                          +1 VP
                        </text>
                      </g>
                    )}
                  </g>
                )}

                {/* Monolith Structure Icon (Bug 208) */}
                {(sector.structures?.monolith || sector.hasMonolith) && (
                  <g
                    transform={`translate(${
                      sector.hasWarpPortal || sector.structures?.warpPortal || sector.hasRareWarpPortal || sector.hasDiscoveryWarpPortal || sector.sectorNumber === 281 || sector.sectorNumber === 381 || sector.sectorNumber === 382
                        ? x + 22
                        : sector.ancientsCount > 0
                        ? x + 24
                        : sector.hasArtifact || sector.discoveryTile
                        ? x - 24
                        : x + 20
                    }, ${y - 12})`}
                    className="pointer-events-none"
                  >
                    <rect x="-6" y="8" width="12" height="2.5" rx="0.5" fill="#1e1b4b" stroke="#818cf8" strokeWidth="0.8" />
                    <polygon
                      points="-4,8 4,8 3,-9 -3,-9"
                      fill="#0f172a"
                      stroke="#818cf8"
                      strokeWidth="1.2"
                    />
                    <line x1="0" y1="-6" x2="0" y2="5" stroke="#a5b4fc" strokeWidth="1" strokeLinecap="round" />
                    <rect x="-7" y="-18" width="14" height="8" rx="2" fill="#312e81" stroke="#818cf8" strokeWidth="0.8" />
                    <text
                      x="0"
                      y="-12"
                      textAnchor="middle"
                      fill="#e0e7ff"
                      fontSize="6"
                      fontWeight="900"
                    >
                      +3
                    </text>
                  </g>
                )}

                {/* Center / Discovery / Ancient / Artifact Badges */}
                {sector.hasGCDS && (
                  <g transform={`translate(${x - 12}, ${y - 37})`}>
                    <Shield className="text-purple-400" width="24" height="24" />
                  </g>
                )}

                {sector.ancientsCount > 0 && !sector.hasGCDS && !sector.isNebula && (
                  <g transform={`translate(${x - 12}, ${y - 20})`}>
                    <Crosshair className="text-rose-500 animate-pulse" width="24" height="24" />
                    <text x="12" y="32" textAnchor="middle" fill="#f43f5e" fontSize="10" fontWeight="bold">
                      {sector.ancientsCount} Ancient
                    </text>
                  </g>
                )}

                {/* Artifact Icon (+ Remnants of Ra Power of the Ancients paired slot when controlled by Ra) */}
                {sector.hasArtifact && (() => {
                  const hasDiscovery = sector.discoveryTile || (sector.hasDiscovery && !sector.discoveryClaimed);
                  const hasWarp = sector.hasWarpPortal || sector.structures?.warpPortal || sector.hasRareWarpPortal || sector.hasDiscoveryWarpPortal;
                  const hasMono = sector.structures?.monolith || sector.hasMonolith;
                  const hasOther = sector.hasGCDS || sector.ancientsCount > 0 || hasDiscovery;
                  const nativePlanetsCount = (sector.planets || []).filter((p) => !p.isRaArtifactSlot).length;
                  const isMultiPlanet = nativePlanetsCount >= 4;
                  const raSlotIndex = (sector.planets || []).findIndex((p) => p.isRaArtifactSlot);
                  const raPlanet = raSlotIndex >= 0 ? sector.planets[raSlotIndex] : undefined;

                  const basePosX = (hasWarp && hasMono)
                    ? x
                    : isMultiPlanet
                    ? x - 26
                    : !hasOther
                    ? x
                    : sector.hasGCDS
                    ? x - 26
                    : (sector.ancientsCount > 0 && hasDiscovery)
                    ? x - 26
                    : sector.ancientsCount > 0
                    ? x - 26
                    : x - 18;
                  const posY = (hasWarp && hasMono)
                    ? y - 26
                    : sector.hasGCDS
                    ? y - 24
                    : isMultiPlanet
                    ? y - 22
                    : !hasOther
                    ? y - 18
                    : y - 18;

                  const artX = raPlanet && (!hasOther || (hasWarp && hasMono)) ? basePosX - 8 : basePosX;
                  const raSlotX = artX + 15;
                  const raColonizer = raPlanet ? state.players.find((p) => p.id === raPlanet.colonizedBy) : undefined;
                  const isRaColonizableNow =
                    !state.pendingBankruptcy &&
                    Boolean(raPlanet && !raPlanet.colonizedBy) &&
                    sector.discOwner === colonizingPlayer?.id &&
                    !(state.phase === 'UPKEEP_PHASE' && hasOpponentShipsForUpkeepColonize(sector, colonizingPlayer)) &&
                    Boolean(colonizingPlayer && colonizingPlayer.colonyShips && colonizingPlayer.colonyShips.ready > 0);
                  const raResColor =
                    raPlanet?.colonizedResource === 'money'
                      ? '#facc15'
                      : raPlanet?.colonizedResource === 'science'
                      ? '#ec4899'
                      : raPlanet?.colonizedResource === 'material'
                      ? '#b45309'
                      : undefined;

                  return (
                    <g>
                      <g
                        transform={`translate(${artX}, ${posY})`}
                        className="pointer-events-none"
                      >
                        <polygon
                          points="0,-6 6,0 0,6 -6,0"
                          fill="#0284c7"
                          stroke="#38bdf8"
                          strokeWidth="1.2"
                        />
                        <text
                          x="0"
                          y="2.5"
                          textAnchor="middle"
                          fill="#f0f9ff"
                          fontSize="6.5"
                          fontWeight="bold"
                        >
                          A
                        </text>
                      </g>

                      {raPlanet && (
                        <>
                          <line
                            x1={artX + 6}
                            y1={posY}
                            x2={raSlotX - 6.5}
                            y2={posY}
                            stroke="#fbbf24"
                            strokeWidth="1.3"
                            strokeDasharray="2 1"
                            className="pointer-events-none"
                          />
                          <g
                            data-testid={`ra-artifact-slot-${sector.sectorNumber}`}
                            transform={`translate(${raSlotX}, ${posY})`}
                            onClick={(e) => {
                              if (!raPlanet.colonizedBy && sector.discOwner === colonizingPlayer?.id) {
                                e.stopPropagation();
                                onSelectSector(sector);
                              }
                            }}
                            className={!raPlanet.colonizedBy && sector.discOwner === colonizingPlayer?.id ? 'cursor-pointer' : undefined}
                          >
                            <title>
                              {l(
                                'Power of the Ancients: Extra Artifact-key population cube slot (disappears if control is lost)',
                                '先祖力场：遗物钥匙附加人口格位（失去该星区控制权时消失）'
                              )}
                            </title>
                            {state.phase === 'UPKEEP_PHASE' && isRaColonizableNow && (
                              <circle
                                r="9"
                                fill="none"
                                stroke="#22d3ee"
                                strokeWidth="1.8"
                                strokeDasharray="3 1.5"
                                className="animate-pulse"
                              />
                            )}
                            {/* Sky + Gold octagonal Artifact frame separating it visually from physical planets */}
                            <polygon
                              points="-4,-7 4,-7 7,-4 7,4 4,7 -4,7 -7,4 -7,-4"
                              fill="rgba(12, 74, 110, 0.92)"
                              stroke="#38bdf8"
                              strokeWidth="1.3"
                              strokeDasharray={raPlanet.colonizedBy ? 'none' : '2.5 1.2'}
                            />
                            <rect
                              x="-5"
                              y="-5"
                              width="10"
                              height="10"
                              rx="2"
                              fill="rgba(15, 23, 42, 0.9)"
                              stroke="#fbbf24"
                              strokeWidth="1.1"
                            />
                            {raPlanet.colonizedBy ? (
                              <>
                                <rect
                                  x="-3.6"
                                  y="-3.6"
                                  width="7.2"
                                  height="7.2"
                                  rx="1.2"
                                  fill={raColonizer?.color || '#ec4899'}
                                  stroke="#ffffff"
                                  strokeWidth="1"
                                />
                                {raResColor && (
                                  <circle
                                    cx="4.5"
                                    cy="-4.5"
                                    r="2.2"
                                    fill={raResColor}
                                    stroke="#0f172a"
                                    strokeWidth="0.7"
                                  />
                                )}
                              </>
                            ) : (
                              <text
                                x="0"
                                y="2.6"
                                textAnchor="middle"
                                fill="#fde68a"
                                fontSize="7"
                                fontWeight="900"
                                className="pointer-events-none select-none"
                              >
                                ✦
                              </text>
                            )}
                          </g>
                        </>
                      )}
                    </g>
                  );
                })()}

                {(sector.discoveryTile || (sector.hasDiscovery && !sector.discoveryClaimed)) && !sector.isNebula && (() => {
                  const isCenter = sector.hasGCDS || sector.sectorNumber === 1;
                  const posX = sector.isBlackHole
                    ? x + 28
                    : isCenter
                    ? x + 26
                    : (sector.ancientsCount > 0 && sector.hasArtifact)
                    ? x + 26
                    : sector.ancientsCount > 0
                    ? x + 18
                    : sector.hasArtifact
                    ? x + 18
                    : x;
                  const posY = sector.isBlackHole
                    ? y - 10
                    : isCenter
                    ? y - 24
                    : y - 18;

                  return (
                    <g
                      transform={`translate(${posX}, ${posY})`}
                      className="pointer-events-none"
                    >
                      <rect
                        x="-7"
                        y="-7"
                        width="14"
                        height="14"
                        rx="2.5"
                        transform="rotate(45)"
                        fill="#f59e0b"
                        stroke="#fbbf24"
                        strokeWidth="1.5"
                      />
                      <text
                        x="0"
                        y="3.5"
                        textAnchor="middle"
                        fill="#78350f"
                        fontSize="9"
                        fontWeight="900"
                      >
                        ★
                      </text>
                    </g>
                  );
                })()}

                {/* Galactic Events: Pulsar Action Spaces */}
                {sector.isPulsar && (() => {
                  const pulsarState = state.galacticEvents?.pulsars?.[sector.id];
                  const isPulsarOwned = Boolean(sector.discOwner);
                  const isPulsarUsed = Boolean(pulsarState?.activatedThisRound);
                  const activePulsarSlot = pulsarState?.currentSlot || sector.pulsarSlot || 'move';
                  const hasShips = sector.ships.length > 0;
                  const statusY = hasShips ? 31 : 36;
                  return (
                    <g transform={`translate(${x}, ${y - 4})`} className="pointer-events-none">
                      <circle
                        cx="0"
                        cy="0"
                        r="10"
                        fill={isPulsarOwned && isPulsarUsed ? '#1e293b' : '#0369a1'}
                        stroke={isPulsarOwned && isPulsarUsed ? '#64748b' : '#38bdf8'}
                        strokeWidth="1.5"
                        className={isPulsarOwned && !isPulsarUsed ? 'animate-pulse' : undefined}
                        opacity={isPulsarOwned && isPulsarUsed ? '0.75' : '1'}
                      />
                      <circle cx="0" cy="0" r="5" fill={isPulsarOwned && isPulsarUsed ? '#475569' : '#e0f2fe'} />
                      <text
                        x="0"
                        y="2"
                        textAnchor="middle"
                        fill={isPulsarOwned && isPulsarUsed ? '#cbd5e1' : '#0369a1'}
                        fontSize="7"
                        fontWeight="bold"
                      >
                        P
                      </text>

                      {[
                        { slot: 'move', label: 'MOV', cx: 0, cy: -24 },
                        { slot: 'build', label: 'BUI', cx: 22, cy: 12 },
                        { slot: 'upgrade', label: 'UPG', cx: -22, cy: 12 },
                      ].map((sp) => {
                        const isOccupied = activePulsarSlot === sp.slot && isPulsarOwned;
                        const discOwnerPlayer = state.players.find((p) => p.id === sector.discOwner);
                        return (
                          <g
                            key={sp.slot}
                            transform={`translate(${sp.cx}, ${sp.cy})`}
                            opacity={isOccupied && isPulsarUsed ? 0.55 : 1}
                          >
                            <circle
                              cx="0"
                              cy="0"
                              r="8"
                              fill={isOccupied ? (discOwnerPlayer?.color || '#3b82f6') : '#0f172a'}
                              stroke={isOccupied ? (isPulsarUsed ? '#94a3b8' : '#ffffff') : '#64748b'}
                              strokeWidth="1.2"
                              strokeDasharray={isOccupied && isPulsarUsed ? '2 1' : undefined}
                            />
                            <text
                              x="0"
                              y="2.5"
                              textAnchor="middle"
                              fill={isOccupied ? '#ffffff' : '#94a3b8'}
                              fontSize="5.5"
                              fontWeight="bold"
                              fontFamily="monospace"
                            >
                              {sp.label}
                            </text>
                          </g>
                        );
                      })}

                      {isPulsarOwned && (
                        <g data-testid={`pulsar-status-${sector.sectorNumber}`} transform={`translate(0, ${statusY})`}>
                          <rect
                            x="-21"
                            y="-5.5"
                            width="42"
                            height="11"
                            rx="5.5"
                            fill={isPulsarUsed ? 'rgba(30, 41, 59, 0.94)' : 'rgba(6, 78, 59, 0.94)'}
                            stroke={isPulsarUsed ? '#64748b' : '#34d399'}
                            strokeWidth="1"
                          />
                          <circle
                            cx="-13.5"
                            cy="0"
                            r="2.2"
                            fill={isPulsarUsed ? '#64748b' : '#34d399'}
                          />
                          <text
                            x="2.5"
                            y="2.3"
                            textAnchor="middle"
                            fill={isPulsarUsed ? '#94a3b8' : '#6ee7b7'}
                            fontSize="6"
                            fontWeight="900"
                            fontFamily="monospace"
                            letterSpacing="0.3"
                          >
                            {isPulsarUsed ? l('USED', '已用') : l('READY', '可用')}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })()}

                {/* Galactic Events: Black Hole Vortex */}
                {sector.isBlackHole && (
                  <g transform={`translate(${x}, ${y - 4})`} className="pointer-events-none">
                    <circle cx="0" cy="0" r="18" fill="none" stroke="#6366f1" strokeWidth="1" strokeDasharray="4 3" className="animate-spin" />
                    <circle cx="0" cy="0" r="13" fill="#1e1b4b" stroke="#a5b4fc" strokeWidth="1.5" />
                    <circle cx="0" cy="0" r="7" fill="#020617" />
                    <text x="0" y="2.5" textAnchor="middle" fill="#c7d2fe" fontSize="7" fontWeight="900">BH</text>
                    <rect x="-30" y="16" width="60" height="11" rx="3" fill="rgba(15, 23, 42, 0.9)" stroke="#6366f1" strokeWidth="0.8" />
                    <text x="0" y="24" textAnchor="middle" fill="#c7d2fe" fontSize="6.5" fontWeight="bold">
                      {sector.sectorNumber === 396 ? l('Ring I Return', '第 I 环回归') : l('Empty Zone Return', '空域回归')}
                    </text>
                    {state.galacticEvents?.blackHoleDelayedShips && state.galacticEvents.blackHoleDelayedShips.length > 0 && (
                      <g transform="translate(0, -22)">
                        <rect x="-34" y="-6" width="68" height="12" rx="3" fill="#1e1b4b" stroke="#818cf8" strokeWidth="0.9" />
                        <text x="0" y="2.5" textAnchor="middle" fill="#e0e7ff" fontSize="6.5" fontWeight="bold">
                          ⏳ {state.galacticEvents.blackHoleDelayedShips.length} {l('Trapped', '滞留')} (R{Math.min(...state.galacticEvents.blackHoleDelayedShips.map((s) => s.returnRound))})
                        </text>
                      </g>
                    )}
                  </g>
                )}

                {/* Galactic Events: Supernova / Exploded Supernova */}
                {sector.isSupernova && (
                  <g transform={`translate(${x}, ${y - 4})`} className="pointer-events-none">
                    {sector.isSupernovaExploded ? (
                      <g>
                        <circle cx="0" cy="0" r="18" fill="#450a0a" stroke="#ef4444" strokeWidth="1.5" strokeDasharray="3 2" />
                        <text x="0" y="-2" textAnchor="middle" fill="#fca5a5" fontSize="12" fontWeight="900">💥</text>
                        <rect x="-32" y="10" width="64" height="12" rx="3" fill="#7f1d1d" stroke="#ef4444" strokeWidth="1" />
                        <text x="0" y="18.5" textAnchor="middle" fill="#fef2f2" fontSize="7" fontWeight="900" letterSpacing="0.5">
                          {l('EXPLODED', '已爆发')}
                        </text>
                      </g>
                    ) : (
                      <g>
                        <circle cx="0" cy="0" r="14" fill="#7c2d12" stroke="#ea580c" strokeWidth="1.5" className="animate-pulse" />
                        <circle cx="0" cy="0" r="8" fill="#ffedd5" />
                        <text x="0" y="2.5" textAnchor="middle" fill="#ea580c" fontSize="6.5" fontWeight="900">NOVA</text>
                      </g>
                    )}
                  </g>
                )}

                {/* Galactic Events: Nebula Subsectors */}
                {sector.isNebula && (() => {
                  const sub1HasDisc = sector.subsectors ? Boolean(sector.subsectors[0]?.discoveryTile) : true;
                  const sub2HasDisc = sector.subsectors ? Boolean(sector.subsectors[1]?.discoveryTile) : true;
                  const sub3HasAncient = sector.ships.some((s) => s.ownerId === 'ancient' && getNebulaShipSubsector(s) === 3);
                  const rot = sector.rotation || 0;
                  const rotDeg = rot * 60;
                  const wr = HEX_RADIUS - 3;
                  const curSub = isMoveOrigin && moveMode ? (moveMode.currentSimSubsector ?? 1) : null;
                  const activeSelectedSub = isSelected && selectedSubsector ? selectedSubsector : null;
                  const subConfigs: {
                    sub: 1 | 2 | 3;
                    polygon: string;
                    hasDisc: boolean;
                    hasAncient: boolean;
                  }[] = [
                    {
                      sub: 1,
                      polygon: `0,0 ${(-wr * 0.866).toFixed(2)},${(-wr * 0.5).toFixed(2)} 0,${(-wr).toFixed(2)} ${(wr * 0.866).toFixed(2)},${(-wr * 0.5).toFixed(2)}`,
                      hasDisc: sub1HasDisc,
                      hasAncient: false,
                    },
                    {
                      sub: 2,
                      polygon: `0,0 0,${wr.toFixed(2)} ${(-wr * 0.866).toFixed(2)},${(wr * 0.5).toFixed(2)} ${(-wr * 0.866).toFixed(2)},${(-wr * 0.5).toFixed(2)}`,
                      hasDisc: sub2HasDisc,
                      hasAncient: false,
                    },
                    {
                      sub: 3,
                      polygon: `0,0 ${(wr * 0.866).toFixed(2)},${(-wr * 0.5).toFixed(2)} ${(wr * 0.866).toFixed(2)},${(wr * 0.5).toFixed(2)} 0,${wr.toFixed(2)}`,
                      hasDisc: false,
                      hasAncient: sub3HasAncient,
                    },
                  ];
                  const handleWedgeClick = (e: React.MouseEvent, sub: 1 | 2 | 3) => {
                    e.stopPropagation();
                    if (blackHoleReturnMode && blackHoleReturnMode.legalSectorIds.includes(sector.id)) {
                      blackHoleReturnMode.onSelectSector?.(sector.id);
                      onSelectSector(sector, sub);
                      return;
                    }
                    if (buildMode && isBuildEligible) {
                      buildMode.onSelectSector(sector.id);
                      return;
                    }
                    if (moveMode) {
                      if (curSub && curSub !== sub) {
                        moveMode.onSelectDestinationSector(sector.id, sub);
                        return;
                      }
                      if (isMoveConnectedDest) {
                        moveMode.onSelectDestinationSector(sector.id, sub);
                        return;
                      }
                      if (hasMoveableShips) {
                        moveMode.onSelectShipSector(sector.id, sub);
                        return;
                      }
                    }
                    onSelectSector(sector, sub);
                  };
                  return (
                    <g>
                      {/* Rotated independently clickable 1/3 wedge polygons & Y-divider lines */}
                      <g transform={`translate(${x}, ${y}) rotate(${rotDeg})`}>
                        {subConfigs.map(({ sub, polygon, hasDisc, hasAncient }) => {
                          const isMoveTarget = Boolean(curSub && curSub !== sub);
                          const isSubSelected = activeSelectedSub === sub;
                          const isSubMoveOrigin = curSub === sub;
                          const fill = isSubSelected
                            ? 'rgba(6, 182, 212, 0.24)'
                            : isMoveTarget
                            ? 'rgba(16, 185, 129, 0.16)'
                            : isSubMoveOrigin
                            ? 'rgba(6, 182, 212, 0.22)'
                            : hasAncient
                            ? 'rgba(136, 19, 55, 0.16)'
                            : hasDisc
                            ? 'rgba(16, 185, 129, 0.08)'
                            : 'rgba(15, 23, 42, 0.05)';
                          return (
                            <polygon
                              key={`wedge-bg-${sub}`}
                              data-testid={`nebula-sub-${sub}-wedge-hit`}
                              points={polygon}
                              fill={fill}
                              className="pointer-events-auto cursor-pointer transition-colors hover:brightness-125"
                              onClick={(e) => handleWedgeClick(e, sub)}
                            />
                          );
                        })}
                        <line x1="0" y1="0" x2={HEX_RADIUS * 0.866} y2={-HEX_RADIUS * 0.5} stroke="#10b981" strokeWidth="1.2" strokeDasharray="3 2" opacity="0.75" className="pointer-events-none" />
                        <line x1="0" y1="0" x2="0" y2={HEX_RADIUS * 0.9} stroke="#10b981" strokeWidth="1.2" strokeDasharray="3 2" opacity="0.75" className="pointer-events-none" />
                        <line x1="0" y1="0" x2={-HEX_RADIUS * 0.866} y2={-HEX_RADIUS * 0.5} stroke="#10b981" strokeWidth="1.2" strokeDasharray="3 2" opacity="0.75" className="pointer-events-none" />
                        {/* Crisp border overlay for ONLY the selected 1/3 subsector */}
                        {subConfigs.map(({ sub, polygon }) => {
                          if (activeSelectedSub !== sub && curSub !== sub) return null;
                          return (
                            <polygon
                              key={`wedge-sel-${sub}`}
                              data-testid={`nebula-sub-${sub}-selected`}
                              points={polygon}
                              fill="none"
                              stroke={activeSelectedSub === sub ? '#22d3ee' : '#06b6d4'}
                              strokeWidth={activeSelectedSub === sub ? '2.6' : '2.2'}
                              strokeLinejoin="round"
                              className="pointer-events-none"
                            />
                          );
                        })}
                      </g>

                      {/* Upright per-subsector labels (Sub 1/2/3) & golden Discovery diamonds */}
                      {subConfigs.map(({ sub, hasDisc, hasAncient }) => {
                        const subShips = sector.ships.filter((s) => getNebulaShipSubsector(s) === sub);
                        const hasFleets = subShips.length > 0;
                        const { cx, cy } = getNebulaWedgeAnchor({ x, y }, sub, rot);
                        const isMoveTarget = Boolean(curSub && curSub !== sub);
                        const isSubSelected = activeSelectedSub === sub;
                        const headerY = hasDisc && hasFleets ? -12 : (hasDisc || hasFleets ? -8 : 0);
                        const discY = hasFleets ? 0 : 5;
                        return (
                          <g
                            key={`wedge-ui-${sub}`}
                            data-testid={`nebula-sub-${sub}-wedge`}
                            transform={`translate(${cx}, ${cy})`}
                            className="pointer-events-auto cursor-pointer"
                            onClick={(e) => handleWedgeClick(e, sub)}
                          >
                            <g transform={`translate(0, ${headerY})`}>
                              <rect
                                x="-17"
                                y="-5.5"
                                width="34"
                                height="11"
                                rx="3"
                                fill={
                                  isSubSelected || curSub === sub
                                    ? 'rgba(8, 51, 68, 0.95)'
                                    : hasAncient
                                    ? 'rgba(88, 28, 28, 0.9)'
                                    : 'rgba(6, 78, 59, 0.9)'
                                }
                                stroke={
                                  isSubSelected || curSub === sub
                                    ? '#22d3ee'
                                    : isMoveTarget
                                    ? '#34d399'
                                    : hasAncient
                                    ? '#f43f5e'
                                    : '#10b981'
                                }
                                strokeWidth={isSubSelected || curSub === sub ? '1.4' : '0.8'}
                                strokeDasharray={isMoveTarget ? '2 1' : 'none'}
                              />
                              <text
                                x="0"
                                y="2.2"
                                textAnchor="middle"
                                fill={isSubSelected || curSub === sub ? '#a5f3fc' : hasAncient ? '#fca5a5' : '#a7f3d0'}
                                fontSize="6.5"
                                fontWeight="bold"
                              >
                                {`Sub ${sub}`}
                              </text>
                            </g>

                            {hasDisc && (
                              <g data-testid={`nebula-sub-${sub}-discovery`} transform={`translate(0, ${discY})`}>
                                <rect
                                  x="-5.5"
                                  y="-5.5"
                                  width="11"
                                  height="11"
                                  rx="2"
                                  transform="rotate(45)"
                                  fill="#f59e0b"
                                  stroke="#fbbf24"
                                  strokeWidth="1.2"
                                />
                                <text x="0" y="2.8" textAnchor="middle" fill="#78350f" fontSize="7" fontWeight="900">
                                  ★
                                </text>
                              </g>
                            )}
                          </g>
                        );
                      })}
                    </g>
                  );
                })()}

                {/* Planets Display (native physical planets keep fixed layout; Ra Power of the Ancients slot renders next to Artifact [A]) */}
                {!sector.isSupernovaExploded && (() => {
                  const nativePlanets = sector.planets
                    .map((planet, pIdx) => ({ planet, pIdx }))
                    .filter((entry) => !entry.planet.isRaArtifactSlot);
                  return (
                  <g transform={`translate(${x}, ${y + (isCenter ? 10 : sector.isPulsar ? 16 : 6)})`}>
                    {nativePlanets.map(({ planet, pIdx }, nativeIdx) => {
                    const { offsetX, offsetY } = getPlanetSlotOffset(nativeIdx, nativePlanets.length);

                    const planetColor =
                      planet.resource === 'money'
                        ? '#facc15' // Bright Yellow (official physical game)
                        : planet.resource === 'science'
                        ? '#ec4899' // Pink/Magenta
                        : planet.resource === 'material'
                        ? '#854d0e' // Warm Brown
                        : '#94a3b8';

                    const colonizer = state.players.find((p) => p.id === planet.colonizedBy);

                    const hasPlanetTech =
                      !planet.isAdvanced ||
                      (planet.resource === 'money' && colonizingPlayer?.techTrack.researched.some((t) => t.id === 'advanced_economy')) ||
                      (planet.resource === 'science' && colonizingPlayer?.techTrack.researched.some((t) => t.id === 'advanced_labs')) ||
                      (planet.resource === 'material' && colonizingPlayer?.techTrack.researched.some((t) => t.id === 'advanced_mining')) ||
                      Boolean(colonizingPlayer?.techTrack.researched.some((t) => t.id === 'metasynthesis'));
                    const neededColonyShips = !hasPlanetTech && colonizingPlayer?.faction.id === 'techno_mages' ? 2 : 1;
                    const isUpkeepBlockedByOpponent =
                      state.phase === 'UPKEEP_PHASE' && hasOpponentShipsForUpkeepColonize(sector, colonizingPlayer);
                    const isColonizableNow =
                      !state.pendingBankruptcy &&
                      !planet.colonizedBy &&
                      sector.discOwner === colonizingPlayer?.id &&
                      !isUpkeepBlockedByOpponent &&
                      Boolean(colonizingPlayer && colonizingPlayer.colonyShips && colonizingPlayer.colonyShips.ready >= neededColonyShips) &&
                      (hasPlanetTech || colonizingPlayer?.faction.id === 'techno_mages');

                    return (
                      <g
                        key={planet.id}
                        transform={`translate(${offsetX}, ${offsetY})`}
                        onClick={(e) => {
                          if (!planet.colonizedBy && sector.discOwner === colonizingPlayer?.id) {
                            e.stopPropagation();
                            if (state.pendingBankruptcy || isUpkeepBlockedByOpponent || planet.isOrbital || planet.resource === 'any') {
                              onSelectSector(sector);
                            } else {
                              onColonizePlanet?.(sector.id, pIdx, planet.resource as any);
                            }
                          }
                        }}
                        className="cursor-pointer"
                      >
                        {/* Pre-upkeep colonization highlight halo (Bug 249) */}
                        {state.phase === 'UPKEEP_PHASE' && isColonizableNow && (
                          <rect
                            x="-9.5"
                            y="-9.5"
                            width="19"
                            height="19"
                            rx="4"
                            fill="none"
                            stroke="#22d3ee"
                            strokeWidth="2"
                            strokeDasharray="3 1.5"
                            className="animate-pulse"
                          />
                        )}
                        {planet.isOrbital ? (
                          <g className="orbital-station">
                            {/* Photovoltaic solar array wings */}
                            <line x1="-11" y1="0" x2="11" y2="0" stroke="#38bdf8" strokeWidth="1.5" strokeLinecap="round" />
                            <line x1="-10" y1="-3" x2="-10" y2="3" stroke="#38bdf8" strokeWidth="1.2" />
                            <line x1="10" y1="-3" x2="10" y2="3" stroke="#38bdf8" strokeWidth="1.2" />
                            {/* Habitat square cube slot (Bug 89: orbit symbol is cube not circle) */}
                            <rect
                              x="-6.5"
                              y="-6.5"
                              width="13"
                              height="13"
                              rx="2"
                              fill="#0f172a"
                              stroke="#38bdf8"
                              strokeWidth="1.8"
                              strokeDasharray={planet.colonizedBy ? 'none' : '3 1.5'}
                            />
                            {/* Station hub core or square population cube */}
                            {planet.colonizedBy ? (
                              <rect
                                x="-4"
                                y="-4"
                                width="8"
                                height="8"
                                rx="1.5"
                                fill={colonizer?.color || '#38bdf8'}
                                stroke="#ffffff"
                                strokeWidth="1.2"
                              />
                            ) : (
                              <rect
                                x="-3"
                                y="-3"
                                width="6"
                                height="6"
                                rx="1"
                                fill="#38bdf8"
                              />
                            )}
                          </g>
                        ) : (
                          <>
                            {planet.isAdvanced && (
                              <rect
                                x="-6.5"
                                y="-6.5"
                                width="13"
                                height="13"
                                rx="2"
                                fill="none"
                                stroke="#ffffff"
                                strokeWidth="4"
                              />
                            )}
                            <rect
                              x="-6.5"
                              y="-6.5"
                              width="13"
                              height="13"
                              rx="2"
                              fill="rgba(15, 23, 42, 0.95)"
                              stroke={planetColor}
                              strokeWidth="1.6"
                            />
                            {planet.colonizedBy ? (
                              <rect
                                x="-4.5"
                                y="-4.5"
                                width="9"
                                height="9"
                                rx="1.5"
                                fill={colonizer?.color || '#38bdf8'}
                                stroke="#ffffff"
                                strokeWidth="1.2"
                              />
                            ) : (
                              <rect
                                x="-3"
                                y="-3"
                                width="6"
                                height="6"
                                rx="1.2"
                                fill={planetColor}
                              />
                            )}
                            {planet.isAdvanced && (
                              <text
                                x="6"
                                y="-6"
                                fontSize="7"
                                fontWeight="black"
                                fill="#ffffff"
                                stroke="#0a0f1d"
                                strokeWidth="0.8"
                                paintOrder="stroke fill"
                                textAnchor="middle"
                                dominantBaseline="central"
                                className="pointer-events-none select-none font-bold"
                              >
                                ★
                              </text>
                            )}
                          </>
                        )}

                        {/* Lyra Shrine Marker */}
                        {planet.shrineOwner && (
                          <g transform="translate(0, -9)" className="pointer-events-none">
                            <title>{`Shrine of ${state.players.find((p) => p.id === planet.shrineOwner)?.name || 'Lyra'}`}</title>
                            <circle r="4" fill="#f97316" fillOpacity="0.5" />
                            <polygon points="0,-5 3.5,2 -3.5,2" fill="#ea580c" stroke="#fed7aa" strokeWidth="0.8" />
                            <circle cx="0" cy="-1" r="0.9" fill="#ffffff" />
                          </g>
                        )}
                      </g>
                    );
                  })}
                </g>
                  );
                })()}

                {/* Ships and Fleet Badges: Grouped by Owner with Ship Class and Counts (per subsector wedge for Nebula) */}
                {sector.ships.length > 0 && (() => {
                  const buildFleetGroups = (shipsList: SectorShip[]) => {
                    const ownerMap = new Map<string, SectorShip[]>();
                    for (const ship of shipsList) {
                      const list = ownerMap.get(ship.ownerId) || [];
                      list.push(ship);
                      ownerMap.set(ship.ownerId, list);
                    }

                    const groups: {
                      ownerId: string;
                      ownerName: string;
                      ownerColor: string;
                      ownerFactionId?: string;
                      isNpc: boolean;
                      typeCounts: { type: string; count: number; label: string }[];
                      totalDamage: number;
                      totalShips: number;
                    }[] = [];

                    for (const [ownerId, ships] of ownerMap.entries()) {
                      let ownerName = 'Commander';
                      let ownerColor = '#38bdf8';
                      let ownerFactionId: string | undefined;
                      let isNpc = false;

                      if (ownerId === 'ancient') {
                        ownerName = 'Ancient';
                        ownerColor = '#f43f5e';
                        isNpc = true;
                      } else if (ownerId === 'gcds') {
                        ownerName = 'GCDS';
                        ownerColor = '#fb7185';
                        isNpc = true;
                      } else if (ownerId === 'guardian') {
                        ownerName = 'Guardian';
                        ownerColor = '#ec4899';
                        isNpc = true;
                      } else {
                        const pl = state.players.find((p) => p.id === ownerId);
                        if (pl) {
                          ownerName = getPlayerShortName(pl);
                          ownerColor = pl.color;
                          ownerFactionId = pl.faction?.id;
                        }
                      }

                      const countMap: Record<string, number> = {};
                      let totalDamage = 0;
                      for (const s of ships) {
                        countMap[s.type] = (countMap[s.type] || 0) + 1;
                        totalDamage += s.damage;
                      }

                      const typeCounts: { type: string; count: number; label: string }[] = [];
                      if (countMap.interceptor) typeCounts.push({ type: 'interceptor', count: countMap.interceptor, label: 'Int' });
                      if (countMap.cruiser) typeCounts.push({ type: 'cruiser', count: countMap.cruiser, label: 'Cru' });
                      if (countMap.dreadnought) typeCounts.push({ type: 'dreadnought', count: countMap.dreadnought, label: 'Dre' });
                      if (countMap.starbase) typeCounts.push({ type: 'starbase', count: countMap.starbase, label: 'Sta' });
                      if (countMap.orbital) typeCounts.push({ type: 'orbital', count: countMap.orbital, label: 'Orb' });
                      if (countMap.ancient) typeCounts.push({ type: 'ancient', count: countMap.ancient, label: 'Anc' });
                      if (countMap.gcds) typeCounts.push({ type: 'gcds', count: countMap.gcds, label: 'GCDS' });
                      if (countMap.guardian) typeCounts.push({ type: 'guardian', count: countMap.guardian, label: 'Grd' });

                      groups.push({
                        ownerId,
                        ownerName,
                        ownerColor,
                        ownerFactionId,
                        isNpc,
                        typeCounts,
                        totalDamage,
                        totalShips: ships.length,
                      });
                    }
                    return groups;
                  };

                  const renderFleetBadge = (
                    group: ReturnType<typeof buildFleetGroups>[number],
                    offsetY: number,
                    isContested: boolean,
                    compact: boolean = false
                  ) => {
                    const isBlackFleet = group.ownerColor === '#18181b' || group.ownerColor === '#000000';
                    const isWhiteFleet = group.ownerColor === '#f8fafc' || group.ownerColor === '#ffffff';
                    const pillFill = isBlackFleet ? '#475569' : 'rgba(10, 15, 30, 0.94)';
                    const pillStroke = isBlackFleet ? '#cbd5e1' : group.ownerColor;
                    const dotFill = isBlackFleet ? '#09090b' : group.ownerColor;
                    const dotStroke = isWhiteFleet ? '#475569' : '#e2e8f0';
                    const shipFill = isBlackFleet ? '#09090b' : isWhiteFleet ? '#ffffff' : group.ownerColor;
                    const shipStroke = isBlackFleet ? '#cbd5e1' : isWhiteFleet ? '#ffffff' : group.ownerColor;
                    const shipFillOpacity = isBlackFleet ? 0.98 : isWhiteFleet ? 0.85 : 0.35;
                    const shipStrokeWidth = isBlackFleet ? 1.3 : 1.6;
                    const shipTextFill = isBlackFleet ? '#0f172a' : shipFill;
                    const unitScale = compact ? 7.5 / 25 : 9 / 25;
                    const segmentGap = compact ? 3.5 : 5;
                    const pillH = compact ? 13 : 16;
                    const countFontSize = compact ? 8 : 9;
                    const labelFontSize = compact ? 7 : 8;
                    const dotR = compact ? 2.8 : 3.5;
                    let cursorX = 0;
                    const segments = group.typeCounts.map((t) => {
                      const showIcon = shouldShowShipTypeIcon(t.type, group.ownerFactionId);
                      const iconLayout = getShipIconBoxes(t.type, group.ownerFactionId);
                      const iconW = showIcon ? iconLayout.width * unitScale : t.label.length * (compact ? 4.3 : 5.0);
                      const iconH = iconLayout.height * unitScale;
                      const countW = String(t.count).length * (compact ? 4.8 : 5.6);
                      const segStart = cursorX;
                      const iconX = segStart + countW + (showIcon ? 1.5 : 0.5);
                      cursorX = iconX + iconW + segmentGap;
                      return {
                        ...t,
                        showIcon,
                        segStart,
                        iconX,
                        iconW,
                        iconH,
                      };
                    });
                    const contentWidth = Math.max(0, cursorX - segmentGap);
                    const minW = compact ? 32 : 46;
                    const padW = compact ? 15 : 20;
                    const badgeWidth = Math.max(minW, Math.ceil(contentWidth + padW + (group.totalDamage > 0 ? 5 : 0)));
                    const startX = -badgeWidth / 2 + (compact ? 10.5 : 13);

                    return (
                      <g key={group.ownerId} transform={`translate(0, ${offsetY})`}>
                        {/* Fleet Background Pill */}
                        <rect
                          x={-badgeWidth / 2}
                          y={-pillH / 2}
                          width={badgeWidth}
                          height={pillH}
                          rx={compact ? 3.5 : 4}
                          fill={pillFill}
                          stroke={pillStroke}
                          strokeWidth={isContested ? '1.6' : '1.2'}
                          className={isContested ? 'animate-pulse' : ''}
                        />

                        {/* Owner Color Dot */}
                        <circle
                          cx={-badgeWidth / 2 + (compact ? 5.5 : 7)}
                          cy="0"
                          r={dotR}
                          fill={dotFill}
                          stroke={dotStroke}
                          strokeWidth="0.9"
                        />

                        {/* Ship Type Breakdown: count + blueprint-shaped box icon */}
                        {segments.map((seg) => (
                          <g key={seg.type} transform={`translate(${startX + seg.segStart}, 0)`}>
                            <text
                              x={0}
                              y={compact ? 2.6 : 3}
                              textAnchor="start"
                              fill="#ffffff"
                              fontSize={countFontSize}
                              fontWeight="bold"
                              fontFamily="monospace"
                            >
                              {seg.count}
                            </text>
                            {seg.showIcon ? (
                              <ShipTypeSvgBoxes
                                shipType={seg.type}
                                factionId={group.ownerFactionId}
                                x={seg.iconX - seg.segStart}
                                y={-seg.iconH / 2}
                                height={seg.iconH}
                                fill={shipFill}
                                stroke={shipStroke}
                                fillOpacity={shipFillOpacity}
                                strokeWidth={shipStrokeWidth}
                              />
                            ) : (
                              <text
                                x={seg.iconX - seg.segStart}
                                y={compact ? 2.6 : 3}
                                textAnchor="start"
                                fill={shipTextFill}
                                stroke={isBlackFleet ? '#e2e8f0' : 'none'}
                                strokeWidth={isBlackFleet ? '0.6' : undefined}
                                paintOrder="stroke"
                                fontSize={labelFontSize}
                                fontWeight="bold"
                                fontFamily="monospace"
                              >
                                {seg.label}
                              </text>
                            )}
                          </g>
                        ))}

                        {/* Damage indicator pip if any ship in fleet took damage */}
                        {group.totalDamage > 0 && (
                          <circle
                            cx={badgeWidth / 2 - (compact ? 4 : 5)}
                            cy={compact ? -3.5 : -4}
                            r={compact ? 2.1 : 2.5}
                            fill="#f43f5e"
                            stroke="#ffffff"
                            strokeWidth="0.5"
                          />
                        )}
                      </g>
                    );
                  };

                  if (sector.isNebula) {
                    const rot = sector.rotation || 0;
                    const sub1HasDisc = sector.subsectors ? Boolean(sector.subsectors[0]?.discoveryTile) : true;
                    const sub2HasDisc = sector.subsectors ? Boolean(sector.subsectors[1]?.discoveryTile) : true;
                    return (
                      <>
                        {([1, 2, 3] as const).map((sub) => {
                          const allSubShips = sector.ships.filter((s) => getNebulaShipSubsector(s) === sub);
                          if (allSubShips.length === 0) return null;
                          const allSubGroups = buildFleetGroups(allSubShips);
                          const isPeacefulCoexistenceOnly =
                            allSubGroups.length === 2 &&
                            allSubGroups.some((g) => g.ownerId === 'ancient') &&
                            allSubGroups.some((g) => g.ownerFactionId === 'descendants_of_draco' || g.ownerFactionId === 'children_of_light');
                          const isContested = allSubGroups.length > 1 && !isPeacefulCoexistenceOnly;
                          const hasDiscIcon = (sub === 1 && sub1HasDisc) || (sub === 2 && sub2HasDisc);
                          const { cx, cy } = getNebulaWedgeAnchor({ x, y }, sub, rot);
                          const fleetBaseY = hasDiscIcon ? 14 : 6;
                          return (
                            <g
                              key={`nebula-fleets-${sub}`}
                              data-testid={`nebula-sub-${sub}-fleets`}
                              transform={`translate(${cx}, ${cy + fleetBaseY})`}
                              className="pointer-events-none"
                            >
                              {allSubGroups.map((group, gIdx) => {
                                const offsetY = (gIdx - (allSubGroups.length - 1) / 2) * 14;
                                return (
                                  <g
                                    key={group.ownerId}
                                    data-testid={group.ownerId === 'ancient' ? `nebula-sub-${sub}-ancient` : undefined}
                                  >
                                    {renderFleetBadge(group, offsetY, isContested, true)}
                                  </g>
                                );
                              })}
                            </g>
                          );
                        })}
                      </>
                    );
                  }

                  const fleetGroups = buildFleetGroups(sector.ships);
                  const isPeacefulCoexistenceOnly =
                    fleetGroups.length === 2 &&
                    fleetGroups.some((g) => g.ownerId === 'ancient') &&
                    fleetGroups.some((g) => g.ownerFactionId === 'descendants_of_draco' || g.ownerFactionId === 'children_of_light');
                  const isContested = fleetGroups.length > 1 && !isPeacefulCoexistenceOnly;

                  return (
                    <g transform={`translate(${x}, ${y + (isCenter ? 38 : sector.isPulsar ? 42 : 34)})`}>
                      {fleetGroups.map((group, gIdx) => {
                        const offsetY = (gIdx - (fleetGroups.length - 1) / 2) * 17;
                        return renderFleetBadge(group, offsetY, isContested, false);
                      })}
                    </g>
                  );
                })()}

                {/* Influence Disc Indicator (or Holy Communion Prayer Token Badge when uncontrolled) */}
                {owner ? (
                  <circle
                    cx={x}
                    cy={y + HEX_RADIUS - 18}
                    r="8"
                    fill={owner.color}
                    stroke={isWhiteOwner ? '#475569' : '#ffffff'}
                    strokeWidth={isBlackOwner ? '2' : '1.5'}
                    className="shadow-lg"
                  />
                ) : (
                  sector.prayerTokensByPlayer &&
                  Object.values(sector.prayerTokensByPlayer).some((v) => v > 0) && (() => {
                    const totalPrayer = Object.values(sector.prayerTokensByPlayer!).reduce((a, b) => a + b, 0);
                    const neutralAncients = Math.max(
                      sector.ancientsCount || 0,
                      sector.ships.filter((s) => s.ownerId === 'ancient').length
                    );
                    const targetNeeded = Math.max(1, neutralAncients) * 2;
                    return (
                      <g
                        data-testid={`hex-prayer-badge-${sector.sectorNumber}`}
                        transform={`translate(${x}, ${y + HEX_RADIUS - 16})`}
                        className="pointer-events-none"
                      >
                        <rect
                          x="-22"
                          y="-7.5"
                          width="44"
                          height="15"
                          rx="7.5"
                          fill="rgba(74, 4, 78, 0.96)"
                          stroke="#e879f9"
                          strokeWidth="1.3"
                        />
                        <text
                          x="0"
                          y="3"
                          textAnchor="middle"
                          fill="#fae8ff"
                          fontSize="8.5"
                          fontWeight="900"
                          fontFamily="monospace"
                        >
                          🙏 {totalPrayer}/{targetNeeded}
                        </text>
                      </g>
                    );
                  })()
                )}

                {/* Draft Phase Seat & Sequence Indicator */}
                {state.phase === 'DRAFT_PHASE' && state.factionDraft && sector.discOwner && state.factionDraft.assignedPositions?.[sector.discOwner] !== undefined && (() => {
                  const pId = sector.discOwner!;
                  const seatIdx = state.players.findIndex((pl) => pl.id === pId);
                  const drafterLabel = getSeatedPlayerName(
                    owner || { id: pId },
                    seatIdx >= 0 ? seatIdx : undefined,
                    state.members
                  );
                  const seatPos = state.factionDraft!.assignedPositions[pId]! + 1;
                  const turnOrderNum = state.turnOrder.indexOf(pId) + 1;
                  const draftOrderNum = state.factionDraft!.draftOrder.indexOf(pId) + 1;
                  const isCurrentDrafter = state.factionDraft!.draftOrder[state.factionDraft!.currentDraftIndex] === pId;
                  const isEmptyDraftSlot = sector.id.startsWith('draft_slot_');
                  const accentStroke = isCurrentDrafter ? '#818cf8' : (owner?.color === '#18181b' || owner?.color === '#000000' ? '#94a3b8' : (owner?.color || '#64748b'));

                  if (isEmptyDraftSlot) {
                    return (
                      <g transform={`translate(${x}, ${y + 2})`} className="pointer-events-none">
                        <rect
                          x="-46"
                          y="-22"
                          width="92"
                          height="44"
                          rx="8"
                          fill="rgba(15, 23, 42, 0.92)"
                          stroke={accentStroke}
                          strokeWidth={isCurrentDrafter ? '2' : '1.4'}
                        />
                        <text
                          x="0"
                          y="-8"
                          textAnchor="middle"
                          fill={isCurrentDrafter ? '#c7d2fe' : '#f8fafc'}
                          fontSize="10"
                          fontFamily="monospace"
                          fontWeight="900"
                        >
                          {isCurrentDrafter
                            ? l(`POS ${seatPos} ★ NOW`, `位置 ${seatPos} ★ 当前`)
                            : l(`POS ${seatPos}`, `位置 ${seatPos}`)}
                        </text>
                        <text
                          x="0"
                          y="4.5"
                          textAnchor="middle"
                          fill="#e2e8f0"
                          fontSize="8.5"
                          fontWeight="700"
                        >
                          {drafterLabel.slice(0, 14)}
                        </text>
                        <text
                          x="0"
                          y="16.5"
                          textAnchor="middle"
                          fill="#fbbf24"
                          fontSize="8"
                          fontFamily="monospace"
                          fontWeight="700"
                        >
                          {l(`T#${turnOrderNum} • D#${draftOrderNum}`, `行#${turnOrderNum} • 选#${draftOrderNum}`)}
                        </text>
                      </g>
                    );
                  }

                  return (
                    <g transform={`translate(${x}, ${y + HEX_RADIUS - 36})`} className="pointer-events-none">
                      <rect
                        x="-42"
                        y="-7.5"
                        width="84"
                        height="15"
                        rx="4"
                        fill="rgba(15, 23, 42, 0.94)"
                        stroke={accentStroke}
                        strokeWidth="1.2"
                      />
                      <text
                        x="0"
                        y="3"
                        textAnchor="middle"
                        fill="#e0e7ff"
                        fontSize="8"
                        fontFamily="monospace"
                        fontWeight="800"
                      >
                        {l(`POS ${seatPos} T#${turnOrderNum} D#${draftOrderNum}`, `位${seatPos} 行#${turnOrderNum} 选#${draftOrderNum}`)}
                      </text>
                    </g>
                  );
                })()}

                {/* Build Mode Interactive Overlay Badges */}
                {buildMode && isBuildEligible && (
                  <g transform={`translate(${x}, ${y - HEX_RADIUS + (sector.victoryPoints > 0 ? (showGrid ? 53 : 48) : (showGrid ? 39 : 34))})`} className="pointer-events-none">
                    <rect
                      x="-38"
                      y="-8"
                      width="76"
                      height="16"
                      rx="8"
                      fill={isBuildSelected ? '#78350f' : '#451a03'}
                      stroke={isBuildSelected ? '#fbbf24' : '#f59e0b'}
                      strokeWidth={isBuildSelected ? '1.8' : '1'}
                      className={isBuildSelected ? 'animate-pulse' : ''}
                    />
                    <text
                      x="0"
                      y="3.5"
                      textAnchor="middle"
                      fill={isBuildSelected ? '#fef08a' : '#fde68a'}
                      fontSize="8.5"
                      fontWeight="black"
                      letterSpacing="0.5"
                    >
                      {isBuildSelected ? '★ SHIPYARD' : 'SHIPYARD'}
                    </text>
                  </g>
                )}

                {buildMode && queuedBuild && queuedBuild.summary && (
                  <g transform={`translate(${x}, ${y + HEX_RADIUS - 34})`} className="pointer-events-none">
                    <rect
                      x="-36"
                      y="-7"
                      width="72"
                      height="14"
                      rx="7"
                      fill="#451a03"
                      stroke="#fbbf24"
                      strokeWidth="1.2"
                    />
                    <text
                      x="0"
                      y="3"
                      textAnchor="middle"
                      fill="#fef08a"
                      fontSize="8"
                      fontWeight="bold"
                    >
                      + {queuedBuild.summary}
                    </text>
                  </g>
                )}

                {/* Move Mode Interactive Overlay Badges */}
                {moveMode && isMoveConnectedDest && (() => {
                  let nebulaTargetSub: 1 | 2 | 3 | undefined;
                  if (sector.isNebula && moveMode.currentSimSectorId && moveMode.currentSimSectorId !== sector.id) {
                    const originSec = state.sectors.find((s) => s.id === moveMode.currentSimSectorId);
                    if (originSec) {
                      const edgeFromTo = getEdgeBetween(originSec.coord, sector.coord);
                      if (edgeFromTo !== null) {
                        const entryEdge = (edgeFromTo + 3) % 6;
                        nebulaTargetSub = getNebulaSubsectorForOuterEdge(entryEdge as HexEdge, sector.rotation || 0);
                      }
                    }
                  }
                  const badgeWidth = nebulaTargetSub ? 122 : 96;
                  const label = nebulaTargetSub ? `➔ SEC ${sector.sectorNumber} SUB ${nebulaTargetSub}` : '➔ MOVE HERE';
                  return (
                    <g transform={`translate(${x}, ${y - 10})`} className="pointer-events-none">
                      <rect
                        x={-badgeWidth / 2}
                        y="-11"
                        width={badgeWidth}
                        height="22"
                        rx="11"
                        fill="#064e3b"
                        stroke="#10b981"
                        strokeWidth="1.8"
                        className="animate-pulse"
                      />
                      <text
                        x="0"
                        y="3.5"
                        textAnchor="middle"
                        fill="#6ee7b7"
                        fontSize={nebulaTargetSub ? "8.5" : "9.5"}
                        fontWeight="black"
                        letterSpacing="0.5"
                      >
                        {label}
                      </text>
                    </g>
                  );
                })()}

                {moveMode && isMoveOrigin && (() => {
                  const originSub = sector.isNebula ? moveMode.currentSimSubsector : undefined;
                  const badgeWidth = originSub ? 116 : 80;
                  const label = originSub ? `🎯 SEC ${sector.sectorNumber} SUB ${originSub}` : '🎯 CURRENT';
                  return (
                    <g transform={`translate(${x}, ${y - HEX_RADIUS + (sector.victoryPoints > 0 ? 48 : 34)})`} className="pointer-events-none">
                      <rect
                        x={-badgeWidth / 2}
                        y="-8"
                        width={badgeWidth}
                        height="16"
                        rx="8"
                        fill="#083344"
                        stroke="#06b6d4"
                        strokeWidth="1.6"
                        className="animate-pulse"
                      />
                      <text
                        x="0"
                        y="3.5"
                        textAnchor="middle"
                        fill="#67e8f9"
                        fontSize={originSub ? "8" : "8.5"}
                        fontWeight="black"
                        letterSpacing="0.5"
                      >
                        {label}
                      </text>
                    </g>
                  );
                })()}
              </g>
            );
          })}

          {/* Warped Universe: Wormhole Conduit Flow Lines */}
          {state.warpedUniverse?.active &&
            state.warpedUniverse.conduits.map((c) => {
              const { ptA, ptB, pathD } = getWarpConduitSpline(c, HEX_RADIUS);

              const secA = state.sectors.find((s) => areCoordsEqual(s.coord, c.coordA));
              const secB = state.sectors.find((s) => areCoordsEqual(s.coord, c.coordB));
              const hasWormholeGen = activePlayer ? playerHasWormholeGenerator(activePlayer) : false;
              const isConnected =
                secA && secB ? areSectorsConnected(secA, secB, hasWormholeGen, state.warpedUniverse?.conduits) : false;

              return (
                <g key={`flow_conduit_${c.id}`} data-conduit-id={c.id} className="pointer-events-none">
                  {/* Outer ambient glow */}
                  <path
                    d={pathD}
                    fill="none"
                    stroke={isConnected ? 'rgba(168, 85, 247, 0.45)' : 'rgba(148, 163, 184, 0.18)'}
                    strokeWidth={isConnected ? 9 : 6}
                    strokeLinecap="round"
                  />
                  {/* Main conduit stream */}
                  <path
                    d={pathD}
                    fill="none"
                    stroke={isConnected ? '#c084fc' : '#64748b'}
                    strokeWidth={isConnected ? 3.5 : 2}
                    strokeDasharray={isConnected ? undefined : '6 4'}
                    strokeLinecap="round"
                  />
                  {/* Active animated pulses */}
                  {isConnected && (
                    <path
                      d={pathD}
                      fill="none"
                      stroke="#f3e8ff"
                      strokeWidth="1.5"
                      strokeDasharray="6 14"
                      className="animate-pulse"
                    />
                  )}
                  {/* Gateway nodes at sector edges */}
                  <circle
                    cx={ptA.x}
                    cy={ptA.y}
                    r="4.5"
                    fill={isConnected ? '#a855f7' : '#475569'}
                    stroke="#ffffff"
                    strokeWidth="1.5"
                  />
                  <circle
                    cx={ptB.x}
                    cy={ptB.y}
                    r="4.5"
                    fill={isConnected ? '#a855f7' : '#475569'}
                    stroke="#ffffff"
                    strokeWidth="1.5"
                  />
                </g>
              );
            })}

          {/* Planned Fleet Movement Flight Paths & Vectors */}
          {moveMode && moveMode.plannedMoves.length > 0 && (
            <g key="fleet_movement_paths" className="pointer-events-auto">
              {moveMode.plannedMoves.map((m, idx) => {
                const fromSec = state.sectors.find((s) => s.id === m.fromSectorId);
                const toSec = state.sectors.find((s) => s.id === m.toSectorId);
                if (!fromSec || !toSec) return null;

                const hexFromCenter = hexToPixel(fromSec.coord, HEX_RADIUS);
                const hexToCenter = hexToPixel(toSec.coord, HEX_RADIUS);
                const isInternalNebulaShift = fromSec.id === toSec.id && fromSec.isNebula;

                // Resolve fromSubsector
                let fromSub: 1 | 2 | 3 = 1;
                if (fromSec.isNebula) {
                  if (m.fromSubsector) {
                    fromSub = m.fromSubsector;
                  } else {
                    const prevMove = moveMode.plannedMoves
                      .slice(0, idx)
                      .reverse()
                      .find((pm) => pm.shipId === m.shipId && pm.toSectorId === fromSec.id);
                    if (prevMove?.targetSubsector) {
                      fromSub = prevMove.targetSubsector;
                    } else {
                      const sh = fromSec.ships.find((s) => s.id === m.shipId);
                      fromSub = (sh?.subsector || 1) as 1 | 2 | 3;
                    }
                  }
                }

                // Resolve targetSubsector
                let toSub: 1 | 2 | 3 = 1;
                if (toSec.isNebula) {
                  if (m.targetSubsector) {
                    toSub = m.targetSubsector;
                  } else if (isInternalNebulaShift) {
                    toSub = fromSub === 1 ? 2 : (fromSub === 2 ? 3 : 1);
                  } else {
                    const edgeFromTo = getEdgeBetween(fromSec.coord, toSec.coord);
                    const entryEdge = edgeFromTo !== null ? ((edgeFromTo + 3) % 6) : 0;
                    toSub = getNebulaSubsectorForOuterEdge(entryEdge as HexEdge, toSec.rotation || 0);
                  }
                }

                const pFrom = fromSec.isNebula
                  ? getSubsectorCenterPixel(hexFromCenter, fromSub, fromSec.rotation || 0)
                  : hexFromCenter;
                const pTo = toSec.isNebula
                  ? getSubsectorCenterPixel(hexToCenter, toSub, toSec.rotation || 0)
                  : hexToCenter;

                const dx = pTo.x - pFrom.x;
                const dy = pTo.y - pFrom.y;
                const dist = Math.hypot(dx, dy);
                const angle = dist > 0.001 ? Math.atan2(dy, dx) : 0;

                const startTrim = fromSec.isNebula ? 10 : 22;
                const endTrim = toSec.isNebula ? 12 : 36;

                let startX = pFrom.x + Math.cos(angle) * startTrim;
                let startY = pFrom.y + Math.sin(angle) * startTrim;
                let endX = pTo.x - Math.cos(angle) * endTrim;
                let endY = pTo.y - Math.sin(angle) * endTrim;

                if (dist <= startTrim + endTrim && dist > 0.001) {
                  startX = pFrom.x + Math.cos(angle) * (dist * 0.15);
                  startY = pFrom.y + Math.sin(angle) * (dist * 0.15);
                  endX = pTo.x - Math.cos(angle) * (dist * 0.2);
                  endY = pTo.y - Math.sin(angle) * (dist * 0.2);
                }

                let ctrlX: number;
                let ctrlY: number;
                let badgeX: number;
                let badgeY: number;

                if (isInternalNebulaShift) {
                  const midX = (startX + endX) / 2;
                  const midY = (startY + endY) / 2;
                  const outX = midX - hexFromCenter.x;
                  const outY = midY - hexFromCenter.y;
                  const outDist = Math.hypot(outX, outY);
                  const outNormX = outDist > 0.001 ? outX / outDist : 0;
                  const outNormY = outDist > 0.001 ? outY / outDist : 0;
                  const bowAmount = 9;
                  ctrlX = midX + outNormX * bowAmount;
                  ctrlY = midY + outNormY * bowAmount;
                  badgeX = ctrlX + outNormX * 7;
                  badgeY = ctrlY + outNormY * 7;
                } else {
                  const midX = (startX + endX) / 2;
                  const midY = (startY + endY) / 2;
                  const perpOffset = (idx % 2 === 0 ? 1 : -1) * 16;
                  ctrlX = midX - Math.sin(angle) * perpOffset;
                  ctrlY = midY + Math.cos(angle) * perpOffset;
                  badgeX = ctrlX;
                  badgeY = ctrlY;
                }

                const pathD = `M ${startX} ${startY} Q ${ctrlX} ${ctrlY} ${endX} ${endY}`;

                const badgeWidth = isInternalNebulaShift ? 52 : 68;
                const badgeText = isInternalNebulaShift
                  ? (m.activationIndex !== undefined
                      ? `Act ${m.activationIndex + 1}.${m.stepInActivation || 1}`
                      : `#${idx + 1}`)
                  : (m.activationIndex !== undefined
                      ? `Act ${m.activationIndex + 1}.${m.stepInActivation || 1} ${m.shipType.slice(0, 3).toUpperCase()}`
                      : `#${idx + 1} ${m.shipType.slice(0, 3).toUpperCase()}`);

                return (
                  <g key={m.id} className="group cursor-pointer">
                    {/* Glowing trajectory shadow */}
                    <path
                      d={pathD}
                      fill="none"
                      stroke="#0284c7"
                      strokeWidth="6"
                      opacity="0.4"
                    />
                    {/* Animated dashed trajectory line with cyan arrow marker */}
                    <path
                      d={pathD}
                      fill="none"
                      stroke="#38bdf8"
                      strokeWidth="2.5"
                      strokeDasharray="6 3"
                      markerEnd="url(#move_arrow_cyan)"
                    />
                    {/* Waypoint pill badge at midpoint */}
                    <g
                      transform={`translate(${badgeX}, ${badgeY})`}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveMode.onRemovePlannedMove?.(idx);
                      }}
                    >
                      <rect
                        x={-badgeWidth / 2}
                        y="-8"
                        width={badgeWidth}
                        height="16"
                        rx="8"
                        fill="#0f172a"
                        stroke="#38bdf8"
                        strokeWidth="1.5"
                        className="group-hover:stroke-rose-400 group-hover:fill-rose-950/80 transition-colors"
                      />
                      <text
                        x="0"
                        y="3"
                        textAnchor="middle"
                        fill="#38bdf8"
                        fontSize={isInternalNebulaShift ? "8" : "9"}
                        fontWeight="bold"
                        fontFamily="monospace"
                        className="group-hover:fill-rose-300"
                      >
                        {badgeText}
                      </text>
                    </g>
                  </g>
                );
              })}
            </g>
          )}

          {/* Candidate Exploration Tile Rendered in Real-Time on the Galaxy Map */}
          {pendingExplore && (() => {
            const { x, y } = hexToPixel(pendingExplore.target, HEX_RADIUS);
            const fromPixel = hexToPixel(pendingExplore.from, HEX_RADIUS);
            const simulatedTile: SectorTile = {
              ...pendingExplore.candidateTile,
              coord: pendingExplore.target,
              rotation: pendingExplore.rotation,
            };
            const hasWormholeGen =
              activePlayer ? playerHasWormholeGenerator(activePlayer) : false;
            const sourceSector = state.sectors.find((s) => areCoordsEqual(s.coord, pendingExplore.from));
            const isConnected = isLegallyConnectedToPlayerSectors(
              state.sectors,
              pendingExplore.target,
              simulatedTile,
              activePlayer?.id,
              hasWormholeGen,
              sourceSector,
              state.warpedUniverse?.conduits
            );

            const connectedPlayerSectors = state.sectors.filter((s) => {
              const isAdjacent = areCoordsAdjacent(s.coord, pendingExplore.target);
              const hasConduit = state.warpedUniverse?.conduits && state.warpedUniverse.conduits.some(
                (c) =>
                  (areCoordsEqual(s.coord, c.coordA) && areCoordsEqual(pendingExplore.target, c.coordB)) ||
                  (areCoordsEqual(s.coord, c.coordB) && areCoordsEqual(pendingExplore.target, c.coordA))
              );
              if (!isAdjacent && !hasConduit) return false;
              const isPlayerSector = s.discOwner === activePlayer?.id || s.ships?.some((ship) => ship.ownerId === activePlayer?.id);
              if (!isPlayerSector) return false;
              return areSectorsConnected(s, simulatedTile, hasWormholeGen, state.warpedUniverse?.conduits);
            });

            return (
              <g
                key="candidate_explore_tile"
                className="cursor-pointer group"
                onClick={(e) => {
                  e.stopPropagation();
                  onRotateExplore?.(1);
                }}
              >
                {/* Connection Vectors between Connected Player Sectors and Candidate */}
                {connectedPlayerSectors.length > 0 ? (
                  connectedPlayerSectors.map((cs) => {
                    const csPixel = hexToPixel(cs.coord, HEX_RADIUS);
                    return (
                      <line
                        key={`conn_${cs.id}`}
                        x1={csPixel.x}
                        y1={csPixel.y}
                        x2={x}
                        y2={y}
                        stroke="#38bdf8"
                        strokeWidth="3"
                        strokeDasharray="6 4"
                        strokeOpacity="0.85"
                      />
                    );
                  })
                ) : (
                  <line
                    x1={fromPixel.x}
                    y1={fromPixel.y}
                    x2={x}
                    y2={y}
                    stroke="#f43f5e"
                    strokeWidth="3"
                    strokeDasharray="6 4"
                    strokeOpacity="0.8"
                  />
                )}

                {/* Outer animated halo ring */}
                <polygon
                  points={getHexCornerPoints(x, y, HEX_RADIUS + 3)}
                  fill="none"
                  stroke={isConnected ? '#06b6d4' : '#fb7185'}
                  strokeWidth="1.5"
                  strokeOpacity="0.5"
                  className="animate-pulse"
                />

                {/* Candidate Sector Hexagon Polygon */}
                <polygon
                  points={getHexCornerPoints(x, y, HEX_RADIUS - 2)}
                  fill={
                    pendingExplore.candidateTile.isNebula
                      ? 'rgba(6, 78, 59, 0.45)'
                      : pendingExplore.candidateTile.isBlackHole ||
                        pendingExplore.candidateTile.sectorNumber === 396 ||
                        pendingExplore.candidateTile.sectorNumber === 399
                      ? 'rgba(30, 27, 75, 0.92)'
                      : 'rgba(15, 23, 42, 0.95)'
                  }
                  stroke={
                    isConnected
                      ? pendingExplore.candidateTile.isNebula
                        ? '#10b981'
                        : pendingExplore.candidateTile.isBlackHole ||
                          pendingExplore.candidateTile.sectorNumber === 396 ||
                          pendingExplore.candidateTile.sectorNumber === 399
                        ? '#818cf8'
                        : '#38bdf8'
                      : '#f43f5e'
                  }
                  strokeWidth="3"
                  strokeDasharray={isConnected ? undefined : '6 4'}
                  className="transition-colors"
                />

                {/* Galactic Events: Nebula Subsectors for Candidate Tile */}
                {pendingExplore.candidateTile.isNebula && (() => {
                  const candRotDeg = ((pendingExplore.rotation || 0) * 60);
                  return (
                    <g transform={`translate(${x}, ${y}) rotate(${candRotDeg})`} className="pointer-events-none">
                      <line x1="0" y1="0" x2={HEX_RADIUS * 0.866} y2={-HEX_RADIUS * 0.5} stroke="#10b981" strokeWidth="1" strokeDasharray="3 2" opacity="0.6" />
                      <line x1="0" y1="0" x2="0" y2={HEX_RADIUS * 0.9} stroke="#10b981" strokeWidth="1" strokeDasharray="3 2" opacity="0.6" />
                      <line x1="0" y1="0" x2={-HEX_RADIUS * 0.866} y2={-HEX_RADIUS * 0.5} stroke="#10b981" strokeWidth="1" strokeDasharray="3 2" opacity="0.6" />
                      <g transform={`translate(0, -28) rotate(${-candRotDeg})`}>
                        <rect x="-18" y="-6" width="36" height="12" rx="3" fill="rgba(6, 78, 59, 0.9)" stroke="#10b981" strokeWidth="0.8" />
                        <text x="0" y="2.5" textAnchor="middle" fill="#a7f3d0" fontSize="6.5" fontWeight="bold">{l('Sub 1 ❓', '子区1 ❓')}</text>
                      </g>
                      <g transform={`translate(-25, 18) rotate(${-candRotDeg})`}>
                        <rect x="-18" y="-6" width="36" height="12" rx="3" fill="rgba(6, 78, 59, 0.9)" stroke="#10b981" strokeWidth="0.8" />
                        <text x="0" y="2.5" textAnchor="middle" fill="#a7f3d0" fontSize="6.5" fontWeight="bold">{l('Sub 2 ❓', '子区2 ❓')}</text>
                      </g>
                      <g transform={`translate(25, 18) rotate(${-candRotDeg})`}>
                        <rect x="-18" y="-6" width="36" height="12" rx="3" fill="rgba(88, 28, 28, 0.9)" stroke="#f43f5e" strokeWidth="0.8" />
                        <text x="0" y="2.5" textAnchor="middle" fill="#fca5a5" fontSize="6.5" fontWeight="bold">{l('Sub 3 👾', '子区3 👾')}</text>
                      </g>
                    </g>
                  );
                })()}

                {/* Wormholes on 6 Edges with real-time rotation */}
                {([0, 1, 2, 3, 4, 5] as HexEdge[]).map((edge) => {
                  const hasWormhole = hasWormholeOnEdge(simulatedTile, edge);
                  if (!hasWormhole) return null;
                  const edgePos = getHexEdgeCenter(x, y, HEX_RADIUS - 2, edge);

                  // Check if adjacent sector exists and shares a connected wormhole
                  const neighborCoord = getNeighborCoord(simulatedTile.coord, edge);
                  const neighborSector = state.sectors.find((s) => areCoordsEqual(s.coord, neighborCoord));
                  let isNeighborConnected = neighborSector
                    ? areSectorsConnected(simulatedTile, neighborSector, hasWormholeGen, state.warpedUniverse?.conduits)
                    : false;

                  if (!isNeighborConnected && state.warpedUniverse?.conduits) {
                    const conduitInfo = getWarpConduitForSectorEdge(simulatedTile.coord, edge, state.warpedUniverse.conduits);
                    if (conduitInfo) {
                      const targetSector = state.sectors.find((s) => areCoordsEqual(s.coord, conduitInfo.targetCoord));
                      if (targetSector) {
                        const targetHasWormhole = hasWormholeOnEdge(targetSector, conduitInfo.targetEdge);
                        if (hasWormhole && (targetHasWormhole || hasWormholeGen)) {
                          isNeighborConnected = true;
                        }
                      }
                    }
                  }

                  return (
                    <g
                      key={`candidate_wh_${edge}`}
                      transform={`translate(${edgePos.x}, ${edgePos.y}) rotate(${edgePos.angle})`}
                    >
                      {/* Semicircle curving INWARD into the hex towards local -X */}
                      <path
                        d="M 0 -14 A 14 14 0 0 0 0 14 Z"
                        fill={isNeighborConnected ? '#38bdf8' : 'rgba(255, 255, 255, 0.75)'}
                        stroke={isNeighborConnected ? '#7dd3fc' : '#ffffff'}
                        strokeWidth={isNeighborConnected ? '3' : '2.2'}
                      />
                      <path
                        d="M 0 -7 A 7 7 0 0 0 0 7"
                        fill={isNeighborConnected ? '#0284c7' : 'rgba(15, 23, 42, 0.8)'}
                        stroke={isNeighborConnected ? '#bae6fd' : '#cbd5e1'}
                        strokeWidth="1.5"
                      />
                      {/* Center indicator dot at edge boundary */}
                      <circle
                        cx="0"
                        cy="0"
                        r="2.5"
                        fill={isNeighborConnected ? '#38bdf8' : '#ffffff'}
                      />
                    </g>
                  );
                })}

                {/* Sector Header / Stats */}
                <text
                  x={x}
                  y={y - HEX_RADIUS + 22}
                  textAnchor="middle"
                  fill="#cbd5e1"
                  fontSize="11"
                  fontWeight="bold"
                  letterSpacing="0.5"
                >
                  SEC {pendingExplore.candidateTile.sectorNumber} ({pendingExplore.candidateTile.victoryPoints} VP) • ({pendingExplore.target.q}, {pendingExplore.target.r})
                </text>

                {/* Center / Ancient / Discovery / Artifact Badges */}
                {pendingExplore.candidateTile.ancientsCount > 0 && !pendingExplore.candidateTile.isNebula && (
                  <g transform={`translate(${x - 12}, ${y - 20})`}>
                    <Crosshair className="text-rose-500 animate-pulse" width="24" height="24" />
                    <text x="12" y="32" textAnchor="middle" fill="#f43f5e" fontSize="10" fontWeight="bold">
                      {pendingExplore.candidateTile.ancientsCount} Ancient
                    </text>
                  </g>
                )}

                {pendingExplore.candidateTile.hasDiscovery && !pendingExplore.candidateTile.isNebula && (() => {
                  const isCenter = pendingExplore.candidateTile.sectorNumber === 1;
                  const isBlackHole = pendingExplore.candidateTile.isBlackHole ||
                    pendingExplore.candidateTile.sectorNumber === 396 ||
                    pendingExplore.candidateTile.sectorNumber === 399;
                  const posX = isBlackHole
                    ? x + 28
                    : isCenter
                    ? x + 26
                    : (pendingExplore.candidateTile.ancientsCount > 0 && pendingExplore.candidateTile.hasArtifact)
                    ? x + 26
                    : pendingExplore.candidateTile.ancientsCount > 0
                    ? x + 18
                    : pendingExplore.candidateTile.hasArtifact
                    ? x + 18
                    : x;
                  const posY = isBlackHole ? y - 10 : isCenter ? y - 24 : y - 18;

                  return (
                    <g transform={`translate(${posX}, ${posY})`}>
                      <rect
                        x="-7"
                        y="-7"
                        width="14"
                        height="14"
                        rx="2.5"
                        transform="rotate(45)"
                        fill="#f59e0b"
                        stroke="#fbbf24"
                        strokeWidth="1.5"
                      />
                      <text x="0" y="3.5" textAnchor="middle" fill="#78350f" fontSize="9" fontWeight="900">
                        ★
                      </text>
                    </g>
                  );
                })()}

                {pendingExplore.candidateTile.hasArtifact && (() => {
                  const hasOther = pendingExplore.candidateTile.ancientsCount > 0 || pendingExplore.candidateTile.hasDiscovery;
                  const isMultiPlanet = pendingExplore.candidateTile.planets && pendingExplore.candidateTile.planets.length >= 4;
                  const isCenter = pendingExplore.candidateTile.sectorNumber === 1;
                  const posX = isMultiPlanet
                    ? x - 26
                    : isCenter
                    ? x - 26
                    : !hasOther
                    ? x
                    : (pendingExplore.candidateTile.ancientsCount > 0 && pendingExplore.candidateTile.hasDiscovery)
                    ? x - 26
                    : pendingExplore.candidateTile.ancientsCount > 0
                    ? x - 26
                    : x - 18;
                  const posY = isCenter
                    ? y - 24
                    : isMultiPlanet
                    ? y - 22
                    : !hasOther
                    ? y - 18
                    : y - 18;

                  return (
                    <g transform={`translate(${posX}, ${posY})`}>
                      <polygon points="0,-6 6,0 0,6 -6,0" fill="#0284c7" stroke="#38bdf8" strokeWidth="1.2" />
                      <text x="0" y="2.5" textAnchor="middle" fill="#f0f9ff" fontSize="6.5" fontWeight="bold">
                        A
                      </text>
                    </g>
                  );
                })()}

                {/* Warp Portal Tile Icon on Candidate Explore Hex (e.g. Sector 281, 381, 382) */}
                {(pendingExplore.candidateTile.hasWarpPortal ||
                  pendingExplore.candidateTile.sectorNumber === 281 ||
                  pendingExplore.candidateTile.sectorNumber === 381 ||
                  pendingExplore.candidateTile.sectorNumber === 382) && (
                  <g
                    data-testid="candidate-explore-warp-portal"
                    transform={`translate(${
                      pendingExplore.candidateTile.ancientsCount > 0
                        ? x - 24
                        : pendingExplore.candidateTile.hasArtifact || pendingExplore.candidateTile.hasDiscovery
                        ? x - 24
                        : x
                    }, ${y - 12})`}
                    className="pointer-events-none"
                  >
                    <circle cx="0" cy="0" r="10" fill="#2e1065" stroke="#a855f7" strokeWidth="1.5" className="animate-pulse" />
                    <circle cx="0" cy="0" r="7" fill="#3b0764" stroke="#c084fc" strokeWidth="1" strokeDasharray="3 2" />
                    <circle cx="0" cy="0" r="4" fill="#0f172a" stroke="#e9d5ff" strokeWidth="0.8" />
                    <circle cx="0" cy="0" r="1.5" fill="#f3e8ff" />
                  </g>
                )}

                {/* Pulsar Tile Icon & Action Spaces on Candidate Explore Hex (e.g. Sector 393, 394) */}
                {(pendingExplore.candidateTile.isPulsar ||
                  pendingExplore.candidateTile.sectorNumber === 393 ||
                  pendingExplore.candidateTile.sectorNumber === 394) && (
                  <g
                    data-testid="candidate-explore-pulsar"
                    transform={`translate(${x}, ${y - 4})`}
                    className="pointer-events-none"
                  >
                    <circle cx="0" cy="0" r="10" fill="#0369a1" stroke="#38bdf8" strokeWidth="1.5" className="animate-pulse" />
                    <circle cx="0" cy="0" r="5" fill="#e0f2fe" />
                    <text x="0" y="2" textAnchor="middle" fill="#0369a1" fontSize="7" fontWeight="bold">P</text>

                    {[
                      { slot: 'move', label: 'MOV', cx: 0, cy: -24 },
                      { slot: 'build', label: 'BUI', cx: 22, cy: 12 },
                      { slot: 'upgrade', label: 'UPG', cx: -22, cy: 12 },
                    ].map((sp) => (
                      <g key={sp.slot} transform={`translate(${sp.cx}, ${sp.cy})`}>
                        <circle cx="0" cy="0" r="8" fill="#0f172a" stroke="#64748b" strokeWidth="1.2" />
                        <text
                          x="0"
                          y="2.5"
                          textAnchor="middle"
                          fill="#94a3b8"
                          fontSize="5.5"
                          fontWeight="bold"
                          fontFamily="monospace"
                        >
                          {sp.label}
                        </text>
                      </g>
                    ))}
                  </g>
                )}

                {/* Black Hole Tile Icon on Candidate Explore Hex (e.g. Sector 396, 399) */}
                {(pendingExplore.candidateTile.isBlackHole ||
                  pendingExplore.candidateTile.sectorNumber === 396 ||
                  pendingExplore.candidateTile.sectorNumber === 399) && (
                  <g
                    data-testid="candidate-explore-black-hole"
                    transform={`translate(${x}, ${y - 4})`}
                    className="pointer-events-none"
                  >
                    <circle cx="0" cy="0" r="18" fill="none" stroke="#6366f1" strokeWidth="1" strokeDasharray="4 3" className="animate-spin" />
                    <circle cx="0" cy="0" r="13" fill="#1e1b4b" stroke="#a5b4fc" strokeWidth="1.5" />
                    <circle cx="0" cy="0" r="7" fill="#020617" />
                    <text x="0" y="2.5" textAnchor="middle" fill="#c7d2fe" fontSize="7" fontWeight="900">BH</text>
                    <rect x="-30" y="16" width="60" height="11" rx="3" fill="rgba(15, 23, 42, 0.9)" stroke="#6366f1" strokeWidth="0.8" />
                    <text x="0" y="24" textAnchor="middle" fill="#c7d2fe" fontSize="6.5" fontWeight="bold">
                      {pendingExplore.candidateTile.sectorNumber === 396
                        ? l('Ring I Return', '第 I 环返航')
                        : l('Empty Zone Return', '空白星域返航')}
                    </text>
                  </g>
                )}

                {/* Habitable Planets */}
                <g transform={`translate(${x}, ${y + (pendingExplore.candidateTile.sectorNumber === 1 ? 10 : 6)})`}>
                  {pendingExplore.candidateTile.planets.map((planet, pIdx) => {
                    const { offsetX, offsetY } = getPlanetSlotOffset(pIdx, pendingExplore.candidateTile.planets.length);

                    const planetColor =
                      planet.resource === 'money'
                        ? '#facc15'
                        : planet.resource === 'science'
                        ? '#ec4899'
                        : planet.resource === 'material'
                        ? '#854d0e'
                        : '#94a3b8';

                    return (
                      <g key={planet.id || pIdx} transform={`translate(${offsetX}, ${offsetY})`}>
                        {planet.isAdvanced && (
                          <rect
                            x="-6.5"
                            y="-6.5"
                            width="13"
                            height="13"
                            rx="2"
                            fill="none"
                            stroke="#ffffff"
                            strokeWidth="4"
                          />
                        )}
                        <rect
                          x="-6.5"
                          y="-6.5"
                          width="13"
                          height="13"
                          rx="2"
                          fill="rgba(15, 23, 42, 0.95)"
                          stroke={planetColor}
                          strokeWidth="1.6"
                        />
                        <rect
                          x="-3"
                          y="-3"
                          width="6"
                          height="6"
                          rx="1.2"
                          fill={planetColor}
                        />
                        {planet.isAdvanced && (
                          <text
                            x="6"
                            y="-6"
                            fontSize="7"
                            fontWeight="black"
                            fill="#ffffff"
                            stroke="#0a0f1d"
                            strokeWidth="0.8"
                            paintOrder="stroke fill"
                            textAnchor="middle"
                            dominantBaseline="central"
                            className="pointer-events-none select-none font-bold"
                          >
                            ★
                          </text>
                        )}
                      </g>
                    );
                  })}
                </g>

                {/* Click to Rotate Map Handle */}
                <g transform={`translate(${x}, ${y + HEX_RADIUS - 16})`}>
                  <rect
                    x="-56"
                    y="-12"
                    width="112"
                    height="24"
                    rx="12"
                    fill="rgba(15, 23, 42, 0.92)"
                    stroke={isConnected ? '#38bdf8' : '#f43f5e'}
                    strokeWidth="1.2"
                  />
                  <text
                    x="0"
                    y="4"
                    textAnchor="middle"
                    fill="#38bdf8"
                    fontSize="9.5"
                    fontWeight="bold"
                  >
                    {l('↻ Click to Rotate', '↻ 点击旋转板块')}
                  </text>
                </g>
              </g>
            );
          })()}
        </g>
      </svg>
    </div>
  );
};
