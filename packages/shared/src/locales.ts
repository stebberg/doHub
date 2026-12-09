import en from '../locales/en.json' with { type: 'json' };

/** All UI texts. Add a new language by adding a JSON file with the same keys and registering it here. */
export const locales = { en } as const;
export type Locale = keyof typeof locales;
export const supportedLocales = Object.keys(locales) as Locale[];
export const defaultLocale: Locale = 'en';
export const localeNames: Record<Locale, string> = { en: 'English' };

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && value in locales;
}
