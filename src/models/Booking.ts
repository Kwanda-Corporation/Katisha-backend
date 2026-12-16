import mongoose, { Schema, Document } from 'mongoose';

export interface IPassengerDetail {
  name: string;
  phone: string;
  idNumber?: string;
}

export interface IPricingBreakdown {
  ticketPrice: number;
  seats: number;
  totalTicketValue: number;
  perTicketFee: number;
  multiPassengerRate: number;
  bookingFee: number;
  depositCost: number;
  payoutCost: number;
  margin: number;
  customerTotal: number;
  transactionFee?: number;
  discount?: number;
  totalBeforeDiscount?: number;
}

export interface IBooking extends Document {
  user?: mongoose.Types.ObjectId;
  agency: mongoose.Types.ObjectId;
  route: mongoose.Types.ObjectId;
  journeyType: 'east_africa' | 'intercity';
  origin: string;
  pickupPoint?: string;
  destination: string;
  travelDate: Date;
  travelTime: string;
  seats: number;
  seatNumbers: string[];
  passengerDetails: IPassengerDetail[];
  totalAmount: number;
  systemFee: number;
  pricing?: IPricingBreakdown;
  agencyAmount: number;
  depositFee: number;
  payoutFee: number;
  netSystemFee: number;
  payoutAmount: number;
  payoutTo?: string;
  payoutStatus: 'pending' | 'pending_disbursement' | 'disbursed' | 'paid' | 'failed' | 'skipped';
  payoutBatchId?: string;
  disbursedAt?: Date;
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled' | 'issued';
  rejectionReason?: string;
  ticketImage?: string;
  ticketHash?: string;
  merchantReceiptImage?: string;
  /**
   * System-generated booking receipt. Always exists once a booking is paid, so
   * the passenger has proof even before an agent issues the physical ticket.
   */
  receiptImage?: string;
  /* ---- Agent handling / physical ticket proof ---- */
  /** True once an agent has acknowledged the booking (without issuing it yet). */
  agentSeen: boolean;
  agentSeenAt?: Date;
  agentSeenBy?: mongoose.Types.ObjectId;
  /** Set when the agent marked the physical ticket as ready. */
  readyAt?: Date;
  readyBy?: mongoose.Types.ObjectId;
  /** Photo of the physical ticket, uploaded by the agent as proof. */
  ticketProofImage?: string;
  ticketProofUploadedAt?: Date;
  ticketDownloaded: boolean;
  ticketDownloadCount: number;
  paymentStatus: 'pending' | 'processing' | 'paid' | 'failed' | 'refunded';
  /** When the payment was confirmed. Basis for the 24h agent reminders. */
  paidAt?: Date;
  /** Provider family (mom, airtel, mpesa, orange, …). */
  paymentMethod?: string;
  /** pawaPay provider code used for the deposit (e.g. MTN_MOMO_RWA). */
  paymentProvider?: string;
  /** ISO3 country the traveller paid from. */
  paymentCountry?: string;
  /** Currency charged to the traveller (RWF for Rwanda). */
  paymentCurrency?: string;
  /** Amount in `paymentCurrency` (RWF ledger stays in pricing.customerTotal). */
  paymentAmount?: number;
  /** RWF value of one unit of `paymentCurrency` at the time of payment. */
  fxRate?: number;
  paymentChannel?: 'momo_merchant' | 'pawapay_online' | 'cash_at_station';
  paymentFee?: number;
  paymentRef?: string;
  transactionRef?: string;
  referenceCode: string;
  confirmedBy?: mongoose.Types.ObjectId;
  confirmedAt?: Date;
  issuedBy?: mongoose.Types.ObjectId;
  issuedAt?: Date;
  rejectedBy?: mongoose.Types.ObjectId;
  rejectedAt?: Date;
  handledBy?: mongoose.Types.ObjectId;
  isGuest: boolean;
  guestEmail?: string;
  guestPhone?: string;
  guestName?: string;
  /** Traveller nationality (ISO 3166-1 alpha-2) captured before payment. */
  nationalityCode?: string;
  nationalityName?: string;
  /** Destination country derived from the route's country corridor. */
  destinationCountryCode?: string;
  destinationCountryName?: string;
  freeTicketUsed: boolean;
  isBulkBooking: boolean;
  purpose?: string;
  pickupDistrict?: string;
  pickupDescription?: string;
  contactPhone?: string;
  /* ---- Promoter attribution (frozen at booking time) ---- */
  promoter?: mongoose.Types.ObjectId;
  referral?: mongoose.Types.ObjectId;
  /** Referral code as submitted, kept even when the attribution was rejected. */
  referralCode?: string;
  createdAt: Date;
  updatedAt: Date;
}

const passengerDetailSchema = new Schema<IPassengerDetail>(
  {
    name: { type: String, required: true },
    phone: { type: String, required: true },
    idNumber: { type: String },
  },
  { _id: false }
);

const bookingSchema = new Schema<IBooking>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User' },
    agency: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
    route: { type: Schema.Types.ObjectId, ref: 'Route', required: true },
    journeyType: { type: String, enum: ['east_africa', 'intercity'], required: true },
    origin: { type: String, required: true },
    pickupPoint: { type: String },
    destination: { type: String, required: true },
    travelDate: { type: Date, required: true },
    travelTime: { type: String, required: true },
    seats: { type: Number, required: true, min: 1 },
    seatNumbers: [{ type: String }],
    passengerDetails: [passengerDetailSchema],
    totalAmount: { type: Number, required: true, min: 0 },
    systemFee: { type: Number, default: 0 },
    pricing: {
      ticketPrice: { type: Number, default: 0 },
      seats: { type: Number, default: 0 },
      totalTicketValue: { type: Number, default: 0 },
      perTicketFee: { type: Number, default: 0 },
      multiPassengerRate: { type: Number, default: 1 },
      bookingFee: { type: Number, default: 0 },
      depositCost: { type: Number, default: 0 },
      payoutCost: { type: Number, default: 0 },
      margin: { type: Number, default: 0 },
      customerTotal: { type: Number, default: 0 },
      transactionFee: { type: Number, default: 0 },
      discount: { type: Number, default: 0 },
      totalBeforeDiscount: { type: Number, default: 0 },
    },
    agencyAmount: { type: Number, default: 0 },
    depositFee: { type: Number, default: 0 },
    payoutFee: { type: Number, default: 0 },
    netSystemFee: { type: Number, default: 0 },
    payoutAmount: { type: Number, default: 0 },
    payoutTo: { type: String },
    payoutStatus: { type: String, enum: ['pending', 'pending_disbursement', 'disbursed', 'paid', 'failed', 'skipped'], default: 'pending' },
    payoutBatchId: { type: String },
    disbursedAt: { type: Date },
    status: { type: String, enum: ['pending', 'confirmed', 'rejected', 'cancelled', 'issued'], default: 'pending' },
    rejectionReason: { type: String },
    ticketImage: { type: String },
    ticketHash: { type: String },
    merchantReceiptImage: { type: String },
    receiptImage: { type: String },
    agentSeen: { type: Boolean, default: false },
    agentSeenAt: { type: Date },
    agentSeenBy: { type: Schema.Types.ObjectId, ref: 'User' },
    readyAt: { type: Date },
    readyBy: { type: Schema.Types.ObjectId, ref: 'User' },
    ticketProofImage: { type: String },
    ticketProofUploadedAt: { type: Date },
    ticketDownloaded: { type: Boolean, default: false },
    ticketDownloadCount: { type: Number, default: 0 },
    paymentStatus: { type: String, enum: ['pending', 'processing', 'paid', 'failed', 'refunded'], default: 'pending' },
    paidAt: { type: Date },
    paymentMethod: { type: String },
    paymentProvider: { type: String },
    paymentCountry: { type: String },
    paymentCurrency: { type: String },
    paymentAmount: { type: Number },
    fxRate: { type: Number },
    paymentChannel: { type: String, enum: ['momo_merchant', 'pawapay_online', 'cash_at_station'] },
    paymentFee: { type: Number, default: 0 },
    paymentRef: { type: String },
    transactionRef: { type: String },
    referenceCode: { type: String, required: true, unique: true },
    confirmedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    confirmedAt: { type: Date },
    issuedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    issuedAt: { type: Date },
    rejectedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    rejectedAt: { type: Date },
    handledBy: { type: Schema.Types.ObjectId, ref: 'User' },
    isGuest: { type: Boolean, default: false },
    guestEmail: { type: String },
    guestPhone: { type: String },
    guestName: { type: String },
    nationalityCode: { type: String, uppercase: true, trim: true },
    nationalityName: { type: String, trim: true },
    destinationCountryCode: { type: String, uppercase: true, trim: true },
    destinationCountryName: { type: String, trim: true },
    freeTicketUsed: { type: Boolean, default: false },
    isBulkBooking: { type: Boolean, default: false },
    purpose: { type: String },
    pickupDistrict: { type: String },
    pickupDescription: { type: String },
    contactPhone: { type: String },
    promoter: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    referral: { type: Schema.Types.ObjectId, ref: 'Referral' },
    referralCode: { type: String, trim: true, uppercase: true },
  },
  { timestamps: true }
);

bookingSchema.index({ user: 1 });
bookingSchema.index({ agency: 1, status: 1 });
// Agent feed: hide bookings already claimed by another agent.
bookingSchema.index({ agency: 1, agentSeen: 1, agentSeenBy: 1 });
bookingSchema.index({ paymentStatus: 1 });
bookingSchema.index({ payoutStatus: 1 });
bookingSchema.index({ createdAt: -1 });
bookingSchema.index({ travelDate: 1 });

export default mongoose.model<IBooking>('Booking', bookingSchema);
