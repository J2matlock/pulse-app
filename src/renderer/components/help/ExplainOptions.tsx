/**
 * The "?" on a screen with choices: opens the help window at the
 * explanation of every choice on that screen.
 */
import React from 'react'
import { HelpCircle } from 'lucide-react'
import { useHelpStore } from '../../stores/helpStore'
import { SecondaryButton } from '../ui/Button'

export function ExplainOptions({ topic, className }: { topic: string; className?: string }): React.ReactElement {
  return (
    <SecondaryButton
      size="compact"
      className={className}
      icon={<HelpCircle className="w-4 h-4" />}
      data-explain-options={topic}
      onClick={() => useHelpStore.getState().openTopic(topic, 'options')}
    >
      Explain these options
    </SecondaryButton>
  )
}
