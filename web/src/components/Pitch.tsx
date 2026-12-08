/**
 * Pitch visualization for an XI (solver or edited).
 */
import { pitchLayout } from "../lib/pitch.js";
import type { ClubCardDto, DisplayLineupDto } from "../types.js";
import { PitchCard } from "./PlayerCard.js";

export function Pitch({
  lineup,
  cards,
  onOpen,
  label,
  lockedSlots = new Set<string>(),
  selectedSlot = null,
  highlight = new Set<number>(),
  interactive = false,
  compact = false,
}: {
  lineup: DisplayLineupDto;
  cards: Readonly<Record<string, ClubCardDto>>;
  onOpen: (slotId: string) => void;
  label: string;
  lockedSlots?: ReadonlySet<string>;
  selectedSlot?: string | null;
  /** Item IDs to mark as changed (comparisons). */
  highlight?: ReadonlySet<number>;
  interactive?: boolean;
  compact?: boolean;
}) {
  const points = pitchLayout(lineup.slots.map((s) => ({ id: s.slotId, position: s.position })));
  const at = new Map(points.map((p) => [p.slotId, p]));
  return (
    <div className={compact ? "pitch pitch-compact" : "pitch"} role="group" aria-label={label}>
      <svg
        className="pitch-lines"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <rect x="2" y="2" width="96" height="96" />
        <line x1="2" y1="50" x2="98" y2="50" />
        <ellipse cx="50" cy="50" rx="11" ry="8.5" />
        <rect x="24" y="2" width="52" height="14" />
        <rect x="37" y="2" width="26" height="5" />
        <rect x="24" y="84" width="52" height="14" />
        <rect x="37" y="93" width="26" height="5" />
      </svg>
      {lineup.slots.map((slot) => {
        const p = at.get(slot.slotId);
        return (
          <div
            key={slot.slotId}
            className="pitch-slot"
            style={{ left: `${String(p?.x ?? 50)}%`, top: `${String(p?.y ?? 50)}%` }}
          >
            <PitchCard
              slot={slot}
              card={cards[String(slot.itemId)]}
              locked={lockedSlots.has(slot.slotId)}
              selected={selectedSlot === slot.slotId}
              highlight={highlight.has(slot.itemId)}
              interactive={interactive}
              onOpen={() => {
                onOpen(slot.slotId);
              }}
            />
          </div>
        );
      })}
    </div>
  );
}
