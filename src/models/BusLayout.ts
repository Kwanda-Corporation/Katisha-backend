import mongoose, { Schema, Document } from 'mongoose';
import { SeatRow } from '../utils/seatLayout';

/**
 * A reusable bus layout template ("45-seater 2x2", "30-seater 2x1").
 *
 * Templates are owned by an agency, but an agency-less template (no `agency`)
 * is a global/system template that any agency may assign to a trip. The full
 * seat map is stored as JSON so it is data-driven end to end — the frontend
 * never invents seat numbers.
 */
export interface IBusLayout extends Document {
  name: string;
  agency?: mongoose.Types.ObjectId;
  description?: string;
  totalSeats: number;
  rows: SeatRow[];
  /** Optional saved form values so the admin editor can round-trip a template. */
  config?: {
    leftSeats: number;
    rightSeats: number;
    rowCount: number;
    backRow: number;
    labelPrefix?: string;
    doorAfterRow?: number;
  };
  isActive: boolean;
  isSystem: boolean;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const cellSchema = new Schema(
  {
    type: { type: String, enum: ['seat', 'aisle', 'gap', 'door', 'driver'], required: true },
    label: { type: String },
  },
  { _id: false },
);

const rowSchema = new Schema(
  {
    y: { type: Number, required: true },
    cells: { type: [cellSchema], required: true },
  },
  { _id: false },
);

const busLayoutSchema = new Schema<IBusLayout>(
  {
    name: { type: String, required: true, trim: true },
    agency: { type: Schema.Types.ObjectId, ref: 'Agency', index: true },
    description: { type: String, trim: true },
    totalSeats: { type: Number, required: true, min: 1 },
    rows: { type: [rowSchema], required: true },
    config: {
      leftSeats: { type: Number },
      rightSeats: { type: Number },
      rowCount: { type: Number },
      backRow: { type: Number },
      labelPrefix: { type: String },
      doorAfterRow: { type: Number },
    },
    isActive: { type: Boolean, default: true },
    isSystem: { type: Boolean, default: false },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

busLayoutSchema.index({ agency: 1, isActive: 1 });

export default mongoose.model<IBusLayout>('BusLayout', busLayoutSchema);
