import path from 'path';
import fs from 'fs';

const translations: Record<string, any> = {};

const localesDir = path.resolve(__dirname, '../locales');
const supportedLangs = ['en', 'kin', 'fr', 'sw'];

supportedLangs.forEach(lang => {
  const filePath = path.join(localesDir, lang, 'translation.json');
  if (fs.existsSync(filePath)) {
    translations[lang] = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  }
});

export function t(key: string, lang: string = 'en'): string {
  const keys = key.split('.');
  let value: any = translations[lang] || translations['en'];
  for (const k of keys) {
    if (value && typeof value === 'object' && k in value) {
      value = value[k];
    } else {
      return key;
    }
  }
  return typeof value === 'string' ? value : key;
}

export function translateObject(lang: string = 'en'): any {
  return translations[lang] || translations['en'];
}
