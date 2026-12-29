import { useApp } from '../../app/state'
import { ASSET_TYPES } from '../../core/assets'

/** Makes the Excel workbook: everything, or a blank one to fill in. */
export function useExport() {
  const { db, d } = useApp()
  return async (what: 'all' | 'blank'): Promise<ArrayBuffer> => {
    const { buildWorkbook } = await import('../../data/exportExcel')
    const names = db.holders.map((h) => h.name)
    if (what === 'blank') return buildWorkbook(null, names.length ? names : ['Self'])
    const values = new Map(d.assets.map((x) => [x.a.id, x.v.value]))
    const funds = d.holdings.reduce((s, h) => s + h.value, 0)
    const kinds = ASSET_TYPES.filter((t) => t.v !== 'insurance').map((t) => [t.label, d.assets.filter((x) => x.a.type === t.v).reduce((s, x) => s + x.v.value, 0)] as [string, number])
    const summary: [string, number][] = [['Mutual funds and stocks', funds], ...kinds.filter((k) => k[1])]
    summary.push(['Net worth', summary.reduce((s, k) => s + k[1], 0)])
    return buildWorkbook({ db, summary, values, today: d.today }, names)
  }
}
