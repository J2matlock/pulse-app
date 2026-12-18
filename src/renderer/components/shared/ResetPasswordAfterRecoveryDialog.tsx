import React, { useState } from 'react'
import { Eye, EyeOff, KeyRound } from 'lucide-react'
import toast from 'react-hot-toast'
import { IPC } from '../../../shared/ipc-channels'
import { safeInvoke } from '../../utils/safeInvoke'
import { friendlyError } from '../../utils/friendlyError'
import { Dialog } from '../ui/Dialog'
import { PrimaryButton } from '../ui/Button'
import { PasswordStrength } from './PasswordStrength'
import { FieldError, fieldErrorProps } from './FieldError'
import { checkNewPassword, checkPasswordHint, MIN_PASSWORD_LENGTH } from '../../../shared/passwordPolicy'

interface ResetPasswordAfterRecoveryDialogProps {
  open: boolean
  onComplete: () => void
}

export function ResetPasswordAfterRecoveryDialog({ open, onComplete }: ResetPasswordAfterRecoveryDialogProps): React.ReactElement | null {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [hint, setHint] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const passwordsMatch = password === confirm
  const confirmMismatch = confirm.length > 0 && !passwordsMatch && 'Passwords do not match'
  const isValid = checkNewPassword(password).ok && passwordsMatch

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!isValid || isSubmitting) return
    const hintProblem = checkPasswordHint(password, hint)
    if (hintProblem) { setError(hintProblem); return }

    setIsSubmitting(true)
    setError(null)
    try {
      const result = await safeInvoke(IPC.AUTH_RESET_PASSWORD_AFTER_RECOVERY, password, hint)
      if (result.ok) {
        toast.success('Password changed.')
        onComplete()
      } else {
        setError(friendlyError(result.error, "We couldn't change your password — try again"))
      }
    } catch {
      setError("We couldn't change your password — try again")
    } finally {
      setIsSubmitting(false)
    }
  }

  // Not dismissible: a new password has to be set before anything else
  return (
    <Dialog open={open} onClose={() => {}} dismissible={false} title="Set a new password" size="md"
      icon={<KeyRound className="w-6 h-6 text-blue-600" aria-hidden="true" />}
      description="You unlocked with your recovery key. You must set a new password before continuing."
      footer={
        <PrimaryButton type="submit" form="recovery-reset-form" className="w-full" disabled={!isValid || isSubmitting}>
          {isSubmitting ? 'Saving…' : 'Set new password'}
        </PrimaryButton>
      }>
        <form id="recovery-reset-form" onSubmit={handleSubmit} className="space-y-6">
          {error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400 font-medium">{error}</p>
          )}

          <div>
            <label htmlFor="recovery-reset-pw" className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-2">
              New password
            </label>
            <div className="relative">
              <input
                id="recovery-reset-pw"
                type={showPassword ? 'text' : 'password'}
                className="input pr-12 w-full"
                style={{ minHeight: 44 }}
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                aria-describedby="recovery-reset-strength"
                autoFocus
                autoComplete="new-password"
              />
              <button
                type="button"
                className="hit-44 absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                onClick={() => setShowPassword(v => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
              </button>
            </div>
            <PasswordStrength password={password} id="recovery-reset-strength" />
          </div>

          <div>
            <label htmlFor="recovery-reset-confirm" className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-2">
              Confirm password
            </label>
            <input
              id="recovery-reset-confirm"
              type={showPassword ? 'text' : 'password'}
              className="input w-full"
              style={{ minHeight: 44 }}
              value={confirm}
              onChange={e => setConfirm(e.target.value)}
              placeholder="Re-enter your password"
              autoComplete="new-password"
              {...fieldErrorProps('recovery-reset-confirm', confirmMismatch)}
            />
            <FieldError fieldId="recovery-reset-confirm" error={confirmMismatch} className="text-red-600 dark:text-red-400 text-sm mt-1" announce={false} />
          </div>

          <div>
            <label htmlFor="recovery-reset-hint" className="block text-base font-medium text-slate-700 dark:text-slate-300 mb-2">
              Password hint <span className="text-slate-500 dark:text-slate-400 font-normal">(optional)</span>
            </label>
            <input
              id="recovery-reset-hint"
              type="text"
              className="input w-full"
              style={{ minHeight: 44 }}
              value={hint}
              onChange={e => setHint(e.target.value)}
              placeholder="e.g. My cat's name"
              autoComplete="off"
            />
          </div>
        </form>
    </Dialog>
  )
}
