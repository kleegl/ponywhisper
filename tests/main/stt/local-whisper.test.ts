import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalWhisperManager } from '../../../src/main/stt/local-whisper'
import type { PcmFormat, SttStatus, TranscriptUpdate } from '../../../src/shared/contracts'

const format: PcmFormat = { sampleRateHz: 16_000, channels: 1, encoding: 'pcm_s16le', chunkMs: 100 }
function audio(ms: number, value = 2_000): Uint8Array {
  const samples = new Int16Array(ms * 16).fill(value)
  return new Uint8Array(samples.buffer)
}
function setup(endpoint = 'http://127.0.0.1:8178') {
  const statuses: SttStatus[] = []
  const transcripts: TranscriptUpdate[] = []
  const manager = new LocalWhisperManager({ endpoint, apiModel: 'small', format }, 'ru', {
    onStatus: (status) => statuses.push(status), onTranscript: (update) => transcripts.push(update)
  })
  return { manager, statuses, transcripts }
}
function reply(value: unknown, status = 200): Response { return new Response(JSON.stringify(value), { status }) }
function healthyFetch() {
  return vi.fn(async (url: URL | string) => String(url).endsWith('/health')
    ? reply({ status: 'ready', model: 'small' }) : reply({ text: 'Привет' }))
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('local Whisper', () => {
  it('flushes the final speech tail on stop, retaining separate source transcripts', async () => {
    const fetch = healthyFetch()
    vi.stubGlobal('fetch', fetch)
    const { manager, statuses, transcripts } = setup()
    manager.start('microphone')
    manager.start('system')
    manager.push('microphone', audio(300), format)
    manager.push('system', audio(400), format)
    await Promise.all([manager.stop('microphone'), manager.stop('system')])
    expect(transcripts).toEqual([
      { source: 'microphone', finalText: 'Привет', interimText: '', finalDelta: 'Привет' },
      { source: 'system', finalText: 'Привет', interimText: '', finalDelta: 'Привет' }
    ])
    const request = fetch.mock.calls.find(([url]) => String(url).includes('/transcribe'))!
    expect(String(request[0])).toContain('language=ru')
    expect(statuses.filter(({ state }) => state === 'idle')).toHaveLength(2)
  })

  it('never sends silent audio and finalizes a phrase after 600 ms silence', async () => {
    const fetch = healthyFetch()
    vi.stubGlobal('fetch', fetch)
    const { manager, transcripts } = setup()
    manager.start('microphone')
    manager.push('microphone', audio(2_000, 0), format)
    manager.push('microphone', audio(300), format)
    manager.push('microphone', audio(600, 0), format)
    await vi.waitFor(() => expect(transcripts).toHaveLength(1))
    manager.push('microphone', audio(300), format)
    await manager.stop('microphone')
    expect(transcripts.at(-1)?.finalText).toBe('Привет Привет')
    expect(fetch.mock.calls.filter(([url]) => String(url).includes('/transcribe'))).toHaveLength(2)
  })

  it('bounds backlog and reports overload instead of silently losing audio', async () => {
    const fetch = vi.fn(async (url: URL | string) => String(url).endsWith('/health')
      ? reply({ status: 'ready', model: 'small' }) : await new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetch)
    const { manager, statuses } = setup()
    manager.start('microphone')
    await vi.waitFor(() => expect(statuses.at(-1)?.state).toBe('streaming'))
    manager.push('microphone', audio(32_000), format)
    expect(statuses.at(-1)).toEqual({ source: 'microphone', provider: 'whisper', state: 'error' })
    expect(fetch.mock.calls.filter(([url]) => String(url).includes('/transcribe'))).toHaveLength(1)
    await manager.stop('microphone')
  })

  it('rejects a wrong loaded model, malformed PCM and remote endpoints without raw errors', async () => {
    const fetch = vi.fn(async () => reply({ status: 'ready', model: 'large-v3' }))
    vi.stubGlobal('fetch', fetch)
    const wrong = setup()
    wrong.manager.start('microphone')
    await vi.waitFor(() => expect(wrong.statuses.at(-1)?.state).toBe('error'))
    const remote = setup('https://example.com')
    remote.manager.start('system')
    await vi.waitFor(() => expect(remote.statuses.at(-1)?.state).toBe('error'))
    expect(fetch).toHaveBeenCalledTimes(1)
    const malformed = setup()
    malformed.manager.start('microphone')
    malformed.manager.push('microphone', new Uint8Array(3), format)
    expect(malformed.statuses.at(-1)).toEqual({ source: 'microphone', provider: 'whisper', state: 'error' })
  })

  it('bounds stop waiting and ignores results that arrive after a restart', async () => {
    vi.useFakeTimers()
    let finish: (value: Response) => void = () => {}
    const fetch = vi.fn(async (url: URL | string) => String(url).endsWith('/health')
      ? reply({ status: 'ready', model: 'small' }) : await new Promise<Response>((resolve) => { finish = resolve }))
    vi.stubGlobal('fetch', fetch)
    const { manager, transcripts, statuses } = setup()
    manager.start('microphone')
    await vi.advanceTimersByTimeAsync(0)
    manager.push('microphone', audio(300), format)
    const stopping = manager.stop('microphone')
    await vi.advanceTimersByTimeAsync(20_001)
    await stopping
    expect(statuses.at(-1)?.state).toBe('error')
    manager.start('microphone')
    finish(reply({ text: 'Stale text' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(transcripts).toHaveLength(0)
    await manager.stop('microphone')
  })
})
