import type { ModelCheckResult } from '../../shared/contracts'
import { ExplanationServiceError } from './explanation-error'

export type OllamaProfile = { endpoint: string; apiModel: string }

const GENERATION_TIMEOUT_MS = 120_000
const CHECK_TIMEOUT_MS = 5_000

/** Local requests never follow a redirect to a remote provider. */
function localEndpoint(endpoint: string, pathname: '/api/chat' | '/api/show'): URL {
  let url: URL
  try { url = new URL(endpoint) }
  catch { throw new ExplanationServiceError('ai.configuration', 'Ollama requires a loopback HTTP chat endpoint.') }
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash || url.pathname !== '/api/chat') {
    throw new ExplanationServiceError('ai.configuration', 'Ollama requires a loopback HTTP chat endpoint.')
  }
  url.pathname = pathname
  return url
}

async function postJson(url: URL, body: unknown, timeoutMs: number): Promise<{ status: number; ok: boolean; payload: unknown }> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    const payload: unknown = await response.json().catch(() => null)
    return { status: response.status, ok: response.ok, payload }
  } finally {
    clearTimeout(timeout)
  }
}

/** Verify the installed model without generating an answer or downloading weights. */
export async function checkOllamaModel(profile: OllamaProfile): Promise<ModelCheckResult> {
  try {
    if (!profile.apiModel.trim() || profile.apiModel.endsWith(':cloud')) return { state: 'unavailable' }
    const response = await postJson(localEndpoint(profile.endpoint, '/api/show'), { model: profile.apiModel }, CHECK_TIMEOUT_MS)
    if (response.status === 404) return { state: 'unavailable' }
    if (!response.ok || !isRecord(response.payload) || typeof response.payload.error === 'string') return { state: 'provider-error' }
    const payload = response.payload
    // Cloud-backed models can also appear in a local Ollama installation.
    if (payload.remote_host || payload.remote_model) return { state: 'unavailable' }
    if (!isRecord(payload.details) || !isRecord(payload.model_info)) return { state: 'provider-error' }
    if (Array.isArray(payload.capabilities) && !payload.capabilities.includes('completion')) return { state: 'unavailable' }
    return { state: 'available' }
  } catch {
    return { state: 'local-offline' }
  }
}

/** Return only visible answer text, never the model's separate thinking field. */
export async function requestOllamaAnswer(profile: OllamaProfile, prompt: string, maxOutputTokens: number): Promise<string> {
  try {
    if (!profile.apiModel.trim() || profile.apiModel.endsWith(':cloud')) {
      throw new ExplanationServiceError('ai.modelUnavailable', 'A locally installed Ollama model is required.')
    }
    const response = await postJson(localEndpoint(profile.endpoint, '/api/chat'), {
      model: profile.apiModel,
      messages: [{ role: 'user', content: prompt }],
      stream: false,
      think: false,
      keep_alive: '5m',
      options: { num_ctx: 4096, num_predict: Math.max(1, Math.min(4096, Math.floor(maxOutputTokens) || 1)), temperature: 0.2 }
    }, GENERATION_TIMEOUT_MS)
    if (response.status === 404) throw new ExplanationServiceError('ai.modelUnavailable', 'The local Ollama model is not installed.')
    if (!response.ok || !isRecord(response.payload) || typeof response.payload.error === 'string') {
      throw new ExplanationServiceError('ai.unavailable', 'Ollama returned an invalid answer response.')
    }
    const message = response.payload.message
    const answer = isRecord(message) && typeof message.content === 'string' ? message.content.trim() : ''
    if (!answer) {
      throw new ExplanationServiceError(response.payload.done_reason === 'length' ? 'ai.outputLimit' : 'ai.unavailable', 'Ollama returned no explanation text.')
    }
    return answer
  } catch (error) {
    if (error instanceof ExplanationServiceError) throw error
    throw new ExplanationServiceError('ai.unavailable', 'The local Ollama server could not complete the request.')
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
