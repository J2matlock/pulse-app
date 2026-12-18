import toast from 'react-hot-toast'
import { friendlyError } from '../utils/friendlyError'
import { IPC } from '../../shared/ipc-channels'
import { rlog } from '../utils/rendererLogger'
import { type SideEffect } from './undoStore'
import { pushContactUndo } from './contactsUndo'
import { storeInvoke } from '../utils/safeInvoke'
import { wordNow } from '../utils/vocab'
import { pulseEvents } from '../events'
import type { ContactsStore, ContactActivitySliceState } from './contactsTypes'


type SetState = (partial: Partial<ContactsStore> | ((s: ContactsStore) => Partial<ContactsStore>)) => void
type GetState = () => ContactsStore

function historyError(err: unknown): false {
  toast.error(friendlyError(err instanceof Error ? err.message : '', "We couldn't save that history entry — try again"))
  return false
}

export const createContactActivitySlice = (set: SetState, get: GetState): ContactActivitySliceState => {
  const refresh = async (providerId: number) => {
    if (get().selectedProviderId === providerId) await get().loadInteractions(providerId)
  }

  // Restoring by token keeps the original id and timestamp. Later edits can
  // still be replayed after the add itself has been undone and redone.
  function historyStep(id: number, providerId: number, token?: string) {
    const remove = async () => {
      token = (await storeInvoke(IPC.CONTACTS_DELETE_INTERACTION, id)).token
      await refresh(providerId)
    }
    const restore = async () => {
      if (!token) throw new Error("That entry can't be brought back any more.")
      await storeInvoke(IPC.CONTACTS_RESTORE, token)
      await refresh(providerId)
    }
    if (token) pushContactUndo('Deleted interaction log', 'trash', restore, remove, { toast: true })
    else pushContactUndo('Added interaction log', 'plus', remove, restore)
  }

  return {
    interactions: [],
    clientLinks: [],

    loadInteractions: async (providerId) => {
      const selected = get().selectedProviderId
      if (selected !== null && selected !== providerId) return
      try {
        const data = await storeInvoke(IPC.CONTACTS_GET_INTERACTIONS, providerId)
        if (get().selectedProviderId === selected) set({ interactions: data })
      } catch (err) { rlog.error('contactsStore', 'loadInteractions failed', err) }
    },

    addInteraction: async (providerId, contactType, content) => {
      try {
        const created = await storeInvoke(IPC.CONTACTS_ADD_INTERACTION, providerId, contactType, content)
        historyStep(created.id, providerId)
        await refresh(providerId)
        return true
      } catch (err) { return historyError(err) }
    },

    updateInteraction: async (id, data) => {
      const prev = get().interactions.find(i => i.id === id)
      try {
        await storeInvoke(IPC.CONTACTS_UPDATE_INTERACTION, id, data)
      } catch (err) { return historyError(err) }
      if (prev) {
        const apply = async (values: typeof data) => {
          await storeInvoke(IPC.CONTACTS_UPDATE_INTERACTION, id, values)
          await refresh(prev.provider_id)
        }
        pushContactUndo('Updated interaction log', 'edit',
          () => apply({ content: prev.content, contact_type: prev.contact_type }),
          () => apply(data))
        await refresh(prev.provider_id)
      }
      return true
    },

    deleteInteraction: async (id) => {
      const interaction = get().interactions.find(i => i.id === id)
      if (!interaction) return
      try {
        const { token } = await storeInvoke(IPC.CONTACTS_DELETE_INTERACTION, id)
        historyStep(id, interaction.provider_id, token)
        await refresh(interaction.provider_id)
      } catch (err) { historyError(err) }
    },

    loadClientLinks: async (params) => {
      const selected = get().selectedProviderId
      if (selected !== null && params.providerId != null && params.providerId !== selected) return
      try {
        const data = await storeInvoke(IPC.CONTACTS_GET_CLIENT_LINKS, params)
        if (get().selectedProviderId === selected) set({ clientLinks: data })
      } catch (err) { rlog.error('contactsStore', 'loadClientLinks failed', err) }
    },

    linkClient: async (providerId, rowId, gridId, notes) => {
      try {
        const linkData = await storeInvoke(IPC.CONTACTS_LINK_CLIENT, providerId, rowId, gridId, notes)
        await get().loadClientLinks({ providerId })
        let currentLinkId = linkData.id
        const sysLogId = linkData.sysLogId
        const sideEffects: SideEffect[] | undefined = sysLogId ? [{ type: 'void_case_log', caseLogId: sysLogId }] : undefined
        const providerName = get().providers.find(p => p.id === providerId)?.name
        pushContactUndo(
          providerName ? `Linked "${providerName}" to ${wordNow('record')}` : `Linked ${wordNow('contact', {}, null)} to ${wordNow('record')}`, 'link',
          async () => {
            await storeInvoke(IPC.CONTACTS_UNLINK_CLIENT, currentLinkId, true)
            await get().loadClientLinks({ providerId })
            pulseEvents.emit('linkedproviders:changed', { rowId })
          },
          async () => {
            const r = await storeInvoke(IPC.CONTACTS_LINK_CLIENT, providerId, rowId, gridId, notes, true)
            currentLinkId = r.id
            await get().loadClientLinks({ providerId: providerId })
            pulseEvents.emit('linkedproviders:changed', { rowId })
          },
          { sideEffects },
        )
      } catch (err) {
        rlog.error('contactsStore', 'linkClient failed', err)
        await get().loadClientLinks({ providerId })
        // The picker stays open and says it didn't work
        throw err
      }
    },

    unlinkClient: async (linkId) => {
      const link = get().clientLinks.find(l => l.id === linkId)
      try {
        const unlinkData = await storeInvoke(IPC.CONTACTS_UNLINK_CLIENT, linkId)
        const providerId = get().selectedProviderId
        if (providerId) await get().loadClientLinks({ providerId })
        if (link) {
          const sysLogId = unlinkData.sysLogId
          const sideEffects: SideEffect[] | undefined = sysLogId ? [{ type: 'void_case_log', caseLogId: sysLogId }] : undefined
          const providerName = get().providers.find(p => p.id === link.provider_id)?.name
          let restoredLinkId: number | null = null
          pushContactUndo(
            providerName ? `Unlinked "${providerName}" from ${wordNow('record')}` : `Unlinked ${wordNow('contact', {}, null)} from ${wordNow('record')}`, 'unlink',
            async () => {
              const r = await storeInvoke(IPC.CONTACTS_LINK_CLIENT, link.provider_id, link.row_id, link.grid_id, link.notes ?? undefined, true)
              restoredLinkId = r.id
              await get().loadClientLinks({ providerId: link.provider_id })
              pulseEvents.emit('linkedproviders:changed', { rowId: link.row_id })
            },
            async () => {
              if (restoredLinkId !== null) {
                await storeInvoke(IPC.CONTACTS_UNLINK_CLIENT, restoredLinkId, true)
                await get().loadClientLinks({ providerId: link.provider_id })
                pulseEvents.emit('linkedproviders:changed', { rowId: link.row_id })
                restoredLinkId = null
              }
            },
            { sideEffects },
          )
        }
      } catch (err) {
        rlog.error('contactsStore', 'unlinkClient failed', err)
        const providerId = get().selectedProviderId
        if (providerId) await get().loadClientLinks({ providerId })
      }
    },
  }
}
