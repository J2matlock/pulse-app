import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { pulseEvents } from '../events'

/** The tour and "Show me" are the help box's guide now (stores/helpStore.ts) */
interface UseModalManagerReturn {
  /** "Here's your caseload" after a true first run (UX pass Q7) */
  firstLook: boolean
  setFirstLook: Dispatch<SetStateAction<boolean>>
  commandPaletteOpen: boolean
  setCommandPaletteOpen: Dispatch<SetStateAction<boolean>>
  shortcutsOpen: boolean
  setShortcutsOpen: Dispatch<SetStateAction<boolean>>
  whatsNewOpen: boolean
  setWhatsNewOpen: Dispatch<SetStateAction<boolean>>
  globalTaskOpen: boolean
  setGlobalTaskOpen: Dispatch<SetStateAction<boolean>>
}

export function useModalManager(): UseModalManagerReturn {
  const [firstLook, setFirstLook] = useState(false)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [whatsNewOpen, setWhatsNewOpen] = useState(false)
  const [globalTaskOpen, setGlobalTaskOpen] = useState(false)
  // Help, Settings → About, and the first unlock after an update open What's New
  useEffect(() => pulseEvents.on('whats-new:open', () => setWhatsNewOpen(true)), [])
  // App stays mounted while locked: without this they came back over the page after unlocking,
  // the task dialog empty (what was typed was gone anyway)
  useEffect(() => pulseEvents.on('app:locked', () => {
    setCommandPaletteOpen(false)
    setShortcutsOpen(false)
    setWhatsNewOpen(false)
    setGlobalTaskOpen(false)
  }), [])

  return {
    firstLook,
    setFirstLook,
    commandPaletteOpen,
    setCommandPaletteOpen,
    shortcutsOpen,
    setShortcutsOpen,
    whatsNewOpen,
    setWhatsNewOpen,
    globalTaskOpen,
    setGlobalTaskOpen,
  }
}
