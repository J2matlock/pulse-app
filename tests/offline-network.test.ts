import { beforeEach, describe, expect, it, vi } from 'vitest'

const network = vi.hoisted(() => ({
  fromPartition: vi.fn(),
  normalFetch: vi.fn(),
  outboundFetch: vi.fn(),
  systemProxy: vi.fn(),
  spellcheck: vi.fn(),
  dictionaries: vi.fn(),
  languages: vi.fn(),
}))
vi.mock('electron', () => ({
  net: { fetch: network.normalFetch },
  session: { fromPartition: network.fromPartition },
}))

const url = 'https://example.invalid/version'
function flags(...specified: string[]) {
  return {
    hasSwitch: (name: string) => specified.includes(name),
    appendSwitch: vi.fn(),
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  network.fromPartition.mockReturnValue({
    setSpellCheckerEnabled: network.spellcheck,
    setSpellCheckerDictionaryDownloadURL: network.dictionaries,
    setSpellCheckerLanguages: network.languages,
    setProxy: network.systemProxy,
    fetch: network.outboundFetch,
  })
  network.outboundFetch.mockResolvedValue(new Response('version'))
})

describe('network use is deferred until an approved request', () => {
  it('avoids startup discovery and uses a system-configured in-memory session only on demand', async () => {
    const { prepareOfflineStartup, fetchOnline } = await import('../src/main/offline-network')
    const command = flags()
    prepareOfflineStartup(command)
    expect(command.appendSwitch).toHaveBeenCalledWith('no-proxy-server')
    expect(network.fromPartition).not.toHaveBeenCalled()
    expect(network.systemProxy).not.toHaveBeenCalled()
    let ready = () => {}
    network.systemProxy.mockImplementationOnce(() => new Promise<void>(resolve => { ready = resolve }))
    const jobs = [fetchOnline(url, {}), fetchOnline(url, { method: 'POST' })]
    expect(network.systemProxy).toHaveBeenCalledWith({ mode: 'system' })
    expect(network.spellcheck).toHaveBeenCalledBefore(network.systemProxy)
    expect(network.outboundFetch).not.toHaveBeenCalled()
    ready()
    await Promise.all(jobs)
    expect(network.fromPartition).toHaveBeenCalledTimes(1)
    expect(network.fromPartition).toHaveBeenCalledWith('pulse-outbound', { cache: false })
    expect(network.systemProxy).toHaveBeenCalledTimes(1)
    expect(network.outboundFetch).toHaveBeenCalledWith(url, { method: 'POST', bypassCustomProtocolHandlers: true })
    expect(network.normalFetch).not.toHaveBeenCalled()
  })

  it('a failed proxy setup never falls back to a direct request and a later attempt can recover', async () => {
    const { prepareOfflineStartup, fetchOnline } = await import('../src/main/offline-network')
    prepareOfflineStartup(flags())
    network.systemProxy.mockRejectedValueOnce(new Error('unavailable'))
    await expect(fetchOnline(url, {})).rejects.toThrow('unavailable')
    expect(network.normalFetch).not.toHaveBeenCalled()
    expect(network.outboundFetch).not.toHaveBeenCalled()
    await fetchOnline(url, {})
    expect(network.systemProxy).toHaveBeenCalledTimes(2)
    expect(network.outboundFetch).toHaveBeenCalledTimes(1)
  })

  it('respects cancellation while the system proxy is being configured', async () => {
    const { prepareOfflineStartup, fetchOnline } = await import('../src/main/offline-network')
    prepareOfflineStartup(flags())
    const controller = new AbortController()
    const pending = fetchOnline(url, { signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(network.outboundFetch).not.toHaveBeenCalled()
  })

  it.each(['proxy-server', 'proxy-auto-detect', 'proxy-pac-url', 'proxy-bypass-list', 'no-proxy-server'])(
    'leaves an explicit --%s setting to Electron',
    async flag => {
      const { prepareOfflineStartup, fetchOnline } = await import('../src/main/offline-network')
      const command = flags(flag)
      prepareOfflineStartup(command)
      expect(command.appendSwitch).not.toHaveBeenCalled()
      await fetchOnline(url, {})
      expect(network.fromPartition).not.toHaveBeenCalled()
      expect(network.normalFetch).toHaveBeenCalledWith(url, { bypassCustomProtocolHandlers: true })
    })
})
