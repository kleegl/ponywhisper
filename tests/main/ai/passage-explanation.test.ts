import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPassagePrompt, explainSelection } from '../../../src/main/ai/openai-responses'
import { defaultSettings } from '../../../src/shared/defaults'
import catalog from '../../../config/models.json'
import { SessionAnswerHistory } from '../../../src/main/ai/session-answer-history'

const settings = { ...defaultSettings, conversationLanguage: 'ru', aimodels: { ...defaultSettings.aimodels, base: { modelId: 'ollama.qwen3.5:4b-q4_K_M', modeId: 'default' } } }
afterEach(() => vi.unstubAllGlobals())

describe('selected passage explanation', () => {
  it('answers the selected question with nearby context and session memory', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: { content: 'Это контейнер.' }, done: true })))
    vi.stubGlobal('fetch', fetch)
    const answerHistory = new SessionAnswerHistory()
    answerHistory.add('Ранее говорили о Docker.')
    const selectedText = 'Что такое контейнер Docker?'
    const result = await explainSelection({ request: { source: 'system', anchor: 'Что', wordIndex: 2, transcriptText: `Привет всем. ${selectedText} Спасибо.`, selectedText }, settings, catalog, configDirectory: 'must-not-be-read', answerHistory })
    expect(result).toMatchObject({ anchor: selectedText, answer: 'Это контейнер.' })
    const prompt = JSON.parse(fetch.mock.calls[0][1].body).messages[0].content as string
    expect(prompt).toContain('answer it directly')
    expect(prompt).toContain(selectedText)
    expect(prompt).toContain('Ранее говорили о Docker.')
    expect(prompt).toContain('Russian')
    expect(answerHistory.recent(2)).toContain('Это контейнер.')
  })

  it('keeps the existing word prompt for a word click', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: { content: 'Изоляция.' }, done: true })))
    vi.stubGlobal('fetch', fetch)
    await explainSelection({ request: { source: 'system', anchor: 'Docker', wordIndex: 0, transcriptText: 'Docker помогает.' }, settings, catalog, configDirectory: 'must-not-be-read' })
    expect(JSON.parse(fetch.mock.calls[0][1].body).messages[0].content).toContain('selected the term')
  })

  it('limits passage output and rejects a mismatched selection', async () => {
    expect(createPassagePrompt('Почему?', 'Почему?', [], settings)).toContain('at most 2 concise sentence')
    await expect(explainSelection({ request: { source: 'system', anchor: 'Другой', wordIndex: 0, transcriptText: 'Привет мир', selectedText: 'Другой' }, settings, catalog, configDirectory: 'must-not-be-read' })).rejects.toMatchObject({ code: 'ai.selectionMissing' })
  })
})
