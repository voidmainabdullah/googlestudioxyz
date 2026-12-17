import { BarChart3, Bot, Check, Clock, Globe, HardDrive, Headphones, Heart, Infinity as InfinityIcon, Layers, Lock, Rocket, Shield, Sparkles, Star, Users, Wand2, Zap, type LucideIcon } from 'lucide-react'

const MAP: Record<string, LucideIcon> = { Check, Sparkles, HardDrive, Wand2, Bot, Zap, Shield, Headphones, Infinity: InfinityIcon, Star, Lock, BarChart3, Rocket, Globe, Layers, Users, Clock, Heart }

export function PricingIconView({ name, size = 16, className }: { name?: string; size?: number; className?: string }) {
  const C = (name && MAP[name]) || Check
  return <C size={size} className={className} aria-hidden />
}
