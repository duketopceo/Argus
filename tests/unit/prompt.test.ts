import { describe, expect, it } from 'vitest'
import { PassThrough } from 'node:stream'
import { browserOpenCommand, promptOnStreams } from '../../src/onboarding/prompt.js'

describe('browserOpenCommand', () => {
  const url = 'https://openrouter.ai/auth?callback_url=http%3A%2F%2F127.0.0.1%3A1&state=abc'

  it('opens urls directly without a Windows shell', () => {
    const win = browserOpenCommand(url, 'win32')
    expect(win).toEqual({ command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] })
    expect(win.args[1]).toContain('&state=abc')
  })

  it('uses the platform opener on macOS and Linux', () => {
    expect(browserOpenCommand(url, 'darwin')).toEqual({ command: 'open', args: [url] })
    expect(browserOpenCommand(url, 'linux')).toEqual({ command: 'xdg-open', args: [url] })
  })
})

describe('promptOnStreams', () => {
  function streams() {
    return { input: new PassThrough(), output: new PassThrough() }
  }

  it('resolves a normal answer and closes the interface', async () => {
    const { input, output } = streams()
    const answer = promptOnStreams(input, output, 'Store key? ')
    input.end('yes\n')
    await expect(answer).resolves.toBe('yes')
  })

  it('rejects EOF instead of hanging when stdin closes without an answer', async () => {
    const { input, output } = streams()
    const answer = promptOnStreams(input, output, 'Store key? ')
    input.end()
    await expect(answer).rejects.toThrow(/input closed before an answer was given/)
  })

  it('rejects with AbortError when the signal is already aborted', async () => {
    const { input, output } = streams()
    const controller = new AbortController()
    controller.abort()
    await expect(
      promptOnStreams(input, output, 'Store key? ', { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('rejects with AbortError when aborted while waiting', async () => {
    const { input, output } = streams()
    const controller = new AbortController()
    const answer = promptOnStreams(input, output, 'Store key? ', { signal: controller.signal })
    controller.abort()
    await expect(answer).rejects.toMatchObject({ name: 'AbortError' })
  })
})
