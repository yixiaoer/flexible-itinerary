import { useMemo, useState } from 'react'
import { useSettings } from '../store/settings'
import { t } from '../i18n/messages'
import type { LLMProvider, Locale } from '../types'
import { getLLMErrorMessage, listModels, testConnection } from '../lib/llm'
import {
  getLLMProviderDefinition,
  mergeModelOptions,
  type ModelOption,
} from '../lib/llmProviders'
import {
  Alert,
  Button,
  Drawer,
  FormSection,
  OptionTileGroup,
  SegmentedControl,
} from './ui'

interface Props {
  open: boolean
  onClose: () => void
}

export function SettingsDrawer({ open, onClose }: Props) {
  const { locale, setLocale, llm, setLLM } = useSettings()
  const provider = getLLMProviderDefinition(llm.provider)
  const [testing, setTesting] = useState(false)
  const [loadingModels, setLoadingModels] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(llm.provider === 'custom')
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [modelResult, setModelResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [discoveredModels, setDiscoveredModels] = useState<ModelOption[]>([])

  const providerOptions = [
    {
      value: 'openai' as const,
      label: t(locale, 'providerOpenAI'),
      description: t(locale, 'providerOpenAIDesc'),
    },
    {
      value: 'deepseek' as const,
      label: t(locale, 'providerDeepSeek'),
      description: t(locale, 'providerDeepSeekDesc'),
    },
    {
      value: 'openrouter' as const,
      label: t(locale, 'providerOpenRouter'),
      description: t(locale, 'providerOpenRouterDesc'),
    },
    {
      value: 'custom' as const,
      label: t(locale, 'providerCustom'),
      description: t(locale, 'providerCustomDesc'),
    },
  ]

  const availableModels = useMemo(
    () => mergeModelOptions(
      provider.fallbackModels,
      discoveredModels,
      llm.model ? [{ id: llm.model, name: llm.model }] : [],
    ),
    [discoveredModels, llm.model, provider.fallbackModels],
  )

  const patchLLM = (patch: Parameters<typeof setLLM>[0]) => {
    setTestResult(null)
    if (patch.apiKey !== undefined || patch.baseUrl !== undefined) {
      setDiscoveredModels([])
      setModelResult(null)
    }
    setLLM(patch)
  }

  const changeProvider = (nextProvider: LLMProvider) => {
    const next = getLLMProviderDefinition(nextProvider)
    setDiscoveredModels([])
    setModelResult(null)
    setTestResult(null)
    setAdvancedOpen(nextProvider === 'custom')
    // Clear the old credential so it can never be sent to another provider by accident.
    setLLM({
      provider: nextProvider,
      baseUrl: next.baseUrl,
      apiKey: '',
      model: next.defaultModel,
      temperature: undefined,
    })
  }

  const loadModelOptions = async () => {
    setModelResult(null)
    setLoadingModels(true)
    try {
      const models = await listModels(llm)
      setDiscoveredModels(models)
      if (!llm.model) patchLLM({ model: provider.defaultModel || models[0]?.id || '' })
      const visibleModels = models.slice(0, 5).map((model) => (
        model.name === model.id ? model.id : `${model.name} (${model.id})`
      ))
      setModelResult({
        ok: true,
        message: t(locale, 'modelsLoaded')(
          visibleModels.join(locale === 'zh' ? '、' : ', '),
          Math.max(0, models.length - visibleModels.length),
        ),
      })
    } catch (error) {
      setModelResult({
        ok: false,
        message: `${t(locale, 'modelsLoadFallback')} ${getLLMErrorMessage(error, locale)}`,
      })
    } finally {
      setLoadingModels(false)
    }
  }

  const runConnectionTest = async () => {
    setTestResult(null)
    setTesting(true)
    try {
      await testConnection(llm)
      setTestResult({ ok: true, message: t(locale, 'aiConnectionSuccess') })
    } catch (error) {
      setTestResult({ ok: false, message: getLLMErrorMessage(error, locale) })
    } finally {
      setTesting(false)
    }
  }

  const canCall = Boolean(llm.apiKey.trim() && llm.baseUrl.trim() && llm.model.trim())

  return (
    <Drawer open={open} title={t(locale, 'settings')} onClose={onClose}>
      <div className="space-y-6">
        <FormSection label={t(locale, 'language')}>
          <SegmentedControl
            options={[
              { value: 'zh' as Locale, label: '中文' },
              { value: 'en' as Locale, label: 'English' },
            ]}
            value={locale}
            onChange={setLocale}
            itemClassName="px-3"
          />
        </FormSection>

        <Alert variant="info" className="text-xs leading-5">
          {t(locale, 'aiPrototypeNotice')}
        </Alert>

        <FormSection label={t(locale, 'aiProvider')}>
          <OptionTileGroup
            options={providerOptions}
            value={llm.provider}
            onChange={changeProvider}
            columnsClassName="grid-cols-2"
          />
        </FormSection>

        <FormSection label={t(locale, 'apiKey')} hint={t(locale, 'apiKeyStored')}>
          <input
            className="input font-mono"
            value={llm.apiKey}
            onChange={(event) => patchLLM({ apiKey: event.target.value })}
            type="password"
            placeholder={provider.keyPlaceholder}
            autoComplete="off"
          />
        </FormSection>

        <FormSection
          label={t(locale, 'model')}
          hint={t(locale, 'modelChoiceHint')}
        >
          <div className="flex items-center gap-2">
            <select
              className="input min-w-0 flex-1"
              value={llm.model}
              disabled={availableModels.length === 0}
              onChange={(event) => patchLLM({ model: event.target.value })}
            >
              {availableModels.length === 0 && (
                <option value="">{t(locale, 'modelAdvancedRequired')}</option>
              )}
              {availableModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name === model.id ? model.id : `${model.name} · ${model.id}`}
                </option>
              ))}
            </select>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              disabled={loadingModels || !llm.apiKey.trim() || !llm.baseUrl.trim()}
              onClick={loadModelOptions}
            >
              {loadingModels ? t(locale, 'loadingModels') : t(locale, 'refreshModels')}
            </Button>
          </div>
        </FormSection>

        {modelResult && (
          <Alert variant={modelResult.ok ? 'success' : 'warning'} className="text-xs leading-5">
            {modelResult.message}
          </Alert>
        )}

        <button
          type="button"
          className="flex w-full items-center justify-between rounded-2xl border border-ink-200 bg-white/80 px-4 py-3 text-left text-sm font-medium text-ink-700 transition hover:border-brand-200"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((value) => !value)}
        >
          <span>{t(locale, 'advancedAiSettings')}</span>
          <span aria-hidden="true" className="text-ink-400">{advancedOpen ? '−' : '+'}</span>
        </button>

        {advancedOpen && (
          <div className="space-y-5 rounded-2xl border border-brand-100 bg-white/55 p-4">
            <FormSection label={t(locale, 'apiBaseUrl')} hint={t(locale, 'apiKeyHint')}>
              <input
                className="input"
                value={llm.baseUrl}
                onChange={(event) => patchLLM({ baseUrl: event.target.value })}
                placeholder="https://example.com/v1"
                inputMode="url"
                autoComplete="url"
              />
            </FormSection>

            <FormSection label={t(locale, 'customModelId')} hint={t(locale, 'customModelHint')}>
              <input
                className="input font-mono"
                value={llm.model}
                onChange={(event) => patchLLM({ model: event.target.value })}
                placeholder={provider.defaultModel || 'provider/model-name'}
              />
            </FormSection>

            <FormSection label={t(locale, 'temperature')} hint={t(locale, 'temperatureOverrideHint')}>
              <label className="flex items-center gap-2 text-sm text-ink-700">
                <input
                  type="checkbox"
                  className="accent-brand-600"
                  checked={llm.temperature !== undefined}
                  onChange={(event) => patchLLM({
                    temperature: event.target.checked ? 0.4 : undefined,
                  })}
                />
                {t(locale, 'temperatureOverride')}
              </label>
              {llm.temperature !== undefined && (
                <input
                  className="input mt-3"
                  value={llm.temperature}
                  onChange={(event) => patchLLM({ temperature: Number(event.target.value) })}
                  type="number"
                  min={0}
                  max={2}
                  step={0.1}
                />
              )}
            </FormSection>

            <FormSection label={t(locale, 'extraSystem')}>
              <textarea
                className="input min-h-[88px] resize-y"
                value={llm.extraSystem ?? ''}
                onChange={(event) => patchLLM({ extraSystem: event.target.value })}
                placeholder={t(locale, 'extraSystemPh')}
              />
            </FormSection>
          </div>
        )}

        {testResult && (
          <Alert variant={testResult.ok ? 'success' : 'error'} className="text-sm">
            {testResult.message}
          </Alert>
        )}

        <Button
          variant="primary"
          className="w-full"
          disabled={testing || !canCall}
          onClick={runConnectionTest}
        >
          {testing ? t(locale, 'testingAiConnection') : t(locale, 'testAiConnection')}
        </Button>
      </div>
    </Drawer>
  )
}
