// (b) PANE — 패널 그리기. 그리는 동안은 읽기만 한다(캐시 복제본·세션 뷰·시계) — 영속/세션 쓰기 0(가드 마).
// 무엇을 어떻게 표시할지(숨김·레이아웃·불)는 view의 순수함수가 정하고, 여기는 그것을 줄로 옮길 뿐이다.
// 쓰기는 사람이 누른 키의 핸들러에서만 일어난다: 노드 줄 Enter → session.uiToggle, 답글 줄 Enter →
// session.uiDetailPress, 입력칸 Enter → thread.submitReply.
//
// 화면(위에서 아래로):
//   ① 트리  — 노드 한 줄씩. 펼친 노드 아래에 메모와 문답(답글마다 💬 한 줄 요약, 노드와 같은 가지 선으로. 답글의 답글은 그 가지 밑에).
//   ② 상세  — 답글 줄에서 Enter를 누르면 그 답글의 전문이 여기(입력칸 바로 위)에 패널 폭 그대로 펼쳐진다.
//             어느 답글을 펼쳤는지는 트리의 그 줄에 밑줄 + 깜빡이는 표식으로 보인다.
//             길면 쪽으로 나뉘고, 같은 줄에서 Enter를 또 누르면 다음 쪽 → 마지막 쪽 뒤에는 닫힌다.
//   ③ 입력칸 — 패널 바닥에 하나. 쓰는 글 길이만큼 키가 자란다.
//   · 줄 맨 왼쪽 한 칸이 그 줄의 버튼이다(↑↓로 옮겨 다닌다). 엔진이 포커스된 버튼을 반전시키므로
//     버튼을 한 칸짜리 빈 글자로 두어 줄 전체가 뒤집히지 않게 한다.
//   · 커서가 마지막으로 놓인 줄은 표식이 ▶️로 바뀐다 = 답글이 달릴 곳.
//   · 트리가 길면 커서 주변만 그리고 위아래 남은 수를 적는다. 줄은 전부 한 줄 높이(메모만 memoLines줄)라
//     커서 줄의 위·아래 이웃이 항상 그려진다 — 안 그려지면 ↑↓로 지나갈 수 없다.

import type { PtreeNode, PtreeReply } from '../types'
import { readCache, readConfig } from './lib/store'
import { readSession, readUi, uiToggle, uiInputRows, uiDetailPress } from './lib/session'
import { submitReply } from './lib/thread'
import * as view from './lib/view'

// 패널 id 'problem-tree'는 register.tsx의 ui.render 매처(리터럴)와 같아야 한다.
export const PANE_OPEN = { id: 'problem-tree', title: '문제트리', columns: 48 } as const

/** 답글 입력칸의 테두리가 차지하는 줄 수 */
const INPUT_FRAME = 2
/** 답글 줄의 표식(누가 썼는지는 가르지 않는다 — 전문을 펼치면 머리줄에 나온다) */
const REPLY_ICON = '💬'

// 답글 입력칸에 지금 쓰고 있는 글. 화면 상태(atom)가 아니라 모듈 변수다: 글자마다 다시 그리지 않으려는 것.
// 패널은 애니메이션 때문에 주기적으로 다시 그려지는데, 그때 입력칸에 이 값을 돌려줘야 쓰던 글이 화면에서 사라지지 않는다.
let draft = ''

type Line = { el: unknown; h: number; id?: string }

export async function renderPane($: any, e: any) {
  const { Box, Text, Button, Input } = $.ui.resolve(e)
  const cache = await readCache($)
  const s = await readSession($)
  const ui = await readUi($)
  const pal = view.paletteOf((await readConfig($)).value.palette)
  const now = await $.clock.now()
  const cols = e.props?.bodyColumns ?? e.viewport?.columns ?? 48
  const nodes = cache.nodes

  const hidden = view.hiddenSet(nodes, s.turn.cutoffAt)
  const rows = view.layout(nodes, hidden)
  const L = view.lights(nodes, hidden, s)
  const titleW = Math.max(10, cols - 16)
  const frame = Math.floor(now / view.FRAME_MS)
  const mainFrame = view.MAIN_FRAMES[frame % 4]
  const bgFrame = view.BG_FRAMES[frame % 4]
  const sand = view.SAND_FRAMES[frame % view.SAND_FRAMES.length]
  /** 상세 보기에 펼친 답글의 줄 표식이 지금 꺼진 박자인가(깜빡임: 켜짐·꺼짐을 번갈아) */
  const blinkOff = view.isDetailBlinking(ui.detail, now) && frame % 2 === 1
  const open = new Set(ui.open)
  const cur = ui.cur

  const head: { key: string; text: string }[] = []
  if (L.headMain) head.push({ key: 'head-main', text: `${mainFrame} 작업 중 · 노드 미지정` })
  if (L.headBg > 0) head.push({ key: 'head-bg', text: `${bgFrame} 백그라운드 ${L.headBg} · 미지정` })

  // 패널이 보여 줄 수 있는 줄 수. 옆에 붙은(dock) 패널은 그 높이를 다 쓰고 입력칸을 바닥에 고정한다.
  // 아래에 작게 뜬(inline) 패널은 높이를 강제하지 않고, 자리가 모자라면 입력칸부터 접는다.
  const docked = e.props?.placement !== 'inline'
  const bodyRows: number | undefined =
    e.props?.scroll?.bodyRows ?? (e.viewport?.rows !== undefined ? e.viewport.rows - 6 : undefined)
  const total = bodyRows !== undefined ? Math.max(3, bodyRows) : undefined
  const showInput = total === undefined || total - head.length >= view.INPUT_MIN + INPUT_FRAME + 5
  // 입력칸은 쓰는 글 길이만큼 키가 자란다(기본 2줄). 트리에 최소 5줄은 남긴다.
  const inputMax =
    total === undefined ? view.INPUT_MAX : Math.max(view.INPUT_MIN, Math.min(view.INPUT_MAX, total - head.length - INPUT_FRAME - 5))
  const inputRows = Math.max(view.INPUT_MIN, Math.min(inputMax, ui.inputRows ?? view.INPUT_MIN))
  const inputWidth = Math.max(8, cols - 4)
  /** 트리와 상세 보기가 나눠 쓰는 줄 수 */
  const avail = total !== undefined ? Math.max(1, total - head.length - (showInput ? inputRows + INPUT_FRAME : 0)) : undefined

  // ② 상세 보기: 펼친 답글의 전문을 패널 폭 그대로. 트리에 최소 5줄(좁으면 3줄)은 남기고 나머지를 쓴다.
  const detailReply: PtreeReply | undefined = (() => {
    const id = ui.detail?.id
    if (id === undefined) return undefined
    const n = nodes[view.replyNodeId(id)]
    return n && n.status !== 'removed' ? (n.thread ?? []).find((r: PtreeReply) => r.id === id) : undefined
  })()
  const detailAll = detailReply ? view.wrapText(view.plain(detailReply.text), Math.max(8, cols - 2)) : []
  /** 상세 보기 한 쪽에 들어가는 글 줄 수(머리줄 1줄 제외). 0 = 자리가 없어 못 편다 */
  const pageSize =
    !detailReply ? 0 : avail === undefined ? detailAll.length : Math.max(0, Math.min(detailAll.length, avail - (avail >= 12 ? 5 : 3) - 1))
  const pages = pageSize > 0 ? Math.max(1, Math.ceil(detailAll.length / pageSize)) : 1
  const page = Math.min(ui.detail?.page ?? 0, pages - 1)
  const detailLines = pageSize > 0 ? detailAll.slice(page * pageSize, (page + 1) * pageSize) : []
  const detailRows = detailLines.length > 0 ? detailLines.length + 1 : 0

  const room = avail !== undefined ? Math.max(1, avail - detailRows) : undefined
  const showHints = room === undefined || room >= 5
  /** 트리 줄에 쓸 수 있는 줄 수 */
  const budget = room !== undefined ? Math.max(1, room - (showHints ? 2 : 0)) : undefined
  /** 메모가 차지하는 줄 수(0 = 좁아서 안 그림) */
  const memoLines = budget === undefined ? 3 : budget >= 10 ? 2 : budget >= 5 ? 1 : 0

  const lines: Line[] = []
  const put = (el: unknown, h: number, id?: string) => lines.push({ el, h, id })
  /** 줄 맨 왼쪽의 한 칸짜리 버튼. 글자가 빈 점자라 평소에도, 포커스돼도 아무것도 안 보인다. */
  const gutter = (key: string, onPress: () => Promise<void>) => (
    <Button key={key} plain onPress={onPress}>
      <Text color="inverseText">{view.GUTTER}</Text>
    </Button>
  )

  // 문답 스레드: 답글마다 한 줄 요약, 노드와 같은 가지 선(├─ └─)으로 그린다. 답글의 답글은 그 답글의 가지 밑에.
  // prefix = 이 단의 줄들이 공유하는 앞머리(위 단의 │ 와 빈칸), more = 이 답글들 뒤에 같은 단의 줄(하위 노드)이 더 오는가.
  const thread = (n: PtreeNode, parent: string | undefined, prefix: string, more: boolean) => {
    const all = n.thread ?? []
    const waiting = new Set(view.waitingReplies(n).map(r => r.id))
    const kids = all.filter((r: PtreeReply) => r.parent === parent).sort((a: PtreeReply, b: PtreeReply) => a.at - b.at)
    kids.forEach((r, k) => {
      const lastHere = k === kids.length - 1 && !more
      const mark = waiting.has(r.id) ? ' ' + (view.isFreshWait(r, now) ? sand : view.SAND_FRAMES[0]) : ''
      const shownHere = detailReply?.id === r.id && detailRows > 0
      put(
        <Box key={'row:' + r.id} flexDirection="row">
          <Box flexDirection="row" flexShrink={0}>
            {gutter('r:' + r.id, () => uiDetailPress($, r.id, shownHere ? pages : 1))}
            <Text dimColor>{prefix + (lastHere ? '└─' : '├─')}</Text>
            <Text>{shownHere && blinkOff ? '  ' : cur === r.id ? view.CURSOR : REPLY_ICON}</Text>
          </Box>
          <Text wrap="truncate-end" underline={shownHere}>
            {' ' + view.replyLabel(r)}
          </Text>
          {mark ? <Text>{mark}</Text> : null}
        </Box>,
        1,
        r.id,
      )
      thread(n, r.id, prefix + (lastHere ? '  ' : '│ '), false)
    })
  }
  /** 화면에 보이는 하위 노드가 있는 노드 id들(그 노드의 답글 뒤에 가지가 더 이어지는지 알려고) */
  const hasKids = new Set<string>()
  for (const r of rows) {
    const p = view.resolveParentRef(nodes, r.node.id)
    if (p !== undefined) hasKids.add(p)
  }

  for (const { node: n, prefix, last, depth } of rows) {
    const branch = depth === 0 ? '' : prefix + (last ? '└─' : '├─')
    const below = depth === 0 ? '' : prefix + (last ? '  ' : '│ ')
    const resolved = n.status === 'resolved'
    const isOpenNode = n.status === 'open'
    const litMain = L.mainOn && L.P === n.id && isOpenNode
    const bg = (L.bgOf[n.id] ?? 0) > 0 && isOpenNode
    const litBgOnly = bg && !litMain
    const planned = isOpenNode && n.startedAt === undefined && !litMain && !litBgOnly
    const paused = isOpenNode && n.startedAt !== undefined && !litMain && !litBgOnly

    const marker = resolved ? '●' : litMain ? mainFrame : litBgOnly ? bgFrame : paused ? '◐' : '○'
    const markerColor = litMain || litBgOnly ? pal.work : resolved ? pal.done : undefined
    const markerDim = resolved || planned
    const suffix = litMain && bg ? ` +${L.bgOf[n.id]}` : ''
    const isCur = cur === n.id
    // 작업 중(반짝이는) 노드는 커서가 놓여도 반짝이는 표식을 그대로 둔다 — ▶️로 덮으면 "지금 도는 중"이 안 보인다.
    // 그때 커서는 제목 밑줄로 표시한다.
    const lit = litMain || litBgOnly
    const waits = view.waitingReplies(n)
    const wait = waits.length > 0
    const nodeSand = waits.some(r => view.isFreshWait(r, now)) ? sand : view.SAND_FRAMES[0]
    const title = n.title.slice(0, titleW)

    put(
      <Box key={n.id} flexDirection="row">
        <Box flexDirection="row" flexShrink={0}>
          {gutter('n:' + n.id, () => uiToggle($, n.id))}
          <Text color={markerColor} dimColor={markerDim && !isCur} weight={litMain ? 'semibold' : undefined}>
            {`${branch}${isCur && !lit ? view.CURSOR : marker + ' '}`}
          </Text>
        </Box>
        <Text
          dimColor={resolved}
          weight={litMain ? 'semibold' : undefined}
          wrap="truncate-end"
          color={litMain ? pal.work : undefined}
          underline={(isCur && lit) || (litMain && pal.work === undefined)}
        >
          {' ' + title}
        </Text>
        {suffix ? <Text dimColor>{suffix}</Text> : null}
        {wait ? <Text>{' ' + nodeSand}</Text> : null}
      </Box>,
      1,
      n.id,
    )
    if (open.has(n.id)) {
      const pad = below + '   '
      if (n.note && memoLines > 0) {
        const width = Math.max(8, cols - view.cells(pad) - 1)
        const memo = view.clip(n.note, width * memoLines - 1)
        put(
          <Box flexDirection="row">
            <Text>{' ' + pad}</Text>
            <Box flexDirection="column" flexGrow={1} flexShrink={1}>
              <Text>{memo}</Text>
            </Box>
          </Box>,
          Math.min(memoLines, view.linesAt(memo, width)),
        )
      }
      thread(n, undefined, below, hasKids.has(n.id))
    }
  }

  let from = 0
  let to = lines.length
  if (budget !== undefined && lines.reduce((a, r) => a + r.h, 0) > budget) {
    const at = Math.max(0, lines.findIndex(r => r.id !== undefined && r.id === cur))
    from = at
    to = at + 1
    let used = lines[at]?.h ?? 1
    // ① 먼저 위·아래로 가장 가까운 "커서가 갈 수 있는 줄"까지 넣는다(사이에 낀 메모 포함).
    //    줄 높이를 위 불변식대로 묶었으므로 budget ≥ 3이면 들어간다.
    const reach = (dir: 1 | -1) => {
      let cost = 0
      let i = dir === 1 ? to : from - 1
      for (; lines[i] !== undefined; i += dir) {
        cost += lines[i]!.h
        if (lines[i]!.id !== undefined) break
      }
      if (lines[i] === undefined || used + cost > budget) return
      used += cost
      if (dir === 1) to = i + 1
      else from = i
    }
    reach(1)
    reach(-1)
    // ② 남는 자리는 위·아래로 번갈아 채운다.
    for (let grew = true; grew; ) {
      grew = false
      const up = lines[from - 1]
      if (up && used + up.h <= budget) {
        from -= 1
        used += up.h
        grew = true
      }
      const down = lines[to]
      if (down && used + down.h <= budget) {
        to += 1
        used += down.h
        grew = true
      }
    }
  }
  const above = lines.slice(0, from).filter(r => r.id !== undefined).length
  const under = lines.slice(to).filter(r => r.id !== undefined).length

  return (
    <Box flexDirection="column" gap={0} height={docked ? total : undefined}>
      <Box flexDirection="column" flexGrow={1} overflow="hidden">
        {rows.length === 0 && head.length === 0 && <Text dimColor>문제 노드가 없습니다. /ptree add 제목</Text>}

        {head.map(hr => (
          <Box key={hr.key} flexDirection="row" gap={1}>
            <Text color={pal.work} weight="semibold">
              {hr.text}
            </Text>
          </Box>
        ))}

        {showHints && above > 0 && <Text dimColor>{'↑ ' + above}</Text>}
        {lines.slice(from, to).map(r => r.el)}
        {showHints && under > 0 && <Text dimColor>{'↓ ' + under}</Text>}
      </Box>
      {detailReply && detailRows > 0 && (
        <Box flexDirection="column" flexShrink={0}>
          <Text dimColor wrap="truncate-end">
            {'── ' + REPLY_ICON + ' ' + (detailReply.by === 'user' ? '내 답글' : 'Claude의 답') + (pages > 1 ? ` · ${page + 1}/${pages}쪽 (Enter: 다음 쪽)` : ' (Enter: 닫기)') + ' ──'}
          </Text>
          {detailLines.map(line => (
            <Text wrap="truncate-end">{line === '' ? ' ' : line}</Text>
          ))}
        </Box>
      )}
      {showInput && rows.length > 0 && (
        <Box flexDirection="column" borderStyle="single" borderDimColor paddingX={1}>
          <Input
            key="reply"
            rows={inputRows}
            value={draft}
            placeholder={cur !== undefined ? '답글 달기' : '노드에 커서를 두면 거기에 답글이 달립니다'}
            submitLabel="답글"
            onInput={(value: string) => {
              draft = value
              return uiInputRows($, Math.max(view.INPUT_MIN, Math.min(inputMax, view.inputLines(value, inputWidth))))
            }}
            onSubmit={async (value: string) => {
              draft = ''
              await submitReply($, value)
              await uiInputRows($, view.INPUT_MIN)
            }}
          />
        </Box>
      )}
    </Box>
  )
}
