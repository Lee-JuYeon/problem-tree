// (b) PANE — 패널 그리기. 그리는 동안은 읽기만 한다(캐시 복제본·세션 뷰·시계) — 영속/세션 쓰기 0(가드 마).
// 무엇을 어떻게 표시할지(숨김·레이아웃·불)는 view의 순수함수가 정하고, 여기는 그것을 줄로 옮길 뿐이다.
// 쓰기는 사람이 누른 키의 핸들러에서만 일어난다: Enter(펼침·접힘) → session.uiToggle, 입력칸 Enter → thread.submitReply.
//
// 화면:
//   · 줄 맨 왼쪽 한 칸이 그 줄의 버튼이다(↑↓로 옮겨 다니고 Enter로 펼치고 접는다). 엔진이 포커스된 버튼을
//     반전시키므로, 버튼을 한 칸짜리 점으로 두어 줄 전체가 뒤집히지 않게 한다.
//   · 커서가 마지막으로 놓인 줄은 표식이 ▶️로 바뀐다 = 답글이 달릴 곳.
//   · 펼친 노드 아래에 메모와 문답 스레드(답글 = 하위 줄, 답글의 답글 = 그 하위 줄)가 나온다.
//   · 답글 입력칸은 패널 맨 아래에 하나. 트리가 길면 커서 주변만 그리고 위아래 남은 수를 적는다.

import type { PtreeNode, PtreeReply } from '../types'
import { readCache } from './lib/store'
import { readSession, readUi, uiToggle, uiInputRows } from './lib/session'
import { submitReply } from './lib/thread'
import * as view from './lib/view'

// 패널 id 'problem-tree'는 register.tsx의 ui.render 매처(리터럴)와 같아야 한다.
export const PANE_OPEN = { id: 'problem-tree', title: '문제트리', columns: 48 } as const

/** 답글 입력칸의 테두리가 차지하는 줄 수 */
const INPUT_FRAME = 2
/** 접힌 답글이 보여 주는 글자 수 */
const REPLY_PEEK = 26
// 창 불변식: 커서가 놓인 줄과, 그 위·아래로 가장 가까운 "커서가 갈 수 있는 줄"은 항상 그려진다
// (안 그려지면 ↑↓로 그 줄을 지나갈 수 없다). 그래서 줄 높이를 묶는다:
//   커서가 없는 펼친 답글 = openLines줄, 메모 = memoLines줄(좁으면 안 그림), 커서가 놓인 답글 = 남는 만큼.
// 커서 줄과 이웃 사이에 낄 수 있는 것은 메모 하나뿐이므로 위·아래로 각각 (메모 + 이웃 openLines줄)을 남기면 된다.

// 답글 입력칸에 지금 쓰고 있는 글. 화면 상태(atom)가 아니라 모듈 변수다: 글자마다 다시 그리지 않으려는 것.
// 패널은 애니메이션 때문에 주기적으로 다시 그려지는데, 그때 입력칸에 이 값을 돌려줘야 쓰던 글이 화면에서 사라지지 않는다.
let draft = ''

type Line = { el: unknown; h: number; id?: string }

export async function renderPane($: any, e: any) {
  const { Box, Text, Button, Input } = $.ui.resolve(e)
  const cache = await readCache($)
  const s = await readSession($)
  const ui = await readUi($)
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
  const open = new Set(ui.open)
  const cur = ui.cur

  const head: { key: string; text: string }[] = []
  if (L.headMain) head.push({ key: 'head-main', text: `${mainFrame} 작업 중 · 노드 미지정` })
  if (L.headBg > 0) head.push({ key: 'head-bg', text: `${bgFrame} 백그라운드 ${L.headBg} · 미지정` })

  // 패널이 보여 줄 수 있는 줄 수. 옆에 붙은(dock) 패널은 그 높이를 다 쓰고 입력칸을 바닥에 고정한다.
  // 아래에 작게 뜬(inline) 패널은 높이를 강제하지 않고, 자리가 모자라면 입력칸을 접는다.
  const docked = e.props?.placement !== 'inline'
  const bodyRows: number | undefined =
    e.props?.scroll?.bodyRows ?? (e.viewport?.rows !== undefined ? e.viewport.rows - 6 : undefined)
  const total = bodyRows !== undefined ? Math.max(3, bodyRows) : undefined
  // 자리가 모자라면 입력칸부터 접고, 그래도 모자라면 ↑↓ 남은 수 표시를 뺀다.
  const showInput = total === undefined || total - head.length >= view.INPUT_MIN + INPUT_FRAME + 5
  // 입력칸은 쓰는 글 길이만큼 키가 자란다(기본 2줄). 트리에 최소 5줄은 남긴다.
  const inputMax =
    total === undefined ? view.INPUT_MAX : Math.max(view.INPUT_MIN, Math.min(view.INPUT_MAX, total - head.length - INPUT_FRAME - 5))
  const inputRows = Math.max(view.INPUT_MIN, Math.min(inputMax, ui.inputRows ?? view.INPUT_MIN))
  const inputWidth = Math.max(8, cols - 4)
  const room =
    total !== undefined ? Math.max(1, total - head.length - (showInput ? inputRows + INPUT_FRAME : 0)) : undefined
  const showHints = room === undefined || room >= 5
  /** 트리 줄에 쓸 수 있는 줄 수 */
  const budget = room !== undefined ? Math.max(1, room - (showHints ? 2 : 0)) : undefined
  /** 메모가 차지하는 줄 수(0 = 좁아서 안 그림) */
  const memoLines = budget === undefined ? 3 : budget >= 10 ? 2 : budget >= 5 ? 1 : 0
  /** 커서가 없는 펼친 답글이 보여 주는 줄 수 */
  const openLines = budget === undefined || budget >= 30 ? 6 : budget >= 20 ? 3 : 1
  /** 커서가 놓인 답글이 쓸 수 있는 줄 수: 위·아래로 (메모 + 이웃)씩을 남긴 나머지 */
  const curLines = budget === undefined ? 40 : Math.max(1, budget - 2 * (memoLines + openLines))

  const lines: Line[] = []
  const put = (el: unknown, h: number, id?: string) => lines.push({ el, h, id })
  /** 줄 맨 왼쪽의 한 칸짜리 버튼. 글자가 빈 점자라 평소에도, 포커스돼도 아무것도 안 보인다. */
  const gutter = (key: string, id: string) => (
    <Button key={key} plain onPress={() => uiToggle($, id)}>
      <Text color="inverseText">{view.GUTTER}</Text>
    </Button>
  )

  // 문답 스레드: parent 밑의 답글들을 한 단계 들여 그린다.
  const thread = (n: PtreeNode, parent: string | undefined, pad: string) => {
    const all = n.thread ?? []
    const waiting = new Set(view.waitingReplies(n).map(r => r.id))
    const kids = all.filter((r: PtreeReply) => r.parent === parent).sort((a: PtreeReply, b: PtreeReply) => a.at - b.at)
    for (const r of kids) {
      const isOpen = open.has(r.id)
      // 펼친 답글은 글의 줄바꿈(문단·번호 목록)을 살려 여러 줄로 그린다. 다만 줄 수는 묶는다:
      // 한 답글이 창을 다 차지하면 이웃 줄이 안 그려져 ↑↓로 지나갈 수 없게 된다.
      const width = Math.max(8, cols - view.cells(pad) - 7)
      const mark = waiting.has(r.id) ? ' ' + (view.isFreshWait(r, now) ? sand : view.SAND_FRAMES[0]) : ''
      const shown = isOpen
        ? view.wrapLines(view.plain(r.text), width - (mark ? 3 : 0), cur === r.id ? curLines : openLines)
        : [view.clip(view.plain(r.text), Math.min(REPLY_PEEK * 2, width - (mark ? 3 : 0)))]
      put(
        <Box key={'row:' + r.id} flexDirection="row">
          <Box flexDirection="row" flexShrink={0}>
            {gutter('r:' + r.id, r.id)}
            <Text wrap="truncate-end">
              {pad}
              {cur === r.id ? view.CURSOR : '↳ '} {r.by === 'user' ? '👤' : '✨'}{' '}
            </Text>
          </Box>
          <Box flexDirection="column" flexGrow={1} flexShrink={1}>
            {shown.map((line, k) => (
              <Text wrap="truncate-end">{(line === '' ? ' ' : line) + (k === shown.length - 1 ? mark : '')}</Text>
            ))}
          </Box>
        </Box>,
        shown.length,
        r.id,
      )
      if (isOpen) thread(n, r.id, pad + '  ')
    }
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
    const markerColor = litMain || litBgOnly ? 'claude' : resolved ? 'subtle' : undefined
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
          {gutter('n:' + n.id, n.id)}
          <Text color={markerColor} dimColor={markerDim && !isCur} weight={litMain ? 'semibold' : undefined}>
            {`${branch}${isCur && !lit ? view.CURSOR : marker + ' '}`}
          </Text>
        </Box>
        <Text
          dimColor={resolved}
          weight={litMain ? 'semibold' : undefined}
          wrap="truncate-end"
          color={litMain ? 'claude' : undefined}
          underline={isCur && lit}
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
      thread(n, undefined, pad)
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
            <Text color="claude" weight="semibold">
              {hr.text}
            </Text>
          </Box>
        ))}

        {showHints && above > 0 && <Text dimColor>{'↑ ' + above}</Text>}
        {lines.slice(from, to).map(r => r.el)}
        {showHints && under > 0 && <Text dimColor>{'↓ ' + under}</Text>}
      </Box>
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
