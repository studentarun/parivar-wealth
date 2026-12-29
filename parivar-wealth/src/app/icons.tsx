import { ASSET_TYPES, type AssetType } from '../core/assets'

export const Icon = ({ d, className = 'h-5 w-5' }: { d: string; className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
)

export const I = {
  home: 'M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z',
  holdings: 'M4 19V9m6 10V5m6 14v-7m4 7H2',
  wealth: 'M3 21h18M5 21V10l7-5 7 5v11M9 21v-6h6v6',
  plus: 'M12 5v14M5 12h14',
  shield: 'M9 12l2 2 4-4M12 3l7 3v5c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6z',
  more: 'M4 12a1 1 0 102 0 1 1 0 10-2 0M11 12a1 1 0 102 0 1 1 0 10-2 0M18 12a1 1 0 102 0 1 1 0 10-2 0',
  repeat: 'M17 2l4 4-4 4M3 11V9a3 3 0 013-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 01-3 3H3',
  trend: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  target: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 16a4 4 0 100-8 4 4 0 000 8zM12 12h.01',
  history: 'M3 12a9 9 0 103-6.7L3 8M3 3v5h5M12 7v5l3 2',
  upload: 'M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3',
  backup: 'M12 4v12M7 11l5 5 5-5M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3',
  people: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21v-1a6 6 0 0112 0v1M16 3.5a4 4 0 010 7M18 14.5a6 6 0 014 5.5v1',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  coin: 'M12 21a9 9 0 100-18 9 9 0 000 18zM8.5 8h7M8.5 11h7M9 8c5 0 5 6 0 6l5 4',
  rules: 'M6 2h9l5 5v15H6zM14 2v6h6M9 13h6M9 17h6',
  key: 'M8 19a5 5 0 100-10 5 5 0 000 10zM11.5 10.5L20 2M16 6l3 3',
  clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2',
  chevron: 'M9 6l6 6-6 6',
  back: 'M15 6l-6 6 6 6',
}

export const AssetIcon = ({ type, className = 'h-5 w-5 text-teal-700' }: { type: AssetType; className?: string }) => <Icon d={ASSET_TYPES.find((t) => t.v === type)!.icon} className={className} />
