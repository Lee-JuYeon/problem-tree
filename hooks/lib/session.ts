// (a) SESSION — 세션 테이블 5개(turn/pointer/agentBind/runningTasks/ui)의 유일한 창구(가드 라).
// atom은 비공개. 전부 `sid`를 들고 있어 /clear(세션 교체)를 첫 훅에서 가드한다.
// 읽기는 readSession 하나, 쓰기는 이름 붙은 함수만.

import { atom, read, update } from 'claude-code'
import type { PtreeTurn, PtreePointer, PtreeAgentBind, PtreeRunningTasks, PtreeTask, PtreeUi } from '../../types'
import { loadTree, diagPush } from './store'
import type { SessionView } from './view'

type Any = any

const EMPTY_TURN: PtreeTurn = { sid: '', cutoffAt: 0 }
const EMPTY_POINTER: PtreePointer = { sid: '' }
const EMPTY_BIND: PtreeAgentBind = { sid: '', map: {} }
const EMPTY_TASKS: PtreeRunningTasks = { sid: '', map: {} }

const turnAtom = atom({ plugin: 'problem-tree', key: 'turn' } as const, EMPTY_TURN)
const pointerAtom = atom({ plugin: 'problem-tree', key: 'pointer' } as const, EMPTY_POINTER)
const agentBindAtom = atom({ plugin: 'problem-tree', key: 'agentBind' } as const, EMPTY_BIND)
const tasksAtom = atom({ plugin: 'problem-tree', key: 'runningTasks' } as const, EMPTY_TASKS)
const EMPTY_UI: PtreeUi = { sid: '', open: [], asked: [] }
const uiAtom = atom({ plugin: 'problem-tree', key: 'ui' } as const, EMPTY_UI)

// ---------- 읽기 ----------

/**
 * 4테이블을 읽어 세션 뷰로. 기준 sid = turn.sid. 다른 테이블이 그와 안 맞으면 빈 값으로
 * (렌더는 session.id를 안 부르므로 이 교차검사로 옛 세션 잔재가 불을 켜지 않게 한다).
 */
export async function readSession($: Any): Promise<SessionView> {
  const turn = (await read($, turnAtom)) as PtreeTurn
  const p = (await read($, pointerAtom)) as PtreePointer
  const a = (await read($, agentBindAtom)) as PtreeAgentBind
  const t = (await read($, tasksAtom)) as PtreeRunningTasks
  const sid = turn.sid
  return {
    turn,
    pointer: p.sid === sid ? p : { sid },
    agentBind: a.sid === sid ? a : { sid, map: {} },
    tasks: t.sid === sid ? t : { sid, map: {} },
  }
}

// ---------- 세션 교체 가드 ----------

async function resetAll($: Any, sid: string, now: number): Promise<void> {
  await update($, turnAtom, () => ({ sid, cutoffAt: now }))
  await update($, pointerAtom, () => ({ sid }))
  await update($, agentBindAtom, () => ({ sid, map: {} }))
  await update($, tasksAtom, () => ({ sid, map: {} }))
  await update($, uiAtom, () => ({ sid, open: [], asked: [] }))
}

/**
 * 쓰기 훅 진입 시 호출. session.id가 turn.sid와 다르면(=/clear·새 세션) 4테이블을 전부
 * 비우고 loadTree. 같으면 아무것도 안 한다. 반환 = 현재 sid.
 */
export async function ensureSession($: Any): Promise<string> {
  const cur = await $.session.id()
  const turn = (await read($, turnAtom)) as PtreeTurn
  if (turn.sid !== cur) {
    const now = await $.clock.now()
    await resetAll($, cur, now)
    await loadTree($)
    await diagPush($, cur, { at: now, ev: 'reset', note: `${turn.sid.slice(0, 8)}→${cur.slice(0, 8)}` })
  }
  return cur
}

// ---------- turn ----------

/** 메인 턴 시작: mainTurnId·cutoffAt을 교체. */
export async function turnStart($: Any, turnId: string, now: number): Promise<void> {
  await update($, turnAtom, (t: PtreeTurn) => ({ sid: t.sid, mainTurnId: turnId, cutoffAt: now }))
}
/** 메인 턴 끝: mainTurnId 제거(cutoffAt 유지). */
export async function turnEnd($: Any): Promise<void> {
  await update($, turnAtom, (t: PtreeTurn) => ({ sid: t.sid, cutoffAt: t.cutoffAt }))
}
/** session.start: cutoffAt이 비었으면 now로 초기화. */
export async function ensureCutoff($: Any, now: number): Promise<void> {
  await update($, turnAtom, (t: PtreeTurn) => (t.cutoffAt ? t : { ...t, cutoffAt: now }))
}

// ---------- pointer ----------

export async function setPointer($: Any, node: string, by: 'user' | 'claude'): Promise<void> {
  await update($, pointerAtom, (p: PtreePointer) => ({ sid: p.sid, node, by }))
}
export async function clearPointer($: Any): Promise<void> {
  await update($, pointerAtom, (p: PtreePointer) => ({ sid: p.sid }))
}

// ---------- agentBind ----------

export async function bindAgent($: Any, agentId: string, nodeId: string): Promise<void> {
  await update($, agentBindAtom, (a: PtreeAgentBind) => ({ sid: a.sid, map: { ...a.map, [agentId]: nodeId } }))
}

// ---------- runningTasks ----------

/** 백그라운드 작업 upsert(기존 node 유지). source는 처음 provisional. */
export async function taskProvisional($: Any, taskId: string, task: { type: string; node?: string }): Promise<void> {
  await update($, tasksAtom, (t: PtreeRunningTasks) => {
    const prev = t.map[taskId]
    const row: PtreeTask = {
      type: task.type,
      node: prev?.node ?? task.node,
      source: (prev?.source as PtreeTask['source']) ?? 'provisional',
    }
    return { sid: t.sid, map: { ...t.map, [taskId]: row } }
  })
}
export async function taskDrop($: Any, taskId: string): Promise<void> {
  await update($, tasksAtom, (t: PtreeRunningTasks) => {
    if (!(taskId in t.map)) return t
    const map = { ...t.map }
    delete map[taskId]
    return { sid: t.sid, map }
  })
}
/** classic.Stop 스냅샷: 통째 교체. */
export async function tasksReplace($: Any, map: Record<string, PtreeTask>): Promise<void> {
  await update($, tasksAtom, (t: PtreeRunningTasks) => ({ sid: t.sid, map }))
}

// ---------- ui (패널 화면 상태: 펼침·커서·보낸 답글) ----------

const blankUi = (sid: string): PtreeUi => ({ sid, open: [], asked: [] })
const fixUi = (u: PtreeUi, sid: string): PtreeUi =>
  u.sid === sid ? { ...u, open: u.open ?? [], asked: u.asked ?? [] } : blankUi(sid)

/** 패널 화면 상태. 다른 세션의 잔재(또는 이 atom이 없던 옛 코드가 남긴 세션)면 빈 값. */
export async function readUi($: Any): Promise<PtreeUi> {
  const turn = (await read($, turnAtom)) as PtreeTurn
  return fixUi((await read($, uiAtom)) as PtreeUi, turn.sid)
}
// ui 쓰기는 전부 여기로: 기준 sid = turn.sid. atom이 다른 세션 것이면 빈 값에서 시작한다
// (핫리로드로 ui atom 없이 돌던 세션에서도 첫 조작부터 먹게 — resetAll을 안 거친 세션).
async function uiWrite($: Any, fn: (u: PtreeUi) => PtreeUi): Promise<void> {
  const sid = ((await read($, turnAtom)) as PtreeTurn).sid
  await update($, uiAtom, (u: PtreeUi) => fn(fixUi(u, sid)))
}
/** Enter: 닫혀 있으면 열고 열려 있으면 닫는다. 그 줄이 커서(답글이 달릴 곳)가 된다. */
export async function uiToggle($: Any, id: string): Promise<void> {
  await uiWrite($, u => ({ ...u, cur: id, open: u.open.includes(id) ? u.open.filter(x => x !== id) : [...u.open, id] }))
}
/** 커서(포커스 링)가 그 줄로 옮겨 왔다. */
export async function uiCursor($: Any, id: string): Promise<void> {
  await uiWrite($, u => (u.cur === id ? u : { ...u, cur: id }))
}
/** 그 줄들을 펼친 상태로 만든다(새 답글이 보이게). */
export async function uiOpen($: Any, ids: string[]): Promise<void> {
  await uiWrite($, u => (ids.every(id => u.open.includes(id)) ? u : { ...u, open: [...new Set([...u.open, ...ids])] }))
}
/** 이 세션이 Claude에게 보낸 답글 id를 적는다 / 답이 붙었거나 포기한 id를 뺀다. */
export async function uiAsked($: Any, add: string[], drop: string[] = []): Promise<void> {
  await uiWrite($, u => ({ ...u, asked: [...new Set([...u.asked, ...add])].filter(id => !drop.includes(id)) }))
}
/** 답글 입력칸의 줄 수(쓰는 글 길이에 맞춘 값). 값이 바뀔 때만 쓴다 — 글자마다 다시 그리지 않게. */
export async function uiInputRows($: Any, rows: number): Promise<void> {
  if (((await read($, uiAtom)) as PtreeUi).inputRows === rows) return
  await uiWrite($, u => (u.inputRows === rows ? u : { ...u, inputRows: rows }))
}
/**
 * 답글 줄에서 Enter: 그 답글을 상세 보기에 펼친다. 이미 펼친 답글이면 다음 쪽으로, 마지막 쪽이면 닫는다.
 * pages = 지금 상세 보기의 쪽 수(그리는 쪽이 계산해 넘긴다). 그 줄이 커서(답글이 달릴 곳)가 된다.
 */
export async function uiDetailPress($: Any, id: string, pages: number): Promise<void> {
  const at: number = await $.clock.now()
  await uiWrite($, u => {
    const d = u.detail
    if (d?.id !== id) return { ...u, cur: id, detail: { id, page: 0, at } }
    if (d.page + 1 < pages) return { ...u, cur: id, detail: { id, page: d.page + 1, at } }
    const { detail: _closed, ...rest } = u
    return { ...rest, cur: id }
  })
}
/** 그 답글을 상세 보기 첫 쪽에 펼친다(새로 달린 답을 바로 보여 줄 때). */
export async function uiDetailShow($: Any, id: string): Promise<void> {
  const at: number = await $.clock.now()
  await uiWrite($, u => ({ ...u, cur: id, detail: { id, page: 0, at } }))
}
