import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkOllamaModel, requestOllamaAnswer } from '../../../src/main/ai/ollama'

const profile = { endpoint: 'http://127.0.0.1:11434/api/chat', apiModel: 'qwen3.5:4b-q4_K_M' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function respond(payload: unknown, status = 200) {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('local Ollama explanations', () => {
  it('sends bounded local generation options and returns only visible text', async () => {
    const fetchMock = respond({ message: { content: '  A concise answer.  ', thinking: 'Private model thought' }, done: true })
    await expect(requestOllamaAnswer(profile, 'Explain a term', 250)).resolves.toBe('A concise answer.')
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe(profile.endpoint)
    expect(init.redirect).toBe('error')
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(JSON.parse(init.body)).toEqual({
      model: profile.apiModel, messages: [{ role: 'user', content: 'Explain a term' }], stream: false,
      think: false, keep_alive: '5m', options: { num_ctx: 4096, num_predict: 250, temperature: 0.2 }
    })
  })

  it('maps a missing model to a stable code', async () => {
    respond({ error: 'model not found' }, 404)
    await expect(requestOllamaAnswer(profile, 'Explain', 250)).rejects.toMatchObject({ code: 'ai.modelUnavailable' })
  })

  it('maps a connection failure without exposing the underlying message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('OS secret connection details')))
    await expect(requestOllamaAnswer(profile, 'Explain', 250)).rejects.toMatchObject({ code: 'ai.unavailable', message: 'The local Ollama server could not complete the request.' })
  })

  it.each([null, {}, { message: { thinking: 'No visible answer' } }, { message: { content: 42 } }, { error: 'model failed' }])('rejects malformed or empty answers', async (payload) => {
    respond(payload)
    await expect(requestOllamaAnswer(profile, 'Explain', 250)).rejects.toMatchObject({ code: 'ai.unavailable' })
  })

  it('distinguishes an exhausted output budget from other empty answers', async () => {
    respond({ message: { content: '' }, done_reason: 'length' })
    await expect(requestOllamaAnswer(profile, 'Explain', 250)).rejects.toMatchObject({ code: 'ai.outputLimit' })
  })

  it.each(['invalid', 'https://remote.example/api/chat', 'http://127.0.0.1.evil.example/api/chat', 'http://user:pass@127.0.0.1:11434/api/chat', 'http://127.0.0.1:11434/api/chat?redirect=remote'])('rejects nonlocal or ambiguous endpoint %s before sending text', async (endpoint) => {
    const fetchMock = respond({})
    await expect(requestOllamaAnswer({ ...profile, endpoint }, 'Private transcript', 250)).rejects.toMatchObject({ code: 'ai.configuration' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects cloud model tags before sending text', async () => {
    const fetchMock = respond({})
    await expect(requestOllamaAnswer({ ...profile, apiModel: 'qwen:cloud' }, 'Explain', 250)).rejects.toMatchObject({ code: 'ai.modelUnavailable' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('aborts generation after a bounded timeout', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    })))
    const assertion = expect(requestOllamaAnswer(profile, 'Explain', 250)).rejects.toMatchObject({ code: 'ai.unavailable' })
    await vi.advanceTimersByTimeAsync(120_000)
    await assertion
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('local Ollama model checks', () => {
  it('checks installed metadata without an API key or generation request', async () => {
    const fetchMock = respond({ details: { family: 'qwen' }, model_info: {}, capabilities: ['completion'] })
    await expect(checkOllamaModel(profile)).resolves.toEqual({ state: 'available' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('http://127.0.0.1:11434/api/show')
    expect(JSON.parse(init.body)).toEqual({ model: profile.apiModel })
  })

  it('reports an absent model', async () => {
    respond({}, 404)
    await expect(checkOllamaModel(profile)).resolves.toEqual({ state: 'unavailable' })
  })

  it.each([{}, null, { error: 'internal failure' }])('rejects invalid metadata', async (payload) => {
    respond(payload)
    await expect(checkOllamaModel(profile)).resolves.toEqual({ state: 'provider-error' })
  })

  it('rejects models backed by a remote service', async () => {
    respond({ details: {}, model_info: {}, remote_host: 'https://ollama.com' })
    await expect(checkOllamaModel(profile)).resolves.toEqual({ state: 'unavailable' })
  })

  it('rejects models that only generate embeddings', async () => {
    respond({ details: {}, model_info: {}, capabilities: ['embedding'] })
    await expect(checkOllamaModel(profile)).resolves.toEqual({ state: 'unavailable' })
  })

  it('reports a server connection failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')))
    await expect(checkOllamaModel(profile)).resolves.toEqual({ state: 'local-offline' })
  })

  it('aborts an unresponsive model check after five seconds', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    })))
    const pending = checkOllamaModel(profile)
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(pending).resolves.toEqual({ state: 'local-offline' })
    expect(vi.getTimerCount()).toBe(0)
  })
})
