import type { ReactNode } from 'react'
import {
  siAirtable,
  siCalendly,
  siGmail,
  siGooglecalendar,
  siGoogledrive,
  siGooglemeet,
  siHubspot,
  siMailchimp,
  siMailgun,
  siNotion,
  siPaypal,
  siResend,
  siShopify,
  siStripe,
  siWhatsapp,
  siZendesk,
  type SimpleIcon,
} from 'simple-icons'
import { cn } from '#/utils/id'
import { Icon } from '#/components/ui/Icon'

/** Single-colour marks from simple-icons, drawn in the brand colour on a white tile (dark marks stay readable in both themes). */
const SIMPLE: Record<string, { icon: SimpleIcon; tile?: string; fg?: string }> = {
  gmail: { icon: siGmail },
  google_calendar: { icon: siGooglecalendar },
  google_meet: { icon: siGooglemeet },
  google_drive: { icon: siGoogledrive },
  whatsapp: { icon: siWhatsapp },
  stripe: { icon: siStripe },
  paypal: { icon: siPaypal },
  zendesk: { icon: siZendesk },
  notion: { icon: siNotion },
  hubspot: { icon: siHubspot },
  calendly: { icon: siCalendly },
  mailchimp: { icon: siMailchimp, tile: '#FFE01B', fg: '#000000' },
  mailgun: { icon: siMailgun },
  resend: { icon: siResend },
  airtable: { icon: siAirtable },
  shopify: { icon: siShopify },
}

/** Official multi-colour marks that simple-icons does not ship. */
const INLINE: Record<string, { viewBox: string; tile?: string; body: ReactNode }> = {
  slack: {
    viewBox: '0 0 256 256',
    body: (
      <>
        <path fill="#E01E5A" d="M53.841 161.32c0 14.832-11.987 26.82-26.819 26.82S.203 176.152.203 161.32c0-14.831 11.987-26.818 26.82-26.818H53.84zm13.41 0c0-14.831 11.987-26.818 26.819-26.818s26.819 11.987 26.819 26.819v67.047c0 14.832-11.987 26.82-26.82 26.82c-14.83 0-26.818-11.988-26.818-26.82z" />
        <path fill="#36C5F0" d="M94.07 53.638c-14.832 0-26.82-11.987-26.82-26.819S79.239 0 94.07 0s26.819 11.987 26.819 26.819v26.82zm0 13.613c14.832 0 26.819 11.987 26.819 26.819s-11.987 26.819-26.82 26.819H26.82C11.987 120.889 0 108.902 0 94.069c0-14.83 11.987-26.818 26.819-26.818z" />
        <path fill="#2EB67D" d="M201.55 94.07c0-14.832 11.987-26.82 26.818-26.82s26.82 11.988 26.82 26.82s-11.988 26.819-26.82 26.819H201.55zm-13.41 0c0 14.832-11.988 26.819-26.82 26.819c-14.831 0-26.818-11.987-26.818-26.82V26.82C134.502 11.987 146.489 0 161.32 0s26.819 11.987 26.819 26.819z" />
        <path fill="#ECB22E" d="M161.32 201.55c14.832 0 26.82 11.987 26.82 26.818s-11.988 26.82-26.82 26.82c-14.831 0-26.818-11.988-26.818-26.82V201.55zm0-13.41c-14.831 0-26.818-11.988-26.818-26.82c0-14.831 11.987-26.818 26.819-26.818h67.25c14.832 0 26.82 11.987 26.82 26.819s-11.988 26.819-26.82 26.819z" />
      </>
    ),
  },
  sendgrid: {
    viewBox: '0 0 256 256',
    body: (
      <>
        <path fill="#9DD6E3" d="M256 0v170.667h-85.333v85.33H.002v-85.331H0V85.332h85.333V0z" />
        <path fill="#3F72AB" d="M.002 255.996h85.333v-85.333H.002z" />
        <path fill="#00A9D1" d="M170.667 170.667H256V85.331h-85.333zM85.333 85.333h85.334V0H85.333z" />
        <path fill="#2191C4" d="M85.333 170.665h85.334V85.331H85.333z" />
        <path fill="#3F72AB" d="M170.667 85.333H256V0h-85.333z" />
      </>
    ),
  },
  postmark: {
    viewBox: '0 0 30 30',
    tile: '#FFDE00',
    body: <path fill="#000" d="M8.703 21.38h.935c.48 0 .784-.31.784-.8V9.629c0-.49-.303-.8-.784-.8h-.935V6.4h6.775C19.118 6.4 22 8.286 22 11.876c0 3.616-2.882 5.501-6.522 5.501h-2.326v3.203c0 .49.304.8.81.8h1.895v2.454H8.703zm6.573-6.534c2.401 0 3.792-1.033 3.792-2.918c0-1.938-1.39-2.919-3.792-2.919h-2.124v5.863h2.124z" />,
  },
  zoom: {
    viewBox: '40 40 176 176',
    tile: '#0B5CFF',
    body: <path fill="#fff" d="M204.032 207.872H75.008c-8.448 0-16.64-4.608-20.48-12.032c-4.608-8.704-2.816-19.2 4.096-26.112l89.856-89.856H83.968c-17.664 0-32-14.336-32-32h118.784c8.448 0 16.64 4.608 20.48 12.032c4.608 8.704 2.816 19.2-4.096 26.112l-89.6 90.112h74.496c17.664 0 32 14.08 32 31.744" />,
  },
  zapier: {
    viewBox: '0 0 256 256',
    body: <path fill="#FF4A00" d="M128.08 0c7.231.013 14.343.624 21.256 1.78V76.3l52.831-52.696a128.425 128.425 0 0 1 16.34 13.789a128.468 128.468 0 0 1 13.84 16.312L179.513 106.4h74.715A127.58 127.58 0 0 1 256 127.587v.173c0 7.226-.613 14.306-1.772 21.2H179.5l52.847 52.682a129.615 129.615 0 0 1-13.824 16.312h-.015a128.254 128.254 0 0 1-16.326 13.789l-52.846-52.696v74.52a130.321 130.321 0 0 1-21.243 1.781h-.186a130.26 130.26 0 0 1-21.23-1.78v-74.52l-52.831 52.695a128.401 128.401 0 0 1-30.18-30.1L76.5 148.96H1.785A126.984 126.984 0 0 1 0 127.72v-.371c.012-1.875.135-4.166.311-6.536l.055-.713c.522-6.671 1.419-13.7 1.419-13.7H76.5L23.666 53.705a126.265 126.265 0 0 1 13.81-16.286l.026-.026a127.746 127.746 0 0 1 16.344-13.789L106.677 76.3V1.78A130.278 130.278 0 0 1 127.933 0h.147Zm-.013 95.76h-.122a76.718 76.718 0 0 0-27.034 4.902a76.662 76.662 0 0 0-4.915 26.952v.12a76.383 76.383 0 0 0 4.927 26.951a76.608 76.608 0 0 0 27.022 4.902h.122c9.51 0 18.617-1.74 27.022-4.902a76.146 76.146 0 0 0 4.915-26.952v-.12c0-9.484-1.747-18.57-4.915-26.951a76.614 76.614 0 0 0-27.022-4.902Z" />,
  },
  whop: {
    viewBox: '0 -93.4 383.2 383.2',
    body: <path fill="#FF6143" d="M60.9 0C35.7 0 18.4 11.1 5.2 23.5c0 0-5.3 5-5.2 5.2l55.2 55.2l55.2-55.2C99.9 14.3 80.2 0 60.9 0m136.3 0c-25.2 0-42.5 11.1-55.7 23.5c0 0-4.8 4.9-5.1 5.2L68.2 96.9l55.1 55.1L246.6 28.7C236.1 14.3 216.5 0 197.2 0m136.6 0c-25.2 0-42.5 11.1-55.7 23.5c0 0-5 4.9-5.2 5.2L136.4 165.2l14.4 14.4c22.3 22.3 58.9 22.3 81.3 0L383 28.7h.2C372.8 14.3 353.1 0 333.8 0" />,
  },
}

export const hasBrandLogo = (brand?: string) => !!brand && (brand in SIMPLE || brand in INLINE)

/** A brand's logo on a rounded tile. Falls back to the connector's UI icon when the brand has no logo. */
export function BrandLogo({ brand, fallbackIcon = 'Plug', size = 40, className }: { brand?: string; fallbackIcon?: string; size?: number; className?: string }) {
  const glyph = Math.round(size * 0.55)
  const simple = brand ? SIMPLE[brand] : undefined
  const inline = brand ? INLINE[brand] : undefined
  const tile = simple?.tile ?? inline?.tile ?? '#FFFFFF'
  return (
    <span
      className={cn('flex shrink-0 items-center justify-center rounded-lg ring-1 ring-black/10', className)}
      style={{ width: size, height: size, background: simple || inline ? tile : 'var(--subtle)' }}
      aria-hidden
    >
      {simple ? (
        <svg viewBox="0 0 24 24" width={glyph} height={glyph} fill={simple.fg ?? `#${simple.icon.hex}`}>
          <path d={simple.icon.path} />
        </svg>
      ) : inline ? (
        <svg viewBox={inline.viewBox} width={glyph} height={glyph}>
          {inline.body}
        </svg>
      ) : (
        <Icon name={fallbackIcon} size={Math.round(size * 0.45)} className="text-muted" />
      )}
    </span>
  )
}
