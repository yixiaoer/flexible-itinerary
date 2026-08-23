import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { AppSettings, Locale, LLMSettings } from '../types'
import { inferLLMProvider } from '../lib/llmProviders'

interface SettingsState extends AppSettings {
  setLocale: (l: Locale) => void
  setLLM: (patch: Partial<LLMSettings>) => void
}

const DEFAULTS: AppSettings = {
  locale: 'zh',
  llm: {
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-5.6-luna',
    extraSystem: '',
  },
}

const API_KEY_SESSION_STORAGE = 'fi.llm.apiKey.session.v1'

function readSessionApiKey(): string {
  if (typeof window === 'undefined') return ''
  try {
    return window.sessionStorage.getItem(API_KEY_SESSION_STORAGE) ?? ''
  } catch {
    return ''
  }
}

function writeSessionApiKey(apiKey: string) {
  if (typeof window === 'undefined') return
  try {
    if (apiKey) window.sessionStorage.setItem(API_KEY_SESSION_STORAGE, apiKey)
    else window.sessionStorage.removeItem(API_KEY_SESSION_STORAGE)
  } catch {
    // Settings still work in memory when storage is unavailable.
  }
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      ...DEFAULTS,
      llm: { ...DEFAULTS.llm, apiKey: readSessionApiKey() },
      setLocale: (l) => set({ locale: l }),
      setLLM: (patch) => {
        if (patch.apiKey !== undefined) writeSessionApiKey(patch.apiKey)
        set((s) => ({ llm: { ...s.llm, ...patch } }))
      },
    }),
    {
      name: 'fi.settings.v1',
      version: 4,
      partialize: (state) => ({
        ...state,
        // Never persist credentials in localStorage. The key is restored from
        // sessionStorage by merge() and disappears when the tab session ends.
        llm: { ...state.llm, apiKey: '' },
      }),
      migrate: (persisted) => {
        const state = persisted as Partial<SettingsState>
        const savedLLM = state.llm as Partial<LLMSettings> | undefined
        const provider = savedLLM?.provider ?? inferLLMProvider(savedLLM?.baseUrl ?? '')
        const model =
          provider === 'openai' && (!savedLLM?.model || savedLLM.model === 'gpt-4o-mini')
            ? 'gpt-5.6-luna'
            : savedLLM?.model
        return {
          ...state,
          locale: state.locale ?? DEFAULTS.locale,
          llm: {
            ...DEFAULTS.llm,
            ...savedLLM,
            provider,
            model: model ?? DEFAULTS.llm.model,
            apiKey: '',
            // Previous versions always stored 0.4, even when the user never
            // opted in. Version 3 makes this a deliberate advanced override.
            temperature: undefined,
          },
        } as SettingsState
      },
      merge: (persisted, current) => {
        const saved = persisted as Partial<SettingsState>
        return {
          ...current,
          ...saved,
          setLocale: current.setLocale,
          setLLM: current.setLLM,
          llm: {
            ...current.llm,
            ...saved.llm,
            apiKey: readSessionApiKey(),
          },
        }
      },
    },
  ),
)
