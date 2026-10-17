/**
 * Data-driven seat layout helpers.
 *
 * A `BusLayout` template is stored as a list of rows, each row being a list of
 * cells. A cell is one of:
 *   { type: 'seat', label: '12A' }
 *   { type: 'aisle' }
 *   { type: 'gap' }
 *   { type: 'door' }
 *   { type: 'driver' }
 *
 * The frontend consumes the exact same shape (with a `status` added per seat),
 * so the backend is the single source of truth for geometry and numbering.
 * Nothing in the UI hard-codes seat counts or numbers.
 */

export type SeatCellType = 'seat' | 'aisle' | 'gap' | 'door' | 'driver';

export interface SeatCell {
  type: SeatCellType;
  /** Present only when `type === 'seat'`. Unique within the layout. */
  label?: string;
}

export interface SeatRow {
  y: number;
  cells: SeatCell[];
}

export interface SeatLayoutJSON {
  rows: SeatRow[];
}

const SEAT_LABEL_MAX = 6;

/** Normalizes a raw, untrusted layout payload into a validated layout. */
export interface LayoutValidationResult {
  ok: boolean;
  error?: string;
  layout?: SeatLayoutJSON;
  totalSeats: number;
  seatLabels: string[];
}

/**
 * Validates and normalizes arbitrary JSON into a `SeatLayoutJSON`. This runs on
 * every admin layout write and on template creation, so a malformed layout can
 * never reach the database and break every passenger's seat map.
 */
export function validateSeatLayout(raw: unknown): LayoutValidationResult {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as any).rows)) {
    return { ok: false, error: 'layout.rows must be an array', totalSeats: 0, seatLabels: [] };
  }

  const rows: SeatRow[] = [];
  const seen = new Set<string>();
  const seatLabels: string[] = [];

  for (let i = 0; i < (raw as any).rows.length; i++) {
    const rawRow = (raw as any).rows[i];
    if (!rawRow || typeof rawRow !== 'object' || !Array.isArray(rawRow.cells)) {
      return { ok: false, error: `layout.rows[${i}].cells must be an array`, totalSeats: 0, seatLabels: [] };
    }
    const y = Number.isFinite(Number(rawRow.y)) ? Number(rawRow.y) : i + 1;
    const cells: SeatCell[] = [];

    for (let c = 0; c < rawRow.cells.length; c++) {
      const rawCell = rawRow.cells[c];
      const type = rawCell?.type as SeatCellType;
      if (!['seat', 'aisle', 'gap', 'door', 'driver'].includes(type)) {
        return { ok: false, error: `layout.rows[${i}].cells[${c}] has unknown type`, totalSeats: 0, seatLabels: [] };
      }
      if (type === 'seat') {
        const label = String(rawCell.label ?? '').trim();
        if (!label || label.length > SEAT_LABEL_MAX) {
          return { ok: false, error: `Seat at row ${i + 1} is missing a valid label`, totalSeats: 0, seatLabels: [] };
        }
        if (seen.has(label)) {
          return { ok: false, error: `Duplicate seat label "${label}"`, totalSeats: 0, seatLabels: [] };
        }
        seen.add(label);
        seatLabels.push(label);
        cells.push({ type: 'seat', label });
      } else {
        cells.push({ type });
      }
    }

    rows.push({ y, cells });
  }

  if (seatLabels.length === 0) {
    return { ok: false, error: 'A layout must contain at least one seat', totalSeats: 0, seatLabels: [] };
  }

  return { ok: true, layout: { rows }, totalSeats: seatLabels.length, seatLabels };
}

export interface BuildLayoutOptions {
  /** Seats on the left of the aisle, per regular row (e.g. 2). */
  leftSeats: number;
  /** Seats on the right of the aisle, per regular row (e.g. 2). */
  rightSeats: number;
  /** Number of regular (aisle-split) rows. */
  rows: number;
  /** Optional back row rendered as a single contiguous row of N seats. */
  backRow?: number;
  /** Optional extra seat on the right of each row without repeating the aisle. */
  startNumber?: number;
  /** Optional label prefix applied to every seat (e.g. "A" -> "A1"). */
  labelPrefix?: string;
  /** Optional door-gap row inserted after this 1-based row number. */
  doorAfterRow?: number;
}

function label(prefix: string, n: number): string {
  return `${prefix}${n}`;
}

/**
 * Builds a canonical layout for the common configurations (2x2, 2x1, 3x2 and an
 * optional back row). Used by seeds and by admins creating a template from a
 * short form instead of hand-authoring JSON.
 */
export function buildSeatLayout(opts: BuildLayoutOptions): SeatLayoutJSON {
  const {
    leftSeats,
    rightSeats,
    rows,
    backRow = 0,
    startNumber = 1,
    labelPrefix = '',
    doorAfterRow = 0,
  } = opts;

  const seatRows: SeatRow[] = [];
  let n = startNumber;
  let y = 1;

  for (let r = 1; r <= rows; r++) {
    const cells: SeatCell[] = [];
    for (let l = 0; l < leftSeats; l++) cells.push({ type: 'seat', label: label(labelPrefix, n++) });
    cells.push({ type: 'aisle' });
    for (let ri = 0; ri < rightSeats; ri++) cells.push({ type: 'seat', label: label(labelPrefix, n++) });
    seatRows.push({ y: y++, cells });

    if (doorAfterRow && r === doorAfterRow) {
      // A full-width gap marks the entry step / door row so the aisle is
      // visually interrupted exactly where the layout says it is.
      seatRows.push({ y: y++, cells: [{ type: 'door' }, { type: 'gap' }, { type: 'gap' }, { type: 'gap' }] });
    }
  }

  if (backRow > 0) {
    const cells: SeatCell[] = [];
    for (let b = 0; b < backRow; b++) cells.push({ type: 'seat', label: label(labelPrefix, n++) });
    seatRows.push({ y: y++, cells });
  }

  return { rows: seatRows };
}

/** Flattens a layout to its ordered seat labels. */
export function seatLabelsOf(layout: SeatLayoutJSON): string[] {
  const labels: string[] = [];
  for (const row of layout.rows) {
    for (const cell of row.cells) {
      if (cell.type === 'seat' && cell.label) labels.push(cell.label);
    }
  }
  return labels;
}

/** A layout cell with a per-trip status attached — the shape the API returns. */
export type SeatStatus =
  | 'available'
  | 'booked_online'
  | 'booked_manual'
  | 'blocked'
  | 'held';

export interface SeatStatusCell extends SeatCell {
  status?: SeatStatus;
  /** True when the seat is held by the calling client's own checkout session. */
  heldByMe?: boolean;
  /** Admin view only: passenger / note metadata for an occupied seat. */
  passengerName?: string;
  passengerPhone?: string;
  note?: string;
  paymentMethod?: string;
}

export interface SeatStatusRow {
  y: number;
  cells: SeatStatusCell[];
}
