// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React, { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelsSettingsPanel } from '../../../src/renderer/src/features/settings/ModelsSettingsPanel'
import { SettingsDialog } from '../../../src/renderer/src/features/settings/SettingsDialog'
import { copy, type Copy } from '../../../src/renderer/src/lib/i18n'
import { PonyWhisperClientProvider } from '../../../src/renderer/src/platform/PonyWhisperProvider'
import { createBrowserClient } from '../../../src/renderer/src/platform/browser-client'
import { defaultSettings } from '../../../src/shared/defaults'
import type { AppSettings, ModelKind } from '../../../src/shared/contracts'

const localSettings: AppSettings = {
  ...defaultSettings,
  aimodels: {
    stt: { modelId: 'whisper.small', modeId: 'default' },
    base: { modelId: 'ollama.qwen3.5:4b-q4_K_M', modeId: 'default' }
  }
}

function localClient() {
  const client = createBrowserClient()
  vi.spyOn(client.models, 'list').mockImplementation(async (kind: ModelKind) => kind === 'stt'
    ? [{ id: 'whisper.small', label: 'small', provider: 'whisper', kind, local: true }]
    : [{ id: 'ollama.qwen3.5:4b-q4_K_M', label: 'qwen3.5:4b-q4_K_M', provider: 'ollama', kind, local: true }])
  return client
}

function Panel({ dictionary, settings }: { dictionary: Copy; settings: AppSettings }) {
  const [draft, setDraft] = useState(settings)
  return <ModelsSettingsPanel copy={dictionary} draft={draft} setDraft={setDraft} onKeys={vi.fn()} active />
}

describe('local model settings', () => {
  afterEach(cleanup)

  it.each(['Russian', 'English'] as const)('explains unavailable local services in %s without suggesting an internet or API-key fix', async (language) => {
    const client = localClient()
    vi.spyOn(client.models, 'check').mockResolvedValue({ state: 'local-offline' })
    const keysCheck = vi.spyOn(client.keys, 'check')
    const dictionary = copy[language]
    render(<PonyWhisperClientProvider client={client}><Panel dictionary={dictionary} settings={localSettings} /></PonyWhisperClientProvider>)

    expect(await screen.findAllByText(dictionary.modelCheckLocalOffline)).toHaveLength(2)
    expect(screen.getByText(dictionary.localWhisperSetup)).toBeTruthy()
    expect(screen.getByText(dictionary.localOllamaSetup)).toBeTruthy()
    expect(screen.queryByText(dictionary.modelCheckOffline)).toBeNull()
    expect(screen.queryByText(dictionary.modelCheckMissingKey)).toBeNull()
    expect((screen.getByLabelText(dictionary.settingsSttModel) as HTMLButtonElement).disabled).toBe(false)
    expect(keysCheck).not.toHaveBeenCalled()
  })

  it.each(['Russian', 'English'] as const)('selects and checks both local models without API keys in %s', async (language) => {
    const user = userEvent.setup({ document })
    const client = localClient()
    const check = vi.spyOn(client.models, 'check').mockResolvedValue({ state: 'available' })
    const keysList = vi.spyOn(client.keys, 'list')
    const dictionary = copy[language]
    render(<PonyWhisperClientProvider client={client}><SettingsDialog open onOpenChange={vi.fn()} copy={dictionary} settings={defaultSettings} themeMode="dark" onThemeModeChange={vi.fn()} /></PonyWhisperClientProvider>)
    await user.click(screen.getByRole('button', { name: dictionary.settingsModels }))

    for (const [label, provider, modelId] of [
      [dictionary.settingsSttModel, dictionary.localWhisperProvider, 'whisper.small'],
      [dictionary.settingsQaModel, dictionary.localOllamaProvider, 'ollama.qwen3.5:4b-q4_K_M']
    ]) {
      await user.click(await screen.findByLabelText(`${dictionary.settingsModelProvider} ${label}`))
      const option = await screen.findByText(provider)
      await waitFor(() => expect(getComputedStyle(option).pointerEvents).toBe('auto'))
      await user.click(option)
      await waitFor(() => expect(check).toHaveBeenCalledWith(label === dictionary.settingsSttModel ? 'stt' : 'base', modelId))
      await waitFor(() => expect((screen.getByLabelText(label) as HTMLButtonElement).disabled).toBe(false))
    }
    expect(keysList).not.toHaveBeenCalled()
    expect(screen.queryByText(dictionary.modelCheckMissingKey)).toBeNull()
  })

  it('defines local setup and failure copy in every supported interface language', () => {
    for (const dictionary of Object.values(copy)) {
      for (const key of ['localWhisperProvider', 'localOllamaProvider', 'localWhisperSetup', 'localOllamaSetup', 'modelCheckLocalOffline'] as const) {
        expect(dictionary[key].trim().length).toBeGreaterThan(0)
      }
    }
  })
})
