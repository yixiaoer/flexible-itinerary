import type { LLMProvider } from '../types'

export interface ModelOption {
  id: string
  name: string
}

export interface LLMProviderDefinition {
  id: LLMProvider
  baseUrl: string
  defaultModel: string
  fallbackModels: ModelOption[]
  keyPlaceholder: string
  /** Whether response_format: json_object is known to be supported. */
  supportsJsonMode: boolean
}

export const LLM_PROVIDER_DEFINITIONS: Record<LLMProvider, LLMProviderDefinition> = {
  openai: {
    id: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5.6-luna',
    fallbackModels: [
      { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna · recommended' },
      { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra' },
      { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' },
    ],
    keyPlaceholder: 'sk-…',
    supportsJsonMode: true,
  },
  deepseek: {
    id: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-v4-flash',
    fallbackModels: [
      { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
    ],
    keyPlaceholder: 'sk-…',
    supportsJsonMode: true,
  },
  openrouter: {
    id: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openrouter/auto',
    fallbackModels: [
      { id: 'openrouter/auto', name: 'OpenRouter Auto Router' },
    ],
    keyPlaceholder: 'sk-or-v1-…',
    // OpenRouter reports response_format support per model. Without a cached
    // capability record, prompts + local validation are the safer default.
    supportsJsonMode: false,
  },
  custom: {
    id: 'custom',
    baseUrl: '',
    defaultModel: '',
    fallbackModels: [],
    keyPlaceholder: 'API Key',
    supportsJsonMode: false,
  },
}

export function getLLMProviderDefinition(provider: LLMProvider): LLMProviderDefinition {
  return LLM_PROVIDER_DEFINITIONS[provider]
}

export function inferLLMProvider(baseUrl: string): LLMProvider {
  const normalized = baseUrl.toLocaleLowerCase()
  if (normalized.includes('api.openai.com')) return 'openai'
  if (normalized.includes('api.deepseek.com')) return 'deepseek'
  if (normalized.includes('openrouter.ai')) return 'openrouter'
  return 'custom'
}

export function mergeModelOptions(...groups: ModelOption[][]): ModelOption[] {
  const byId = new Map<string, ModelOption>()
  for (const option of groups.flat()) {
    const id = option.id.trim()
    if (!id || byId.has(id)) continue
    byId.set(id, { id, name: option.name.trim() || id })
  }
  return [...byId.values()]
}
