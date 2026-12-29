// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, cleanup } from '@testing-library/react'
import React from 'react'
import { selectedCombinedRange, selectedTranscriptRange, TranscriptWorkspace } from '../../../src/renderer/src/features/transcript/TranscriptWorkspace'
import { copy } from '../../../src/renderer/src/lib/i18n'

class ResizeObserverMock { observe(): void {} unobserve(): void {} disconnect(): void {} }
Object.defineProperty(window, 'ResizeObserver', { writable: true, value: ResizeObserverMock })
Object.defineProperty(HTMLElement.prototype, 'scrollTo', { writable: true, value: vi.fn() })

function select(element: HTMLElement, from: number, to: number): Selection {
  const range = document.createRange()
  range.setStart(element.firstChild!, from)
  range.setEnd(element.firstChild!, to)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

describe('transcript passage selection', () => {
  it('uses the exact repeated phrase and its word position in a channel', () => {
    const element = document.createElement('p')
    element.textContent = 'Docker runs. Docker runs containers.'
    document.body.append(element)
    const transcript = { source: 'microphone' as const, finalText: element.textContent, interimText: '' }
    const result = selectedTranscriptRange(element, transcript, select(element, 13, 36))
    expect(result).toMatchObject({ selectedText: 'Docker runs containers.', wordIndex: 2, startOffset: 13 })
    element.remove()
  })

  it('ignores a partial or interim-only range', () => {
    const element = document.createElement('p')
    element.textContent = 'Ready now'
    document.body.append(element)
    expect(selectedTranscriptRange(element, { source: 'system', finalText: 'Ready', interimText: ' now' }, select(element, 0, 9))).toBeNull()
    expect(selectedTranscriptRange(element, { source: 'system', finalText: 'Ready now', interimText: '' }, select(element, 0, 5))).toBeNull()
    element.remove()
  })

  it('accepts a contiguous passage in the combined transcript', () => {
    const element = document.createElement('p')
    element.textContent = 'Hello there'
    document.body.append(element)
    const map: Array<{ source: 'microphone' | 'system'; sourceOffset: number }> = Array.from({ length: 11 }, (_, sourceOffset) => ({ source: 'system', sourceOffset }))
    const transcript = { microphone: { source: 'microphone' as const, finalText: '', interimText: '' }, system: { source: 'system' as const, finalText: 'Hello there', interimText: '' } }
    expect(selectedCombinedRange(element, select(element, 0, 11), map, transcript)?.selectedText).toBe('Hello there')
    map[6] = { source: 'microphone', sourceOffset: 0 }
    expect(selectedCombinedRange(element, window.getSelection(), map, transcript)).toBeNull()
    element.remove()
  })

  it('keeps a dragged phrase selected when the following click lands on a word', () => {
    const onWordSelect = vi.fn()
    const transcripts = { microphone: { source: 'microphone' as const, finalText: 'Docker runs containers.', interimText: '' }, system: { source: 'system' as const, finalText: '', interimText: '' } }
    render(<TranscriptWorkspace channelEnabled={{ microphone: true, system: false }} mode="separate" meters={[{ source: 'microphone', state: 'idle', level: 0 }, { source: 'system', state: 'idle', level: 0 }]} transcripts={transcripts} timeline={[]} interimSequences={{ microphone: null, system: null }} onToggleChannel={async () => {}} selectedWord={null} onWordSelect={onWordSelect} emptyLabel="" copy={copy.English} />)
    const word = screen.getByRole('button', { name: 'Docker' })
    const paragraph = word.closest('p')!
    const first = word.firstChild!
    const last = screen.getByRole('button', { name: 'containers' }).firstChild!
    const range = document.createRange()
    range.setStart(first, 0)
    range.setEnd(last, 10)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    fireEvent.mouseUp(paragraph)
    expect(onWordSelect).toHaveBeenCalledWith(expect.objectContaining({ selectedText: 'Docker runs containers' }))
    selection.removeAllRanges()
    fireEvent.click(word)
    expect(onWordSelect).toHaveBeenCalledTimes(1)
    cleanup()
  })
})
