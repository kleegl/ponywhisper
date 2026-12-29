import type { ModelCheckResult } from '../../shared/contracts'
import { isLoopbackEndpoint, type LocalModelProfile } from '../config/local-models'

/** Metadata only: checking availability never sends audio or downloads a model. */
export async function checkWhisperModel(profile: LocalModelProfile): Promise<ModelCheckResult> {
  if (!isLoopbackEndpoint(profile.endpoint)) return { state: 'unavailable' }
  try {
    const response = await fetch(new URL('/health', profile.endpoint), { signal: AbortSignal.timeout(5_000), redirect: 'error' })
    if (!response.ok) return { state: 'provider-error' }
    const payload: unknown = await response.json().catch(() => null)
    if (!payload || typeof payload !== 'object' || !('status' in payload) || !('model' in payload)) return { state: 'provider-error' }
    return payload.status === 'ready' && payload.model === profile.apiModel ? { state: 'available' } : { state: 'unavailable' }
  } catch { return { state: 'local-offline' } }
}
