import mongoose, { Schema, Document } from 'mongoose';

export interface IRouteSchedule extends Document {
  agency: mongoose.Types.ObjectId;
  route: mongoose.Types.ObjectId;
  kind: 'weekly' | 'override';
  dayOfWeek?: number;
  travelDate?: Date;
  travelTime: string;
  action: 'add' | 'remove';
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const routeScheduleSchema = new Schema<IRouteSchedule>(
  {
    agency: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
    route: { type: Schema.Types.ObjectId, ref: 'Route', required: true },
    kind: { type: String, enum: ['weekly', 'override'], required: true },
    dayOfWeek: { type: Number, min: 0, max: 6 },
    travelDate: { type: Date },
    travelTime: { type: String, required: true },
    action: { type: String, enum: ['add', 'remove'], default: 'add' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

routeScheduleSchema.index({ route: 1, kind: 1 });
routeScheduleSchema.index({ agency: 1, route: 1, dayOfWeek: 1, travelTime: 1 }, {
  unique: true,
  partialFilterExpression: { kind: 'weekly' },
});
routeScheduleSchema.index({ agency: 1, route: 1, travelDate: 1, travelTime: 1 }, {
  unique: true,
  partialFilterExpression: { kind: 'override' },
});

export default mongoose.model<IRouteSchedule>('RouteSchedule', routeScheduleSchema);
