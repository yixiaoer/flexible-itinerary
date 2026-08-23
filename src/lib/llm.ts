// Minimal OpenAI-compatible chat client. Works with OpenAI, DeepSeek, Moonshot,
// 通义, OpenRouter, local vLLM, etc. Runs entirely in the browser; key never
// leaves the current tab's sessionStorage.

import type { LLMSettings } from '../types'
import { getLLMProviderDefinition, type ModelOption } from './llmProviders'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ChatOptions {
  temperature?: number
  /** Hint the API to return JSON. Most OpenAI-compatible servers honor this. */
  jsonMode?: boolean
  /** Ask known providers for their fastest non-reasoning mode when supported. */
  fastMode?: boolean
  signal?: AbortSignal
  timeoutMs?: number
  maxTokens?: number
}

export class LLMError extends Error {
  status?: number
  body?: string
  kind: 'missing-key' | 'timeout' | 'cancelled' | 'rate-limit' | 'server' | 'network' | 'invalid-response' | 'http'
  constructor(
    msg: string,
    status?: number,
    body?: string,
    kind: LLMError['kind'] = 'http',
  ) {
    super(msg)
    this.name = 'LLMError'
    this.status = status
    this.body = body
    this.kind = kind
  }
}

function joinUrl(base: string, path: string): string {
  const b = base.replace(/\/+$/, '')
  const p = path.replace(/^\/+/, '')
  return `${b}/${p}`
}

function supportsOpenAINoneReasoning(model: string): boolean {
  // GPT-5.1+ standard family models support reasoning_effort: "none".
  // Do not guess for Pro/Codex/snapshot variants or older o-series models.
  return /^gpt-5\.(?:[1-9]\d*)(?:-(?:sol|terra|luna))?$/.test(model.trim())
}

/**
 * Provider APIs use different controls for the same low-latency intent.
 * Returns true when an extra field was added, so a compatibility retry can
 * remove it if an endpoint or mandatory-reasoning model rejects the field.
 */
function applyFastMode(
  body: Record<string, unknown>,
  settings: LLMSettings,
): boolean {
  const model = (settings.model || getLLMProviderDefinition(settings.provider).defaultModel).trim()

  if (settings.provider === 'deepseek' || (settings.provider === 'custom' && model.startsWith('deepseek-'))) {
    body.thinking = { type: 'disabled' }
    return true
  }
  if (settings.provider === 'openrouter') {
    body.reasoning = { effort: 'none' }
    return true
  }
  if ((settings.provider === 'openai' || settings.provider === 'custom') && supportsOpenAINoneReasoning(model)) {
    body.reasoning_effort = 'none'
    return true
  }
  // Many non-reasoning models need no control field. Unknown compatible APIs
  // are left untouched because there is no universal thinking-mode parameter.
  return false
}

function contentToText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value
    .map((part) => {
      if (typeof part === 'string') return part
      if (typeof part !== 'object' || part === null) return ''
      const record = part as { text?: unknown; content?: unknown }
      if (typeof record.text === 'string') return record.text
      return typeof record.content === 'string' ? record.content : ''
    })
    .join('')
}

function completionContent(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) return ''
  const root = payload as { data?: unknown; choices?: unknown }
  const envelope = typeof root.data === 'object' && root.data !== null
    ? root.data as { choices?: unknown }
    : root
  if (!Array.isArray(envelope.choices)) return ''
  const first = envelope.choices[0]
  if (typeof first !== 'object' || first === null) return ''
  const choice = first as {
    message?: { content?: unknown }
    delta?: { content?: unknown }
  }
  return contentToText(choice.message?.content) || contentToText(choice.delta?.content)
}

function responsePreview(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 500)
}

/**
 * Parse standard Chat Completions JSON plus common compatibility variants.
 * DeepSeek may prepend keep-alive lines; some proxies unexpectedly return SSE
 * even when stream was not requested.
 */
export function parseChatCompletionResponseText(
  responseText: string,
  contentType = '',
): string {
  const raw = responseText.replace(/^\uFEFF/, '')
  const preview = responsePreview(raw)
  if (!raw.trim()) {
    throw new LLMError('Empty HTTP response body', undefined, '', 'invalid-response')
  }

  const lines = raw.split(/\r?\n/)
  const dataLines = lines
    .map((line) => line.trim())
    .filter((line) => line.startsWith('data:'))

  if (dataLines.length > 0) {
    let streamedContent = ''
    for (const line of dataLines) {
      const data = line.slice(5).trim()
      if (!data || data === '[DONE]') continue
      try {
        streamedContent += completionContent(JSON.parse(data) as unknown)
      } catch {
        // Keep scanning; a proxy may interleave non-JSON status events.
      }
    }
    if (streamedContent) return streamedContent
  }

  // Remove SSE comments such as ": keep-alive" before parsing a final JSON
  // envelope. Empty lines are valid JSON whitespace and need no special case.
  const withoutKeepAlive = lines
    .filter((line) => !line.trimStart().startsWith(':'))
    .join('\n')
    .trim()
  const attempts = [withoutKeepAlive]
  const firstBrace = withoutKeepAlive.indexOf('{')
  const lastBrace = withoutKeepAlive.lastIndexOf('}')
  if (firstBrace > 0 && lastBrace > firstBrace) {
    attempts.push(withoutKeepAlive.slice(firstBrace, lastBrace + 1))
  }

  let parsedEnvelope = false
  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate) as unknown
      parsedEnvelope = true
      const content = completionContent(parsed)
      if (content) return content
    } catch {
      // Try the next compatible shape.
    }
  }

  throw new LLMError(
    parsedEnvelope
      ? 'Chat completion response did not contain choices[0].message.content'
      : `Chat completion response was not JSON${contentType ? ` (${contentType})` : ''}`,
    undefined,
    preview,
    'invalid-response',
  )
}

export async function chat(
  settings: LLMSettings,
  messages: ChatMessage[],
  opts: ChatOptions = {},
): Promise<string> {
  if (!settings.apiKey) {
    throw new LLMError('Missing API key', undefined, undefined, 'missing-key')
  }
  const provider = getLLMProviderDefinition(settings.provider)
  const url = joinUrl(settings.baseUrl || provider.baseUrl, '/chat/completions')

  const body: Record<string, unknown> = {
    model: settings.model || provider.defaultModel,
    messages,
  }
  const temperature = opts.temperature ?? settings.temperature
  if (temperature !== undefined) body.temperature = temperature
  if (opts.jsonMode && provider.supportsJsonMode) {
    body.response_format = { type: 'json_object' }
  }
  if (opts.maxTokens) body.max_tokens = opts.maxTokens
  const compatibilityBody = { ...body }
  const fastModeApplied = opts.fastMode ? applyFastMode(body, settings) : false

  const controller = new AbortController()
  let didTimeout = false
  const timeoutId = window.setTimeout(() => {
    didTimeout = true
    controller.abort()
  }, opts.timeoutMs ?? 30_000)
  const forwardAbort = () => controller.abort()
  if (opts.signal?.aborted) controller.abort()
  else opts.signal?.addEventListener('abort', forwardAbort, { once: true })

  try {
    const send = (requestBody: Record<string, unknown>) => fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${settings.apiKey}`,
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      })

    let resp = await send(body)
    // OpenAI-compatible servers and mandatory-reasoning models vary. If the
    // provider rejects only the optional fast-mode shape, retry once with the
    // otherwise identical compatible request instead of failing the task.
    if (fastModeApplied && (resp.status === 400 || resp.status === 422)) {
      resp = await send(compatibilityBody)
    }

    if (!resp.ok) {
      const responseText = await resp.text().catch(() => '')
      const kind = resp.status === 429 ? 'rate-limit' : resp.status >= 500 ? 'server' : 'http'
      throw new LLMError(
        `LLM request failed (${resp.status})`,
        resp.status,
        responseText.slice(0, 500),
        kind,
      )
    }

    const responseText = await resp.text()
    return parseChatCompletionResponseText(
      responseText,
      resp.headers.get('content-type') ?? '',
    )
  } catch (error) {
    if (error instanceof LLMError) throw error
    if (didTimeout) {
      throw new LLMError('LLM request timed out', undefined, undefined, 'timeout')
    }
    if (opts.signal?.aborted) {
      throw new LLMError('LLM request cancelled', undefined, undefined, 'cancelled')
    }
    throw new LLMError(
      error instanceof Error ? error.message : 'Network request failed',
      undefined,
      undefined,
      'network',
    )
  } finally {
    window.clearTimeout(timeoutId)
    opts.signal?.removeEventListener('abort', forwardAbort)
  }
}

export async function testConnection(settings: LLMSettings): Promise<void> {
  await chat(
    settings,
    [
      { role: 'system', content: 'Reply briefly.' },
      { role: 'user', content: 'Reply with OK.' },
    ],
    { timeoutMs: 15_000, fastMode: true },
  )
}

/** Best-effort OpenAI-compatible model discovery. Callers keep provider presets as fallback. */
export async function listModels(
  settings: LLMSettings,
  signal?: AbortSignal,
): Promise<ModelOption[]> {
  if (!settings.apiKey) {
    throw new LLMError('Missing API key', undefined, undefined, 'missing-key')
  }
  const provider = getLLMProviderDefinition(settings.provider)
  const url = joinUrl(settings.baseUrl || provider.baseUrl, '/models')
  const controller = new AbortController()
  let didTimeout = false
  const timeoutId = window.setTimeout(() => {
    didTimeout = true
    controller.abort()
  }, 15_000)
  const forwardAbort = () => controller.abort()
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener('abort', forwardAbort, { once: true })

  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${settings.apiKey}` },
      signal: controller.signal,
    })
    if (!response.ok) {
      const responseText = await response.text().catch(() => '')
      const kind = response.status === 429 ? 'rate-limit' : response.status >= 500 ? 'server' : 'http'
      throw new LLMError(
        `Model list request failed (${response.status})`,
        response.status,
        responseText.slice(0, 500),
        kind,
      )
    }
    const payload = (await response.json()) as { data?: unknown }
    if (!Array.isArray(payload.data)) {
      throw new LLMError('Model list has an invalid response shape', undefined, undefined, 'invalid-response')
    }
    const models = payload.data.flatMap((entry): ModelOption[] => {
      if (typeof entry !== 'object' || entry === null) return []
      const raw = entry as { id?: unknown; name?: unknown }
      if (typeof raw.id !== 'string' || !raw.id.trim()) return []
      return [{
        id: raw.id.trim(),
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : raw.id.trim(),
      }]
    })
    if (models.length === 0) {
      throw new LLMError('Model list is empty', undefined, undefined, 'invalid-response')
    }
    return models.sort((a, b) => a.name.localeCompare(b.name))
  } catch (error) {
    if (error instanceof LLMError) throw error
    if (didTimeout) {
      throw new LLMError('Model list request timed out', undefined, undefined, 'timeout')
    }
    if (signal?.aborted) {
      throw new LLMError('Model list request cancelled', undefined, undefined, 'cancelled')
    }
    throw new LLMError(
      error instanceof Error ? error.message : 'Model list network request failed',
      undefined,
      undefined,
      'network',
    )
  } finally {
    window.clearTimeout(timeoutId)
    signal?.removeEventListener('abort', forwardAbort)
  }
}

export function getLLMErrorMessage(error: unknown, locale: 'zh' | 'en'): string {
  if (!(error instanceof LLMError)) {
    return error instanceof Error ? error.message : String(error)
  }
  const zh = locale === 'zh'
  switch (error.kind) {
    case 'missing-key':
      return zh ? '请先在设置中填写 API Key。' : 'Set your API key in Settings first.'
    case 'timeout':
      return zh ? 'AI 请求超时，请稍后重试。' : 'The AI request timed out. Try again.'
    case 'cancelled':
      return zh ? '已取消 AI 请求。' : 'AI request cancelled.'
    case 'rate-limit':
      return zh ? '请求过于频繁或额度不足（429），请稍后重试。' : 'Rate limit or quota reached (429). Try again later.'
    case 'server':
      return zh ? `AI 服务暂时不可用（${error.status ?? '5xx'}）。` : `The AI service is temporarily unavailable (${error.status ?? '5xx'}).`
    case 'network':
      return zh
        ? '无法连接 AI 服务。请检查接口地址、网络以及服务是否允许浏览器跨域访问（CORS）。'
        : 'Could not reach the AI service. Check the base URL, network, and browser CORS support.'
    case 'invalid-response':
      if (error.body !== undefined) {
        const preview = responsePreview(error.body)
        return zh
          ? `AI 服务返回了无法识别的数据。请确认接口地址和模型支持 OpenAI Chat Completions。${preview ? ` 响应开头：${preview}` : ' 响应内容为空。'}`
          : `The AI service returned an unreadable response. Confirm the URL and model support OpenAI Chat Completions.${preview ? ` Response starts with: ${preview}` : ' The response body was empty.'}`
      }
      return zh ? `AI 返回格式不符合要求：${error.message}` : `The AI response was invalid: ${error.message}`
    default:
      return zh ? `AI 请求失败${error.status ? `（${error.status}）` : ''}。` : `AI request failed${error.status ? ` (${error.status})` : ''}.`
  }
}

/**
 * Best-effort JSON extractor: handles fenced ```json ...``` blocks, plain JSON,
 * or text with a JSON object embedded somewhere. Returns null on failure.
 */
export function extractJSON<T = unknown>(text: string): T | null {
  if (!text) return null
  // Fenced first.
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const candidates: string[] = []
  if (fenced) candidates.push(fenced[1])
  candidates.push(text)
  // Greedy {...} fallback.
  const first = text.indexOf('{')
  const last = text.lastIndexOf('}')
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1))
  for (const c of candidates) {
    try {
      return JSON.parse(c.trim()) as T
    } catch {
      // try next
    }
  }
  return null
}
