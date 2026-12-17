/** Which built-in viewer can show a file. Pure. */
export type ViewerKind = 'pdf' | 'image' | 'docx' | 'sheet' | 'text' | 'none'

const ext = (name: string) => (name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '')

export function viewerKind(name: string, mime = ''): ViewerKind {
  const e = ext(name)
  const m = mime.toLowerCase()
  if (e === 'pdf' || m === 'application/pdf') return 'pdf'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'].includes(e) || m.startsWith('image/')) return 'image'
  if (e === 'docx' || m === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx'
  if (['xlsx', 'xls', 'xlsm', 'ods', 'csv', 'tsv'].includes(e) || m.includes('spreadsheet') || m === 'text/csv') return 'sheet'
  if (['txt', 'md', 'json', 'xml', 'log', 'html', 'htm', 'yml', 'yaml', 'ini', 'js', 'ts', 'css'].includes(e) || m.startsWith('text/') || m === 'application/json') return 'text'
  return 'none'
}

export const KIND_ICON: Record<ViewerKind, string> = { pdf: 'FileText', image: 'Image', docx: 'FileText', sheet: 'FileSpreadsheet', text: 'AlignLeft', none: 'Paperclip' }
export const KIND_COLOR: Record<ViewerKind, string> = { pdf: '#ef4444', image: '#8b5cf6', docx: '#3b82f6', sheet: '#22c55e', text: '#64748b', none: '#9aa0a6' }
export const KIND_LABEL: Record<ViewerKind, string> = { pdf: 'PDF', image: 'Image', docx: 'Word', sheet: 'Spreadsheet', text: 'Text', none: 'Other' }
