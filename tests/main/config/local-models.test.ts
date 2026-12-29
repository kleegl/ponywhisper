import { afterEach, describe, expect, it, vi } from 'vitest'
import catalog from '../../../config/models.json'
import { defaultSettings } from '../../../src/shared/defaults'
import { isLoopbackEndpoint, resolveLocalWhisperProfile, resolveOllamaProfile } from '../../../src/main/config/local-models'
import { listApiKeyProviders } from '../../../src/main/config/load-config'
import { checkWhisperModel } from '../../../src/main/models/local-model-check'
import { explainSelection } from '../../../src/main/ai/openai-responses'

const settings = { ...defaultSettings, aimodels: { stt: { modelId: 'whisper.small', modeId: 'default' }, base: { modelId: 'ollama.qwen3.5:4b-q4_K_M', modeId: 'default' } } }

afterEach(() => vi.unstubAllGlobals())

describe('local model configuration', () => {
  it('resolves both bundled profiles without API keys', () => {
    expect(resolveLocalWhisperProfile(catalog, settings)).toEqual({ endpoint: 'http://127.0.0.1:8178', apiModel: 'small', format: { sampleRateHz: 16000, channels: 1, encoding: 'pcm_s16le', chunkMs: 100 } })
    expect(resolveOllamaProfile(catalog, settings)).toEqual({ endpoint: 'http://127.0.0.1:11434/api/chat', apiModel: 'qwen3.5:4b-q4_K_M' })
    expect(listApiKeyProviders(catalog, 'nonexistent-directory').map(({ id }) => id)).not.toContain('ollama')
    expect(listApiKeyProviders(catalog, 'nonexistent-directory').map(({ id }) => id)).not.toContain('whisper')
  })

  it('does not resolve unselected or incorrectly configured profiles', () => {
    expect(resolveOllamaProfile(catalog, defaultSettings)).toBeUndefined()
    expect(resolveLocalWhisperProfile(undefined, settings)).toBeUndefined()
    const invalid = structuredClone(catalog)
    invalid.providers.ollama.base['qwen3.5:4b-q4_K_M'].endpoint = 'https://remote.example/api/chat'
    expect(resolveOllamaProfile(invalid, settings)).toBeUndefined()
  })

  it.each(['https://127.0.0.1:8178', 'http://example.com', 'http://127.0.0.1.evil.example', 'http://user:password@127.0.0.1:8178', 'http://127.0.0.1:8178/?key=value', 'invalid'])('rejects a nonlocal or credential-bearing URL: %s', (url) => {
    expect(isLoopbackEndpoint(url)).toBe(false)
  })
})

describe('Whisper availability', () => {
  const profile = { endpoint: 'http://127.0.0.1:8178', apiModel: 'small' }
  it('verifies the actual loaded model, not just a listening port', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'ready', model: 'small' })))
    vi.stubGlobal('fetch', fetch)
    expect(await checkWhisperModel(profile)).toEqual({ state: 'available' })
    expect(String(fetch.mock.calls[0][0])).toBe('http://127.0.0.1:8178/health')
    expect(fetch.mock.calls[0][1].redirect).toBe('error')
    fetch.mockResolvedValue(new Response(JSON.stringify({ status: 'ready', model: 'large-v3' })))
    expect(await checkWhisperModel(profile)).toEqual({ state: 'unavailable' })
  })
  it('returns a local-service failure instead of requiring a key', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('OS diagnostic must stay private')))
    expect(await checkWhisperModel(profile)).toEqual({ state: 'local-offline' })
  })
  it('rejects malformed health responses and remote endpoints', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{}'))
    vi.stubGlobal('fetch', fetch)
    expect(await checkWhisperModel(profile)).toEqual({ state: 'provider-error' })
    expect(await checkWhisperModel({ ...profile, endpoint: 'http://example.com' })).toEqual({ state: 'unavailable' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

it('routes explanations through local Ollama without opening a keys file', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: { content: 'Контейнер изолирует приложение.' }, done: true })))
  vi.stubGlobal('fetch', fetch)
  const result = await explainSelection({ request: { source: 'microphone', anchor: 'Docker', wordIndex: 0, transcriptText: 'Docker запускает контейнеры' }, settings: { ...settings, conversationLanguage: 'ru' }, catalog, configDirectory: 'must-not-be-read' })
  expect(result.answer).toBe('Контейнер изолирует приложение.')
  expect(String(fetch.mock.calls[0][0])).toBe('http://127.0.0.1:11434/api/chat')
  expect(JSON.parse(fetch.mock.calls[0][1].body).messages[0].content).toContain('Russian')
  expect(fetch.mock.calls[0][1].headers).not.toHaveProperty('Authorization')
})
