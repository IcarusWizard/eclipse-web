import React from 'react';
import { ShipPart } from '../../engine/types/blueprints';
import { ShipType } from '../../engine/types/galaxy';
import {
  getMegaWarModularGroupInfo,
  MEGA_WAR_EXTERNAL_GROUPS,
  MegaWarModularGroupId,
} from '../../engine/rules/shipValidation';
import {
  ShipPartSlotGraphic,
  LightningPip,
  ComputerGraphic,
  ShieldGraphic,
  HullGraphic,
  DriveGraphic,
  InitiativeBadge,
  getPartTooltip,
} from '../common/PhysicalTileIconography';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';

export interface SlotCoordinate {
  col: number;
  row: number;
  offsetY: number; // percentage of cubeSize (e.g. 70 = 0.70 * cubeSize)
}

export interface ShipLayoutDef {
  cubes: SlotCoordinate[];
  gridCols: number;
  gridRows: number;
  extraCube: SlotCoordinate;
  externalCube?: SlotCoordinate;
}

export const SHIP_LAYOUTS_STANDARD: Record<string, ShipLayoutDef> = {
  interceptor: {
    cubes: [
      { col: 1, row: 0, offsetY: 0 },   // Slot 0: Nose Cannon
      { col: 0, row: 0, offsetY: 70 },  // Slot 1: Left Wing
      { col: 2, row: 0, offsetY: 70 },  // Slot 2: Right Wing
      { col: 1, row: 1, offsetY: 0 },   // Slot 3: Rear Engine
    ],
    gridCols: 3,
    gridRows: 2,
    extraCube: { col: 3, row: 0, offsetY: 35 },
  },
  cruiser: {
    cubes: [
      { col: 1, row: 0, offsetY: 0 },   // Slot 0: Nose
      { col: 0, row: 0, offsetY: 30 },  // Slot 1: Top-Left Wing
      { col: 2, row: 0, offsetY: 30 },  // Slot 2: Top-Right Wing
      { col: 1, row: 1, offsetY: 0 },   // Slot 3: Center Core / Engine
      { col: 0, row: 1, offsetY: 30 },  // Slot 4: Bottom-Left Wing
      { col: 2, row: 1, offsetY: 30 },  // Slot 5: Bottom-Right Wing
    ],
    gridCols: 3,
    gridRows: 2,
    extraCube: { col: 3, row: 0, offsetY: 30 },
  },
  dreadnought: {
    cubes: [
      { col: 1, row: 0, offsetY: 0 },   // Slot 0: Front Inner Left
      { col: 2, row: 0, offsetY: 0 },   // Slot 1: Front Inner Right
      { col: 0, row: 0, offsetY: 30 },  // Slot 2: Front Outer Left
      { col: 3, row: 0, offsetY: 30 },  // Slot 3: Front Outer Right
      { col: 1, row: 1, offsetY: 0 },   // Slot 4: Rear Inner Left
      { col: 2, row: 1, offsetY: 0 },   // Slot 5: Rear Inner Right
      { col: 0, row: 1, offsetY: 30 },  // Slot 6: Rear Outer Left
      { col: 3, row: 1, offsetY: 30 },  // Slot 7: Rear Outer Right
    ],
    gridCols: 4,
    gridRows: 2,
    extraCube: { col: 4, row: 0, offsetY: 30 },
  },
  starbase: {
    cubes: [
      { col: 0, row: 0, offsetY: 0 },   // Slot 0: Top-Left
      { col: 2, row: 0, offsetY: 0 },   // Slot 1: Top-Right
      { col: 1, row: 0, offsetY: 50 },  // Slot 2: Center
      { col: 0, row: 1, offsetY: 0 },   // Slot 3: Bottom-Left
      { col: 2, row: 1, offsetY: 0 },   // Slot 4: Bottom-Right
    ],
    gridCols: 3,
    gridRows: 2,
    extraCube: { col: 3, row: 0, offsetY: 50 },
  },
  orbital: {
    cubes: [
      { col: 0, row: 1, offsetY: 0 },
      { col: 1, row: 0, offsetY: 50 },
      { col: 2, row: 0, offsetY: 0 },
    ],
    gridCols: 3,
    gridRows: 2,
    extraCube: { col: 3, row: 0, offsetY: 25 },
  },
};

/** 5-slot H-shape layout used solely by Children of Light's converted Ancient (Holy Ones) blueprint board. */
export const ANCIENT_PLAYER_BLUEPRINT_LAYOUT: ShipLayoutDef = {
  cubes: [
    { col: 0, row: 0, offsetY: 0 },   // Slot 0: Top-Left
    { col: 2, row: 0, offsetY: 0 },   // Slot 1: Top-Right
    { col: 1, row: 0, offsetY: 50 },  // Slot 2: Center
    { col: 0, row: 1, offsetY: 0 },   // Slot 3: Bottom-Left
    { col: 2, row: 1, offsetY: 0 },   // Slot 4: Bottom-Right
  ],
  gridCols: 3,
  gridRows: 2,
  extraCube: { col: 3, row: 0, offsetY: 50 },
};

export const SHIP_LAYOUTS_PLANTA: Record<string, ShipLayoutDef> = {
  interceptor: {
    cubes: [
      { col: 1, row: 0, offsetY: 0 },
      { col: 0, row: 0, offsetY: 70 },
      { col: 2, row: 0, offsetY: 70 },
    ],
    gridCols: 3,
    gridRows: 2,
    extraCube: { col: 1, row: 1, offsetY: 0 }, // Sits where engine was, forming a complete diamond
    externalCube: { col: 3, row: 0, offsetY: 70 }, // Positioned directly right to the initial empty slot (col 2, row 0)
  },
  cruiser: {
    cubes: [
      { col: 1, row: 0, offsetY: 0 },
      { col: 0, row: 0, offsetY: 30 },
      { col: 2, row: 0, offsetY: 30 },
      { col: 1, row: 1, offsetY: 0 },
      { col: 2, row: 1, offsetY: 30 },
    ],
    gridCols: 3,
    gridRows: 2,
    extraCube: { col: 3, row: 0, offsetY: 30 },
  },
  dreadnought: {
    cubes: [
      { col: 1, row: 0, offsetY: 0 },
      { col: 2, row: 0, offsetY: 0 },
      { col: 0, row: 0, offsetY: 30 },
      { col: 3, row: 0, offsetY: 30 },
      { col: 1, row: 1, offsetY: 0 },
      { col: 2, row: 1, offsetY: 0 },
      { col: 3, row: 1, offsetY: 30 },
    ],
    gridCols: 4,
    gridRows: 2,
    extraCube: { col: 4, row: 0, offsetY: 30 },
  },
  starbase: {
    cubes: [
      { col: 0, row: 0, offsetY: 0 },
      { col: 2, row: 0, offsetY: 0 },
      { col: 1, row: 0, offsetY: 50 },
      { col: 2, row: 1, offsetY: 0 },
    ],
    gridCols: 3,
    gridRows: 2,
    extraCube: { col: 3, row: 0, offsetY: 50 },
  },
  orbital: {
    cubes: [
      { col: 0, row: 1, offsetY: 0 },
      { col: 1, row: 0, offsetY: 50 },
      { col: 2, row: 0, offsetY: 0 },
    ],
    gridCols: 3,
    gridRows: 2,
  extraCube: { col: 3, row: 0, offsetY: 25 },
  },
};

export const SHIP_LAYOUTS_HERALDS: Record<string, ShipLayoutDef> = {
  ...SHIP_LAYOUTS_STANDARD,
  interceptor: {
    cubes: [
      { col: 1, row: 0, offsetY: 0 },   // Slot 0: Top-Center
      { col: 0, row: 0, offsetY: 50 },  // Slot 1: Left Wing
      { col: 2, row: 0, offsetY: 0 },   // Slot 2: Top-Right
      { col: 1, row: 1, offsetY: 0 },   // Slot 3: Bottom-Center
      { col: 2, row: 1, offsetY: 0 },   // Slot 4: Bottom-Right (extra Heralds slot)
    ],
    gridCols: 3,
    gridRows: 2,
    extraCube: { col: 3, row: 0, offsetY: 35 },
  },
};

export const getChassisName = (
  shipType: string,
  factionId?: string
): string => {
  if (shipType === 'starbase') {
    if (factionId === 'planta') return 'Planta Defense Core';
    if (factionId === 'kurita_prefecture') return 'Kurita Fortress Core';
    return 'Starbase Power Core';
  }
  if (shipType === 'orbital') {
    return 'Exiles Orbital Chassis';
  }
  if (shipType === 'ancient') {
    return 'Holy Ones Ancient Core';
  }
  if (factionId === 'orion_hegemony') {
    return 'Orion Martial Reactor';
  }
  if (factionId === 'planta') {
    return 'Planta Bio-Computer';
  }
  if (factionId === 'eridani_empire') {
    return 'Eridani Dynastic Power';
  }
  if (factionId === 'rho_indi_syndicate') {
    return 'Gauss Shield System';
  }
  if (factionId === 'kurita_prefecture') {
    return 'Kurita Elite Warriors';
  }
  return 'Integrated Chassis System';
};

export const getChassisTooltip = (
  shipType: string,
  factionId?: string,
  power?: number,
  comp?: number,
  shield?: number,
  hull?: number,
  driveSpeed?: number
): string => {
  const name = getChassisName(shipType, factionId);
  const parts: string[] = [name, '(Fixed Innate Chassis Component - Cannot be replaced)'];
  if (power && power > 0) parts.push(`⚡ Power Produced: +${power}`);
  if (comp && comp > 0) parts.push(`🎯 Computer: +${comp} COMP`);
  if (shield && shield > 0) parts.push(`🛡️ Shield: -${shield} Shield`);
  if (hull && hull > 0) parts.push(`❤️ Hull: +${hull} HP`);
  if (driveSpeed && driveSpeed > 0) parts.push(`⬡ Move Speed: ${driveSpeed} Hex`);
  return parts.join('\n');
};

export function getPartSlotCategoryClasses(part: ShipPart | null): string {
  if (!part) return 'bg-slate-900/30 border-dashed border-slate-700/60';
  if (part.id === 'shift_port') return 'bg-rose-950/65 border-2 border-rose-500/90 shadow-md ring-1 ring-rose-500/35';
  const isAncient = part.id?.startsWith('ancient_') || (part as any)?.isAncient;
  if (isAncient) return 'bg-amber-950/40 border-amber-500/80 shadow ring-1 ring-amber-500/30';
  if (part.category === 'reactor') return 'bg-amber-950/30 border-amber-600/70';
  if (part.category === 'drive') return 'bg-cyan-950/30 border-cyan-600/70';
  if (part.category === 'hull') return 'bg-rose-950/30 border-rose-600/70';
  if (part.category === 'computer') return 'bg-indigo-950/30 border-indigo-600/70';
  if (part.category === 'shield') return 'bg-teal-950/30 border-teal-600/70';
  return 'bg-yellow-950/30 border-yellow-600/70';
}

export interface ShipBlueprintSlotsLayoutProps {
  shipType: ShipType;
  factionId?: string;
  slots: (ShipPart | null)[];
  maxSlots?: number;
  preprintedPower?: number;
  preprintedComputer?: number;
  preprintedShield?: number;
  preprintedHull?: number;
  preprintedDriveSpeed?: number;
  baseInitiative?: number;
  externalParts?: ShipPart[];
  externalModularGroup?: MegaWarModularGroupId | null;
  // Interactive options
  interactive?: boolean;
  selectedSlotIndex?: number | null;
  onSelectSlot?: (index: number) => void;
  modifiedSlotIndices?: number[];
  removableSlotIndices?: number[];
  onRevertSlot?: (index: number) => void;
  onClearSlot?: (index: number) => void;
  onClearExternalPart?: (extIndex: number) => void;
  canModify?: boolean;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export const ShipBlueprintSlotsLayout: React.FC<ShipBlueprintSlotsLayoutProps> = ({
  shipType,
  factionId,
  slots,
  maxSlots,
  preprintedPower,
  preprintedComputer,
  preprintedShield,
  preprintedHull,
  preprintedDriveSpeed,
  baseInitiative,
  externalParts = [],
  externalModularGroup = null,
  interactive = false,
  selectedSlotIndex = null,
  onSelectSlot,
  modifiedSlotIndices = [],
  removableSlotIndices,
  onRevertSlot,
  onClearSlot,
  onClearExternalPart,
  canModify = true,
  size = 'md',
  className = '',
}) => {
  const isPlanta = factionId === 'planta';
  const isHeralds = factionId === 'heralds_of_ragnarok';
  const layoutDict = isPlanta
    ? SHIP_LAYOUTS_PLANTA
    : isHeralds
    ? SHIP_LAYOUTS_HERALDS
    : SHIP_LAYOUTS_STANDARD;
  const layout =
    shipType === 'ancient'
      ? ANCIENT_PLAYER_BLUEPRINT_LAYOUT
      : layoutDict[shipType] || SHIP_LAYOUTS_STANDARD.interceptor!;

  // Sizing configuration
  const cubeSize = size === 'sm' ? 48 : size === 'lg' ? 72 : 60;
  const gap = size === 'sm' ? 3 : size === 'lg' ? 6 : 4;

  const totalSlotsCount = maxSlots ?? layout.cubes.length;
  const hasPreprinted = Boolean(
    (preprintedPower && preprintedPower > 0) ||
      (preprintedComputer && preprintedComputer > 0) ||
      (preprintedShield && preprintedShield > 0) ||
      (preprintedHull && preprintedHull > 0) ||
      (preprintedDriveSpeed && preprintedDriveSpeed > 0)
  );

  // Compute bounding box
  const allCoordinates: SlotCoordinate[] = [];
  for (let i = 0; i < totalSlotsCount; i++) {
    const c = layout.cubes[i] || { col: i, row: 0, offsetY: 0 };
    allCoordinates.push(c);
  }

  if (hasPreprinted) {
    allCoordinates.push(layout.extraCube);
  }

  externalParts.forEach((_, extIdx) => {
    if (layout.externalCube) {
      allCoordinates.push({
        col: layout.externalCube.col + extIdx,
        row: layout.externalCube.row,
        offsetY: layout.externalCube.offsetY,
      });
    } else {
      const extraOffset = hasPreprinted ? extIdx + 1 : extIdx;
      allCoordinates.push({
        col: layout.extraCube.col,
        row: layout.extraCube.row + extraOffset,
        offsetY: layout.extraCube.offsetY,
      });
    }
  });

  // Off-board Initiative symbol (only shown when non-zero) attached cleanly to the top-left
  // of the top-most box in the leftmost column (left priority: flush to its left, single badge layer).
  const initBadgeSize: 'sm' | 'md' = size === 'lg' ? 'md' : 'sm';
  const hasBaseInit = baseInitiative !== undefined && baseInitiative !== 0;
  const initBadgeW = size === 'lg' ? 22 : 16;
  let anchorY = 0;
  if (hasBaseInit && totalSlotsCount > 0) {
    let minCol = Infinity;
    for (let i = 0; i < totalSlotsCount; i++) {
      const c = layout.cubes[i] || { col: i, row: 0, offsetY: 0 };
      if (c.col < minCol) minCol = c.col;
    }
    let bestY = Infinity;
    for (let i = 0; i < totalSlotsCount; i++) {
      const c = layout.cubes[i] || { col: i, row: 0, offsetY: 0 };
      if (c.col === minCol) {
        const cy = c.row * (cubeSize + gap) + (c.offsetY / 100) * cubeSize;
        if (cy < bestY) bestY = cy;
      }
    }
    anchorY = Number.isFinite(bestY) ? bestY : 0;
  }
  const gridOffsetX = hasBaseInit ? initBadgeW + gap : 0;

  let maxX = 0;
  let maxY = 0;
  for (const c of allCoordinates) {
    const x = gridOffsetX + c.col * (cubeSize + gap) + cubeSize;
    const y = c.row * (cubeSize + gap) + (c.offsetY / 100) * cubeSize + cubeSize;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  const chassisName = getChassisName(shipType, factionId);
  const chassisTooltip = getChassisTooltip(
    shipType,
    factionId,
    preprintedPower,
    preprintedComputer,
    preprintedShield,
    preprintedHull,
    preprintedDriveSpeed
  );

  return (
    <div
      className={`relative select-none ${className}`}
      style={{ width: maxX, height: maxY }}
    >
      {/* 0. Off-board Chassis Initiative Symbol attached to top-left of top-most leftmost box */}
      {hasBaseInit && (
        <div
          className="absolute flex justify-end select-none"
          style={{ left: 0, top: anchorY, width: initBadgeW }}
        >
          <InitiativeBadge
            init={baseInitiative}
            size={initBadgeSize}
            maxChevrons={6}
            testId="blueprint-init-bonus"
          />
        </div>
      )}

      {/* 1. Main Customizable Blueprint Slots */}
      {Array.from({ length: totalSlotsCount }).map((_, idx) => {
        const part = slots[idx] || null;
        const isShiftLocked = part?.id === 'shift_port';
        const coord = layout.cubes[idx] || { col: idx, row: 0, offsetY: 0 };
        const left = gridOffsetX + coord.col * (cubeSize + gap);
        const top = coord.row * (cubeSize + gap) + (coord.offsetY / 100) * cubeSize;

        const isSelected = selectedSlotIndex === idx;
        const isModified = modifiedSlotIndices.includes(idx);
        const baseCategoryBg = getPartSlotCategoryClasses(part);
        const modularInfo = factionId === 'mega_war_inc' ? getMegaWarModularGroupInfo(shipType, idx) : null;

        const stateClasses = isShiftLocked
          ? baseCategoryBg
          : isSelected
          ? 'border-2 border-cyan-400 bg-cyan-950/50 shadow-lg shadow-cyan-950 ring-2 ring-cyan-400/60'
          : isModified
          ? 'border-2 border-indigo-500 bg-indigo-950/40 shadow ring-1 ring-indigo-500/40'
          : modularInfo
          ? `${part ? 'bg-slate-900/60' : 'bg-slate-900/35'} ${modularInfo.slotAccentClass}`
          : `border ${baseCategoryBg}`;

        const cursorClasses = interactive && canModify && !isShiftLocked ? 'cursor-pointer hover:border-slate-400' : '';
        const modularTooltipSuffix = modularInfo
          ? `\n[${modularInfo.code} Modular • Shared: ${modularInfo.shortLabel}${modularInfo.allowsDrives ? '' : ' • No Drives'}]`
          : '';

        return (
          <div
            key={`slot_${shipType}_${idx}`}
            onClick={() => {
              if (interactive && !isShiftLocked && onSelectSlot) {
                onSelectSlot(idx);
              }
            }}
            title={
              (part
                ? `${part.name}${part.computerBonus > 0 ? ` (+${part.computerBonus} COMP)` : ''}\n${getPartTooltip(part)}`
                : 'Empty Component Slot') + modularTooltipSuffix
            }
            className={`absolute rounded-lg flex flex-col items-center justify-center transition-all overflow-hidden aspect-square ${stateClasses} ${cursorClasses}`}
            style={{
              left,
              top,
              width: cubeSize,
              height: cubeSize,
            }}
          >
            {part ? (
              <div className="w-full h-full relative">
                {/* Top-Left: Initiative Badge for ship parts granting Initiative (Symmetrical to Trash Bin on Top-Right) */}
                {part.initiativeBonus !== 0 && (
                  <div className="absolute top-0.5 left-0.5 flex items-center z-20 select-none pointer-events-none">
                    <InitiativeBadge init={part.initiativeBonus} size={initBadgeSize} />
                  </div>
                )}

                <ShipPartSlotGraphic part={part} size={size === 'lg' ? 'md' : size} showInitiative={false} />

                {/* Interactive Controls in Editor (Top-Right: Revert & Trash Bin, hidden for fixed Shift Port) */}
                {interactive && !isShiftLocked && (
                  <div className="absolute top-0.5 right-0.5 flex items-center gap-0.5 z-20">
                    {isModified && onRevertSlot && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRevertSlot(idx);
                        }}
                        className="text-cyan-400 hover:text-cyan-200 p-0.5 bg-slate-950/80 rounded-full"
                        title="Revert to original component"
                      >
                        <RotateCcw className="w-2.5 h-2.5" />
                      </button>
                    )}
                    {onClearSlot && (removableSlotIndices === undefined || removableSlotIndices.includes(idx)) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onClearSlot(idx);
                        }}
                        className="text-slate-400 hover:text-rose-400 p-0.5 bg-slate-950/80 rounded-full cursor-pointer"
                        title="Remove part"
                      >
                        <Trash2 className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-center text-slate-600">
                <Plus className="w-4 h-4 opacity-40" />
              </div>
            )}

            {/* Mega War Inc. Color-Coded Module Sharing Tag (Bottom-Left) */}
            {modularInfo && (
              <div
                className={`absolute bottom-0.5 left-0.5 px-1 py-0.2 rounded border text-[7px] font-mono font-black leading-none z-20 pointer-events-none ${modularInfo.badgeClass}`}
              >
                {modularInfo.code}
              </div>
            )}
          </div>
        );
      })}

      {/* 2. Additional Preprinted / Innate Chassis Component Square (e.g. Orion, Starbase, Planta) */}
      {hasPreprinted && (() => {
        const coord = layout.extraCube;
        const left = gridOffsetX + coord.col * (cubeSize + gap);
        const top = coord.row * (cubeSize + gap) + (coord.offsetY / 100) * cubeSize;

        return (
          <div
            key={`preprinted_${shipType}`}
            data-testid="fixed-chassis-box"
            title={chassisTooltip}
            className="absolute rounded-lg border-2 border-slate-500/75 bg-slate-900/80 text-slate-200 ring-1 ring-slate-400/25 shadow-md select-none flex flex-col items-center justify-center overflow-hidden aspect-square"
            style={{
              left,
              top,
              width: cubeSize,
              height: cubeSize,
              backgroundImage:
                'repeating-linear-gradient(-45deg, rgba(148, 163, 184, 0.16) 0px, rgba(148, 163, 184, 0.16) 4px, transparent 4px, transparent 9px)',
            }}
          >
            {/* Innate Power / Computer / Shield / Hull / Drive Display */}
            <div className="flex flex-col items-center justify-center relative z-10">
              {preprintedPower && preprintedPower > 0 && (
                <div className="flex items-center gap-0.5">
                  <span className="font-display font-black text-amber-300 text-xs sm:text-sm leading-none drop-shadow">
                    +{preprintedPower}
                  </span>
                  <LightningPip size={size === 'sm' ? 10 : 12} color="#fbbf24" />
                </div>
              )}
              {preprintedComputer && preprintedComputer > 0 && (
                <div className="mt-0.5">
                  <ComputerGraphic computerBonus={preprintedComputer} size="sm" />
                </div>
              )}
              {preprintedShield && preprintedShield > 0 && (
                <div className="mt-0.5">
                  <ShieldGraphic shieldBonus={preprintedShield} size="sm" />
                </div>
              )}
              {preprintedHull && preprintedHull > 0 && (
                <div className="mt-0.5">
                  <HullGraphic hullBonus={preprintedHull} size="sm" />
                </div>
              )}
              {preprintedDriveSpeed && preprintedDriveSpeed > 0 && (
                <div className="mt-0.5">
                  <DriveGraphic speed={preprintedDriveSpeed} size="sm" />
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* 3. External Module Slots (e.g. Muon Source, Ancient Parts attached) */}
      {externalParts.map((extPart, extIdx) => {
        const coord = layout.externalCube
          ? {
              col: layout.externalCube.col + extIdx,
              row: layout.externalCube.row,
              offsetY: layout.externalCube.offsetY,
            }
          : {
              col: layout.extraCube.col,
              row: layout.extraCube.row + (hasPreprinted ? extIdx + 1 : extIdx),
              offsetY: layout.extraCube.offsetY,
            };
        const left = gridOffsetX + coord.col * (cubeSize + gap);
        const top =
          coord.row * (cubeSize + gap) +
          (coord.offsetY / 100) * cubeSize;
        const modExtMeta =
          factionId === 'mega_war_inc' && externalModularGroup
            ? MEGA_WAR_EXTERNAL_GROUPS.find((g) => g.id === externalModularGroup) || null
            : null;
        const extCardStyle = modExtMeta
          ? modExtMeta.extCardClass
          : 'border-2 border-amber-500/80 bg-amber-950/40 text-amber-200 ring-1 ring-amber-500/30';

        return (
          <div
            key={`external_${shipType}_${extIdx}`}
            title={`External Module: ${extPart.name}${
              modExtMeta ? ` (${modExtMeta.colorName}: Shared across ${modExtMeta.shortLabel})` : ''
            }\n${getPartTooltip(extPart)}`}
            className={`absolute rounded-lg ${extCardStyle} shadow-md select-none flex flex-col items-center justify-center overflow-hidden aspect-square`}
            style={{
              left,
              top,
              width: cubeSize,
              height: cubeSize,
            }}
          >
            <div className="w-full h-full relative flex flex-col items-center justify-center">
              {/* Top-Left: Initiative Badge for external parts if granting Initiative */}
              {extPart.initiativeBonus !== 0 && (
                <div className="absolute top-0.5 left-0.5 flex items-center z-20 select-none pointer-events-none">
                  <InitiativeBadge init={extPart.initiativeBonus} size={initBadgeSize} />
                </div>
              )}

              <ShipPartSlotGraphic part={extPart} size={size === 'sm' ? 'sm' : 'md'} showInitiative={false} />

              <div className="absolute top-0.5 right-0.5 flex items-center gap-0.5 text-amber-400 bg-slate-950/80 px-1 py-0.2 rounded-full border border-amber-500/50 z-20">
                <span className="text-[6.5px] font-mono font-bold leading-none uppercase">EXT</span>
              </div>
              {modExtMeta && (
                <div
                  className={`absolute bottom-0.5 left-0.5 px-1 py-0.2 rounded border text-[6.5px] font-mono font-black leading-none z-20 pointer-events-none ${modExtMeta.badgeClass}`}
                >
                  {modExtMeta.colorName.toUpperCase()}
                </div>
              )}

              {/* Bottom-Right: Interactive Trash button to detach external module */}
              {interactive && canModify && onClearExternalPart && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onClearExternalPart(extIdx);
                  }}
                  className="absolute bottom-0.5 right-0.5 z-20 p-0.5 rounded bg-rose-950/90 hover:bg-rose-900 border border-rose-600/80 text-rose-300 hover:text-white transition cursor-pointer"
                  title={`Detach ${extPart.name}`}
                >
                  <Trash2 className={size === 'lg' ? 'w-3.5 h-3.5' : 'w-2.5 h-2.5'} />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
