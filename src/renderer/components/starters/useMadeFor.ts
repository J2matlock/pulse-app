/**
 * Who this workspace's template file was made for ("Made for …" on the file),
 * kept in the encrypted database when the file was applied. A name on the
 * file, nothing more; shown as plain text in Settings.
 */
import { useEffect, useState } from 'react'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import { pulseEvents } from '../../events'
import { parseDbTimestamp } from '../../../shared/dates'
import type { TemplateSourceInfo } from '../../../shared/starters/update'

export function useMadeFor(): string | null {
  const [madeFor, setMadeFor] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const load = () => void safeInvoke(IPC.STARTER_MADE_FOR).then(r => { if (live && r.ok) setMadeFor(typeof r.data === 'string' && r.data ? r.data : null) }).catch(() => { /* stays as it was */ })
    load()
    const off = pulseEvents.on('template:applied', load)
    return () => { live = false; off() }
  }, [])
  return madeFor
}

export function useTemplateTerms(): string | null {
  const [terms, setTerms] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const load = () => void safeInvoke(IPC.STARTER_TERMS).then(r => { if (live && r.ok) setTerms(typeof r.data === 'string' && r.data ? r.data : null) }).catch(() => { /* stays as it was */ })
    load()
    const off = pulseEvents.on('template:applied', load)
    return () => { live = false; off() }
  }, [])
  return terms
}

/**
 * The template files this workspace was set up from, with the version it's
 * at and when it was last updated from one (6c), for Settings.
 */
export function useTemplateSources(): TemplateSourceInfo[] {
  const [sources, setSources] = useState<TemplateSourceInfo[]>([])
  useEffect(() => {
    let live = true
    const load = () => void safeInvoke(IPC.STARTER_SOURCES).then(r => { if (live && r.ok && Array.isArray(r.data)) setSources(r.data) }).catch(() => { /* stays as it was */ })
    load()
    const off = pulseEvents.on('template:applied', load)
    return () => { live = false; off() }
  }, [])
  return sources
}

/** "Set up from “Kites”, version 3, last updated on 27 Nov 2026" */
export function describeSource(s: TemplateSourceInfo): string {
  const version = s.version !== null ? `, version ${s.version}` : ''
  const updated = s.updatedAt ? `, last updated on ${parseDbTimestamp(s.updatedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : ''
  return `Set up from “${s.name}”${version}${updated}`
}
