import { useSyncExternalStore } from "react";
import english from "./locales/en.json";
import extra from "./locales/extra-en.json";
const messages: Record<string, string> = { ...english, ...extra };
export type Language = "zh-CN" | "en";
let language: Language = "zh-CN";
try {
  language = localStorage.getItem("tb:language") === "en" ? "en" : "zh-CN";
} catch {
  /* server rendering */
}
const listeners = new Set<() => void>();
const reverse = Object.fromEntries(
  Object.entries(messages).map(([zh, en]) => [en, zh]),
);
export function t(source: string, values?: Record<string, unknown>): string {
  const key = reverse[source] || source;
  const translated = language === "en" ? messages[key] || source : key;
  return translated.replace(/\{(\d+)\}/g, (_, key) =>
    String(values?.[key] ?? ""),
  );
}
export function setLanguage(next: Language) {
  if (next === language) return;
  language = next;
  try {
    localStorage.setItem("tb:language", next);
  } catch {
    /* current session still works */
  }
  document.documentElement.lang = next;
  for (const fn of listeners) fn();
}
export const getLanguage = () => language;
export function useLanguage() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    getLanguage,
    () => "zh-CN" as Language,
  );
}
