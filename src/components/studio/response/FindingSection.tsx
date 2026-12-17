import { Lightbulb, SearchCheck } from 'lucide-react'

const List = ({ title, items, icon }: { title: string; items: string[]; icon: React.ReactNode }) => items.length === 0 ? null : (
  <section aria-label={title}>
    <h4 className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium">{icon}{title}</h4>
    <ul className="flex flex-col gap-1.5 text-[14px] leading-[22px]">{items.map((t, i) => <li key={i} className="flex gap-2"><span aria-hidden="true" className="text-muted">•</span><span className="min-w-0 text-pretty">{t}</span></li>)}</ul>
  </section>
)
export const FindingSection = ({ items, title = 'Key findings' }: { items: string[]; title?: string }) => <List title={title} items={items} icon={<SearchCheck size={14} aria-hidden="true" />} />
export const RecommendationSection = ({ items, title = 'Recommendations' }: { items: string[]; title?: string }) => <List title={title} items={items} icon={<Lightbulb size={14} aria-hidden="true" />} />
