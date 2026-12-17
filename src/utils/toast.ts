import { useUiStore, type ConfirmOptions, type PromptOptions } from '#/stores/uiStore'

export const toast = {
  success: (title: string, message?: string) => useUiStore.getState().pushToast({ kind: 'success', title, message }),
  error: (title: string, message?: string) => useUiStore.getState().pushToast({ kind: 'error', title, message }),
  info: (title: string, message?: string) => useUiStore.getState().pushToast({ kind: 'info', title, message }),
  warning: (title: string, message?: string) => useUiStore.getState().pushToast({ kind: 'warning', title, message }),
}

/** The app's confirm dialog (window.confirm is never used). Resolves true on the confirm button, false on cancel / Escape. */
export function confirmDialog(o: ConfirmOptions): Promise<boolean> {
  return useUiStore.getState().askConfirm(o)
}

/** The app's alert: a message with one OK button (window.alert is never used). */
export function alertDialog(o: Omit<ConfirmOptions, 'hideCancel'>): Promise<boolean> {
  return useUiStore.getState().askConfirm({ confirmLabel: 'OK', ...o, hideCancel: true })
}

/** The app's prompt: a typed answer (window.prompt is never used). Resolves to the text, or null on cancel / Escape. */
export function promptDialog(o: PromptOptions): Promise<string | null> {
  return useUiStore.getState().askPrompt(o)
}
