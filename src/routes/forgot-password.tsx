import { createFileRoute } from '@tanstack/react-router'
import { ForgotPasswordPage } from '#/pages/PasswordPages'

export const Route = createFileRoute('/forgot-password')({
  head: () => ({ meta: [{ title: 'Reset your password · Zedue' }] }),
  component: ForgotPasswordPage,
})
