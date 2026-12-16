import mongoose, { Schema, Document } from 'mongoose';
import type { NationalityGroup, VisaNeeded, YellowFever } from '../data/travelRequirements';

/**
 * Admin override for one cell of the travel-requirements matrix
 * (destination country × nationality group). Missing fields fall back to the
 * code-defined default rule, and deleting the row restores the default.
 */
export interface ITravelRequirement extends Document {
  destinationCode: string;
  group: NationalityGroup;
  passport?: string;
  visaNeeded?: VisaNeeded;
  howToGet?: string;
  amount?: string;
  feeUsd?: number | null;
  yellowFever?: YellowFever;
  officialUrl?: string;
  notes?: string;
  verify?: boolean;
  alsoCarry?: string[];
  updatedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const travelRequirementSchema = new Schema<ITravelRequirement>(
  {
    destinationCode: { type: String, required: true, uppercase: true, trim: true },
    group: { type: String, required: true, enum: ['R', 'EAC', 'SADC', 'AF', 'INT'] },
    passport: { type: String, trim: true },
    visaNeeded: { type: String, enum: ['No', 'Yes', 'Free'] },
    howToGet: { type: String, trim: true },
    amount: { type: String, trim: true },
    feeUsd: { type: Number, default: null },
    yellowFever: { type: String, enum: ['Required', 'Recommended'] },
    officialUrl: { type: String, trim: true },
    notes: { type: String, trim: true },
    verify: { type: Boolean },
    alsoCarry: [{ type: String, trim: true }],
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

travelRequirementSchema.index({ destinationCode: 1, group: 1 }, { unique: true });

export default mongoose.model<ITravelRequirement>('TravelRequirement', travelRequirementSchema);
