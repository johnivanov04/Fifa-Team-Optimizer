/**
 * Pitch coordinates for any formation, derived from slot positions and slot
 * IDs (pure; unit tested). x and y are percentages; y = 0 is the attacking end.
 */
export interface SlotLike {
  readonly id: string;
  readonly position: string;
}

export interface PitchPoint {
  readonly slotId: string;
  readonly x: number;
  readonly y: number;
}

const DEPTH: Readonly<Record<string, number>> = {
  GK: 88,
  CB: 71,
  LB: 68,
  RB: 68,
  LWB: 61,
  RWB: 61,
  CDM: 57,
  CM: 47,
  LM: 45,
  RM: 45,
  CAM: 35,
  LW: 22,
  RW: 22,
  CF: 21,
  ST: 13,
};

/** 0 = far left … 4 = far right. */
function lateral(slot: SlotLike): number {
  const p = slot.position;
  if (p === "LB" || p === "LWB" || p === "LM" || p === "LW") return 0;
  if (p === "RB" || p === "RWB" || p === "RM" || p === "RW") return 4;
  if (slot.id.startsWith("L")) return 1;
  if (slot.id.startsWith("R")) return 3;
  return 2;
}

export function pitchLayout(slots: readonly SlotLike[]): PitchPoint[] {
  const rows = new Map<number, SlotLike[]>();
  for (const s of slots) {
    const y = DEPTH[s.position] ?? 50;
    const row = rows.get(y) ?? [];
    row.push(s);
    rows.set(y, row);
  }
  const points = new Map<string, PitchPoint>();
  for (const [y, row] of rows) {
    const sorted = [...row].sort((a, b) => lateral(a) - lateral(b) || a.id.localeCompare(b.id));
    const n = sorted.length;
    const spacing = n <= 1 ? 0 : Math.min(26, 76 / (n - 1));
    sorted.forEach((s, i) => {
      const lat = lateral(s);
      // Full-backs and wide players hug the touchline even in short rows.
      let x = 50 + (i - (n - 1) / 2) * spacing;
      if (lat === 0 && n <= 2) x = Math.min(x, 14);
      if (lat === 4 && n <= 2) x = Math.max(x, 86);
      points.set(s.id, { slotId: s.id, x: Math.round(x * 10) / 10, y });
    });
  }
  return slots.map((s) => points.get(s.id) ?? { slotId: s.id, x: 50, y: 50 });
}
