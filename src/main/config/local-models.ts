import type { AppSettings, PcmFormat } from '../../shared/contracts'
import type { ModelsCatalog } from './load-config'

export type LocalModelProfile = { endpoint: string; apiModel: string }
export type LocalWhisperProfile = LocalModelProfile & { format: PcmFormat }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Local providers never accept remote endpoints or credentials from the catalogue. */
export function isLoopbackEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint)
    return url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname) && !url.username && !url.password && !url.search && !url.hash
  } catch { return false }
}

function resolveLocalModel(catalog: ModelsCatalog | undefined, modelId: string, providerId: string, kind: 'stt' | 'base', adapter: string): LocalModelProfile | undefined {
  if (!modelId.startsWith(`${providerId}.`)) return undefined
  const provider = catalog?.providers[providerId]
  if (!isRecord(provider) || provider.local !== true || !isRecord(provider[kind])) return undefined
  const model = provider[kind][modelId.slice(providerId.length + 1)]
  if (!isRecord(model) || model.adapter !== adapter || typeof model.apiModel !== 'string' || !model.apiModel.trim() || typeof model.endpoint !== 'string' || !isLoopbackEndpoint(model.endpoint)) return undefined
  return { endpoint: model.endpoint, apiModel: model.apiModel }
}

export function resolveOllamaProfile(catalog: ModelsCatalog | undefined, settings: AppSettings): LocalModelProfile | undefined {
  return resolveLocalModel(catalog, settings.aimodels.base.modelId, 'ollama', 'base', 'ollama-chat-v1')
}

export function resolveLocalWhisperProfile(catalog: ModelsCatalog | undefined, settings: AppSettings): LocalWhisperProfile | undefined {
  const profile = resolveLocalModel(catalog, settings.aimodels.stt.modelId, 'whisper', 'stt', 'local-whisper-v1')
  return profile ? { ...profile, format: { sampleRateHz: 16_000, channels: 1, encoding: 'pcm_s16le', chunkMs: 100 } } : undefined
}
