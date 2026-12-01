import React, { createContext, useContext, useState } from "react";
import { en, type Translations } from "./en";
import { ru } from "./ru";

export type Lang = "en" | "ru";

const STORAGE_KEY = "agenthub_lang";

interface I18nCtx {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: Translations;
}

const Ctx = createContext<I18nCtx>({
  lang: "en",
  setLang: () => {},
  t: en,
});

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === "ru" ? "ru" : "en";
  });

  const setLang = (next: Lang) => {
    localStorage.setItem(STORAGE_KEY, next);
    setLangState(next);
  };

  const t = (lang === "ru" ? ru : en) as unknown as Translations;
  return React.createElement(Ctx.Provider, { value: { lang, setLang, t } }, children);
}

export function useI18n() {
  return useContext(Ctx);
}
