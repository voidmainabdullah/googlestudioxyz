import { createFileRoute } from '@tanstack/react-router'
import { ResetPasswordPage } from '#/pages/PasswordPages'

export const Route = createFileRoute('/reset-password')({
  head: () => ({ meta: [{ title: 'Choose a new password · Zedue' }] }),
  component: ResetPasswordPage,
})
