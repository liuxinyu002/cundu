import { pen } from '@/lib/ink/pens'
import { defineRecipe } from '@/lib/ink/recipes'
import type { Pt } from '@/lib/ink/types'
import { RULER } from '@/lib/ink/shapes'

export type ScrollOrientation = 'vertical' | 'horizontal'

function along(o: ScrollOrientation, len: number, mid: number, inset: number): Pt[] {
  const end = inset + Math.max(1, len - 2 * inset)
  return o === 'vertical' ? [[mid, inset], [mid, end]] : [[inset, mid], [end, mid]]
}

// track 不画任何常驻线条（2026-11-24：原 rest 层 alpha 0.4 全高竖线在滚动时
// 与滑块一同浮现于正文右缘，视觉为「文章中出现的竖线」；DESIGN §6.2 与 P2
// 原生基准均为「滑块滚动时浮现」，原生 overlay 滚动条无轨道线）。槽位本身
// 已提供留白，滑块定位不需要轨道参考线。
export const scrollTrackRecipe = defineRecipe<{ orientation: ScrollOrientation }>({
  id: 'scroll-track',
  kind: 'track',
  layers: ['rest'],
  pad: 2,
  draw(ink) {
    ink.layer('rest', () => {})
  },
})

// 浅墨色滑块（DESIGN §6.2：滚动时浮现浅墨色滑块；alpha 0.45 对齐 P2 原生版
// 「3px、浅墨 45%」基线。原实现无 alpha = 近黑竖线，2026-11-24 操作者反馈）
const LEAD = pen('pencil', { W: 3.6, alpha: 0.45, dryAmt: 0.3, dryWl: 9, dens: 0.9, wob: { amp: 0.5, wl: 80, tr: 0.15 } })

export const scrollThumbRecipe = defineRecipe<{ orientation: ScrollOrientation }>({
  id: 'scroll-thumb',
  kind: 'thumb',
  layers: ['rest', 'hover'],
  pad: 1,
  draw(ink, { w, h }, { orientation }, ctx) {
    const vertical = orientation === 'vertical'
    const len = vertical ? h : w
    const mid = (vertical ? w : h) / 2
    ink.layer('rest', () => {
      ink.stroke(along(orientation, len, mid, 1), ctx.calm ? 'pencil.fine' : LEAD, { ...RULER, width: ctx.calm ? 1.5 : 1 })
    })
    if (!ctx.calm && len > 44) {
      ink.layer('rest', () => {
        for (const d of [-3.2, 3.2]) {
          const c = len / 2 + d
          const a: Pt = vertical ? [mid - 3.6, c] : [c, mid - 3.6]
          const b: Pt = vertical ? [mid + 3.6, c] : [c, mid + 3.6]
          ink.stroke([a, b], 'pencil.fine', { ...RULER, alpha: 0.85, simple: true })
        }
      })
    }
    ink.layer('hover', () => {
      ink.stroke(along(orientation, len, mid + 0.7, 2), pen('pencil', { W: 2, alpha: 0.7 }), RULER)
    })
  },
})
