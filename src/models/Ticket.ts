import mongoose, { Schema, Document } from 'mongoose';

export interface ITicket extends Document {
  booking: mongoose.Types.ObjectId;
  imageUrl: string;
  watermarkUrl: string;
  qrCode: string;
  hash: string;
  viewCount: number;
  lastViewedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const ticketSchema = new Schema<ITicket>(
  {
    booking: { type: Schema.Types.ObjectId, ref: 'Booking', required: true, unique: true },
    imageUrl: { type: String, required: true },
    watermarkUrl: { type: String, required: true },
    qrCode: { type: String, required: true },
    hash: { type: String, required: true },
    viewCount: { type: Number, default: 0 },
    lastViewedAt: { type: Date },
  },
  { timestamps: true }
);

ticketSchema.index({ hash: 1 });

export default mongoose.model<ITicket>('Ticket', ticketSchema);
