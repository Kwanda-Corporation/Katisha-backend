import mongoose, { Schema, Document } from 'mongoose';

/** Languages an announcement must be written in. Matches the website locales. */
export const ANNOUNCEMENT_LANGUAGES = ['en', 'kin', 'sw', 'fr'] as const;
export type AnnouncementLanguage = (typeof ANNOUNCEMENT_LANGUAGES)[number];
export type LocalizedText = Record<AnnouncementLanguage, string>;

export interface IAnnouncement extends Document {
  /** English copy. Kept in sync with `titles.en` for legacy consumers. */
  title: string;
  /** English copy. Kept in sync with `messages.en` for legacy consumers. */
  message: string;
  titles: LocalizedText;
  messages: LocalizedText;
  active: boolean;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const localizedTextSchema = new Schema<LocalizedText>(
  {
    en: { type: String, trim: true },
    kin: { type: String, trim: true },
    sw: { type: String, trim: true },
    fr: { type: String, trim: true },
  },
  { _id: false }
);

const announcementSchema = new Schema<IAnnouncement>(
  {
    title: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
    titles: { type: localizedTextSchema, required: true },
    messages: { type: localizedTextSchema, required: true },
    active: { type: Boolean, default: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

announcementSchema.index({ active: 1, createdAt: -1 });

/** Reads an unknown payload into a full localized text object, or null when any of the 4 languages is missing/empty. */
export function toLocalizedText(value: unknown): LocalizedText | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const result = {} as LocalizedText;
  for (const lang of ANNOUNCEMENT_LANGUAGES) {
    const text = source[lang];
    if (typeof text !== 'string' || !text.trim()) return null;
    result[lang] = text.trim();
  }
  return result;
}

/** Missing languages for a partial localized payload (empty result = complete). */
export function missingLanguages(value: unknown): AnnouncementLanguage[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [...ANNOUNCEMENT_LANGUAGES];
  const source = value as Record<string, unknown>;
  return ANNOUNCEMENT_LANGUAGES.filter((lang) => typeof source[lang] !== 'string' || !source[lang].trim());
}

/** Resolves the text for a language, falling back to English then to the legacy field. */
export function resolveLocalized(
  texts: Partial<LocalizedText> | undefined | null,
  fallback: string,
  lang: string
): string {
  const byLang = texts as Record<string, string | undefined> | undefined | null;
  return byLang?.[lang]?.trim() || byLang?.en?.trim() || fallback;
}

export default mongoose.model<IAnnouncement>('Announcement', announcementSchema);
