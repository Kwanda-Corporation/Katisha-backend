import mongoose, { Schema, Document } from 'mongoose';

/**
 * Append-only audit trail for sensitive actions (promoter approval, payout
 * execution, commission reversal, admin role changes). Never updated after
 * insert — corrections are recorded as new rows.
 */
export interface IAuditLog extends Document {
  action: string;
  entityType?: string;
  entityId?: mongoose.Types.ObjectId;
  actor?: mongoose.Types.ObjectId;
  /** Human-readable subject, e.g. the promoter code rather than a raw id. */
  subject?: string;
  before?: Record<string, any>;
  after?: Record<string, any>;
  ip?: string;
  userAgent?: string;
  createdAt: Date;
  updatedAt: Date;
}

const auditLogSchema = new Schema<IAuditLog>(
  {
    action: { type: String, required: true, index: true },
    entityType: { type: String, index: true },
    entityId: { type: Schema.Types.ObjectId },
    actor: { type: Schema.Types.ObjectId, ref: 'User' },
    subject: { type: String },
    before: { type: Schema.Types.Mixed },
    after: { type: Schema.Types.Mixed },
    ip: { type: String },
    userAgent: { type: String },
  },
  { timestamps: true }
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ entityType: 1, entityId: 1 });

export default mongoose.model<IAuditLog>('AuditLog', auditLogSchema);
