import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { locales, defaultLocale, isLocale } from '@dohub/shared/src/locales';

const stored = (() => { try { return localStorage.getItem('locale'); } catch { return null; } })();
const browser = navigator.language.slice(0, 2);
const initial = isLocale(stored) ? stored : isLocale(browser) ? browser : defaultLocale;

void i18n.use(initReactI18next).init({
  resources: Object.fromEntries(Object.entries(locales).map(([k, v]) => [k, { translation: v }])),
  lng: initial,
  fallbackLng: defaultLocale,
  interpolation: { escapeValue: false },
});

export function setLocale(locale: string) {
  if (!isLocale(locale)) return;
  void i18n.changeLanguage(locale);
  document.documentElement.lang = locale;
  try { localStorage.setItem('locale', locale); } catch { /* ignore */ }
}
export default i18n;
