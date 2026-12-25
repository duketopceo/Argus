import { describe, expect, it } from 'vitest'
import { browserOpenCommand } from '../../src/onboarding/prompt.js'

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
