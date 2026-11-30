// (a) VIEW — 순수함수만. `$` 없음(가드 다). 노드 맵과 세션 스냅샷을 받아
// 참조해석·숨김·레이아웃·불(마커)·목록·검증·id발급을 계산한다. 쓰기는 하지 않는다.

import type { PtreeNode, PtreeReply } from '../../types'

export const TITLE_MAX = 16
export const DAY = 86_400_000
export const GC_DAYS = 30
export const FRAME_MS = 400
export const MAIN_FRAMES = ['○', '◐', '●', '●'] as const
export const BG_FRAMES = ['◇', '◈', '◆', '◆'] as const
// id 발급: 헷갈리는 글자(i,l,o,0,1) 제외. n+숫자 꼴은 레거시 n1~n38과 충돌하므로 재발급.
export const ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

export type Nodes = Record<string, PtreeNode>

export type SessionView = {
  turn: { sid: string; mainTurnId?: string; cutoffAt: number }
  pointer: { sid: string; node?: string; by?: 'user' | 'claude' }
  agentBind: { sid: string; map: Record<string, string> }
  tasks: { sid: string; map: Record<string, { type: string; node?: string; source: string }> }
}

export const norm = (s: string) => s.toLowerCase().replace(/[.,!?;:·]/g, '').replace(/\s+/g, ' ').trim()

// ---------- 참조해석 (가드 다: 호출자는 nodes[x]로 직접 풀지 말고 이걸 쓴다) ----------

/** 노드가 있고 open이면 그 id, 아니면 undefined. pointer·agentBind·task의 node에 쓴다. */
export const resolveNodeRef = (nodes: Nodes, id?: string): string | undefined =>
  id !== undefined && nodes[id] && nodes[id].status === 'open' ? id : undefined

/** 노드의 유효 부모 id(없는/removed 부모는 루트). resolved 부모는 유지. */
export const resolveParentRef = (nodes: Nodes, id: string): string | undefined => {
  const p = nodes[id]?.parent
  return p !== undefined && nodes[p] && nodes[p].status !== 'removed' ? p : undefined
}

const cmpNode = (nodes: Nodes, a: string, b: string): number => {
  const na = nodes[a]
  const nb = nodes[b]
  const ca = na?.createdAt ?? 0
  const cb = nb?.createdAt ?? 0
  return ca !== cb ? ca - cb : a < b ? -1 : a > b ? 1 : 0
}

// 비-removed 노드의 유효 부모 맵. 순환은 결정적으로 끊는다(그 순환 안 (createdAt,id) 최소 노드를 루트로).
function cleanParents(nodes: Nodes): Record<string, string | undefined> {
  const living = Object.values(nodes).filter(n => n.status !== 'removed')
  const eff: Record<string, string | undefined> = {}
  for (const n of living) eff[n.id] = resolveParentRef(nodes, n.id)
  for (;;) {
    let cycle: string[] | undefined
    for (const start of Object.keys(eff)) {
      const seen = new Set<string>()
      let cur: string | undefined = start
      while (cur !== undefined && eff[cur] !== undefined && !seen.has(cur)) {
        seen.add(cur)
        cur = eff[cur]
      }
      if (cur !== undefined && seen.has(cur)) {
        const members: string[] = []
        let c: string | undefined = cur
        do {
          members.push(c)
          c = eff[c]
        } while (c !== undefined && c !== cur)
        cycle = members
        break
      }
    }
    if (!cycle) break
    const min = cycle.reduce((a, b) => (cmpNode(nodes, a, b) <= 0 ? a : b))
    eff[min] = undefined
  }
  return eff
}

// ---------- 완료 단위 / 숨김 ----------

export type DoneUnit = { top: string; members: string[]; doneAt: number }

/**
 * "완료 단위" = 그 노드와 살아있는 자손이 전부 resolved인 최상위 노드.
 * members = top + 살아있는 자손. doneAt = members 안 resolvedAt의 최댓값.
 */
export function doneUnits(nodes: Nodes): DoneUnit[] {
  const eff = cleanParents(nodes)
  const ids = Object.keys(eff)
  const childrenOf = (id: string) => ids.filter(x => eff[x] === id)
  const memo = new Map<string, boolean>()
  const fully = (id: string): boolean => {
    if (memo.has(id)) return memo.get(id)!
    const n = nodes[id]
    const ok = !!n && n.status === 'resolved' && childrenOf(id).every(fully)
    memo.set(id, ok)
    return ok
  }
  const descendants = (id: string, acc: string[] = []): string[] => {
    for (const c of childrenOf(id)) {
      acc.push(c)
      descendants(c, acc)
    }
    return acc
  }
  const units: DoneUnit[] = []
  for (const id of ids) {
    if (!fully(id)) continue
    const parent = eff[id]
    if (parent !== undefined && fully(parent)) continue // 꼭대기만(위에서 흡수)
    const members = [id, ...descendants(id)]
    const doneAt = members.reduce((m, x) => Math.max(m, nodes[x]?.resolvedAt ?? 0), 0)
    units.push({ top: id, members, doneAt })
  }
  return units
}

/**
 * 물리 삭제(GC) 대상 id: 삭제된 지 GC_DAYS 넘은 묘비와, 완료된 지 GC_DAYS 넘은 완료 단위 전체.
 * store.gc가 지우는 기준이자, 형제 store 흡수가 "가져와 봐야 곧 지워질 행"을 거르는 기준(같은 규칙 하나).
 */
export function gcIds(nodes: Nodes, now: number): Set<string> {
  const cutoff = now - GC_DAYS * DAY
  const del = new Set<string>()
  for (const n of Object.values(nodes)) if (n.status === 'removed' && (n.removedAt ?? 0) < cutoff) del.add(n.id)
  // 문답 스레드가 달린 노드가 하나라도 든 완료 단위는 지우지 않는다(문답 기록은 영구 보관).
  for (const u of doneUnits(nodes))
    if (u.doneAt < cutoff && !u.members.some(m => (nodes[m]?.thread?.length ?? 0) > 0)) for (const m of u.members) del.add(m)
  return del
}

/**
 * 숨김 집합. removed는 항상 숨긴다. 완료 단위는 doneAt<cutoffAt일 때만 숨긴다:
 * 단위 꼭대기가 루트면 통째로, 열린 조상 밑이면 꼭대기만 ● 한 줄로 남기고 자손만 숨긴다.
 */
export function hiddenSet(nodes: Nodes, cutoffAt: number): Set<string> {
  const eff = cleanParents(nodes)
  const hidden = new Set<string>()
  for (const n of Object.values(nodes)) if (n.status === 'removed') hidden.add(n.id)
  for (const u of doneUnits(nodes)) {
    if (u.doneAt >= cutoffAt) continue
    const isRoot = eff[u.top] === undefined
    for (const m of u.members) if (m !== u.top) hidden.add(m)
    if (isRoot) hidden.add(u.top)
  }
  return hidden
}

// ---------- 레이아웃 ----------

export type Row = { node: PtreeNode; prefix: string; last: boolean; depth: number }

/** 숨김 뺀 노드로 트리 행을 만든다(루트는 커넥터 없음, 자식은 ├─/└─). createdAt 순. */
export function layout(nodes: Nodes, hidden: Set<string>): Row[] {
  const eff = cleanParents(nodes)
  const visible = Object.values(nodes).filter(n => n.status !== 'removed' && !hidden.has(n.id))
  const byAge = (a: PtreeNode, b: PtreeNode) => cmpNode(nodes, a.id, b.id)
  const kids: Record<string, PtreeNode[]> = {}
  const roots: PtreeNode[] = []
  for (const n of visible) {
    const p = eff[n.id]
    if (p !== undefined && nodes[p] && !hidden.has(p) && nodes[p].status !== 'removed') (kids[p] ||= []).push(n)
    else roots.push(n)
  }
  roots.sort(byAge)
  Object.values(kids).forEach(list => list.sort(byAge))
  const rows: Row[] = []
  const walk = (list: PtreeNode[], prefix: string, depth: number) => {
    list.forEach((n, i) => {
      const last = i === list.length - 1
      rows.push({ node: n, prefix, last, depth })
      const childPrefix = depth === 0 ? '' : prefix + (last ? '  ' : '│ ')
      const ks = kids[n.id]
      if (ks) walk(ks, childPrefix, depth + 1)
    })
  }
  walk(roots, '', 0)
  return rows
}

// ---------- 불(마커) 계산 (d) ----------

export type Lights = {
  P?: string
  mainOn: boolean
  headMain: boolean
  headBg: number
  bgOf: Record<string, number>
}

export function lights(nodes: Nodes, hidden: Set<string>, s: SessionView): Lights {
  const P = resolveNodeRef(nodes, s.pointer.node)
  const mainOn = s.turn.mainTurnId !== undefined
  const bgOf: Record<string, number> = {}
  let headBg = 0
  for (const t of Object.values(s.tasks.map)) {
    const n = resolveNodeRef(nodes, t.node)
    if (n !== undefined && !hidden.has(n)) bgOf[n] = (bgOf[n] ?? 0) + 1
    else headBg++
  }
  const headMain = mainOn && P === undefined
  return { P, mainOn, headMain, headBg, bgOf }
}

export const staleDays = (n: PtreeNode, now: number) => Math.floor((now - n.touchedAt) / DAY)

// ---------- 목록 ----------

export function listText(nodes: Nodes, now: number, hidden: Set<string>, s: SessionView): string {
  const L = lights(nodes, hidden, s)
  const visible = Object.values(nodes)
    .filter(n => n.status !== 'removed' && !hidden.has(n.id))
    .sort((a, b) => cmpNode(nodes, a.id, b.id))
  if (visible.length === 0) return '(문제 노드 없음)'
  return visible
    .map(n => {
      const tag =
        n.status === 'resolved'
          ? 'resolved'
          : L.mainOn && L.P === n.id
            ? 'current'
            : (L.bgOf[n.id] ?? 0) > 0
              ? 'bg'
              : n.startedAt === undefined
                ? 'planned'
                : `paused ${staleDays(n, now)}d`
      const par = resolveParentRef(nodes, n.id)
      const parTxt = par ? ` ←${par}` : ''
      const nt = n.note ? ` 📝${n.note}` : ''
      return `${n.id} [${tag}] ${n.title}${parTxt}${nt}`
    })
    .join('\n')
}

// ---------- 검증기 ----------

export function wouldCycle(nodes: Nodes, id: string, newParent?: string): boolean {
  const seen = new Set<string>()
  let cur = newParent
  while (cur !== undefined) {
    const node = nodes[cur]
    if (!node || node.status === 'removed') break
    if (cur === id || seen.has(cur)) return true
    seen.add(cur)
    cur = node.parent
  }
  return false
}

export function moveError(nodes: Nodes, id: string, newParent?: string): string | undefined {
  const n = nodes[id]
  if (!n || n.status === 'removed') return `없는 노드: ${id}`
  if (newParent !== undefined && (!nodes[newParent] || nodes[newParent].status === 'removed'))
    return `없는 부모: ${newParent} — 목록으로 확인(루트로 보내려면 부모 id를 생략)`
  if (newParent === id) return `거부: ${id}를 자기 자신 밑으로 옮길 수 없음`
  if (wouldCycle(nodes, id, newParent)) return `거부: ${newParent}는 ${id}의 하위 노드 — 순환이 됨`
  if (n.parent === newParent) return `변화 없음: ${id}는 이미 ${newParent ? '부모 ' + newParent : '루트'}`
  return undefined
}

/** 같은 제목의 open 노드가 있으면 그 id(중복). resolved·removed는 재사용 가능. */
export function dupTitle(nodes: Nodes, title: string, exceptId?: string): string | undefined {
  const nn = norm(title)
  const hit = Object.values(nodes).find(n => n.status === 'open' && n.id !== exceptId && norm(n.title) === nn)
  return hit?.id
}

/** 전에 삭제된(묘비) 제목인가 — removed 행 제목으로 파생. */
export function rejectedTitle(nodes: Nodes, title: string): boolean {
  const nn = norm(title)
  return Object.values(nodes).some(n => n.status === 'removed' && norm(n.title) === nn)
}

const defaultRand = () => Math.random()

/** 4자 무작위 id. n\d+ 꼴·이미 있는 키(묘비 포함)는 피한다. rand 주입 가능(테스트). */
export function newId(exists: (id: string) => boolean, rand: () => number = defaultRand): string {
  for (let i = 0; i < 1000; i++) {
    let s = ''
    for (let j = 0; j < 4; j++) s += ID_ALPHABET[Math.floor(rand() * ID_ALPHABET.length) % ID_ALPHABET.length]
    if (/^n\d+$/.test(s)) continue
    if (exists(s)) continue
    return s
  }
  // 이론상 도달 불가(공간 ~700k). 최후의 보루.
  let s = 'z'
  for (let j = 0; j < 5; j++) s += ID_ALPHABET[Math.floor(rand() * ID_ALPHABET.length) % ID_ALPHABET.length]
  return s
}

export const tooLong = (s: string) => s.length > TITLE_MAX

// ---------- 문답 스레드 ----------

export const REPLY_MAX = 4000
/** 답 대기 표시(모래시계) 프레임 */
export const SAND_FRAMES = ['⌛', '⏳', '⌛'] as const
/** 커서가 놓인 줄의 표식(두 칸). 평소 표식은 뒤에 빈칸을 하나 붙여 폭을 맞춘다. */
export const CURSOR = '\u25B6\uFE0F'

/** 답글 id 꼴(`<노드id>.<순번>`)인가 */
export const isReplyId = (id: string): boolean => /\.\d+$/.test(id)
/** 답글 id → 그 답글이 속한 노드 id */
export const replyNodeId = (replyId: string): string => replyId.slice(0, replyId.lastIndexOf('.'))

/** 그 노드에 새로 달 답글의 id(지금까지의 최대 순번 + 1) */
export function nextReplyId(n: PtreeNode): string {
  let max = 0
  for (const r of n.thread ?? []) max = Math.max(max, Number(r.id.slice(r.id.lastIndexOf('.') + 1)) || 0)
  return `${n.id}.${max + 1}`
}

/** 답 대기 = 사용자가 단 답글 중 Claude가 단 자식 답글이 없는 것 */
export function waitingReplies(n: PtreeNode): PtreeReply[] {
  const t = n.thread ?? []
  return t.filter(r => r.by === 'user' && !t.some(c => c.parent === r.id && c.by === 'claude'))
}

/** 답을 기다리며 모래시계를 돌리는 시간. 그 뒤로는 멈춘 모래시계로 남는다(영영 안 오는 답 때문에 계속 다시 그리지 않게). */
export const WAIT_ANIM_MS = 10 * 60_000
/** 그 답글의 모래시계가 지금 돌아야 하나(보낸 지 얼마 안 됨) */
export const isFreshWait = (r: PtreeReply, now: number): boolean => r.askedAt !== undefined && now - r.askedAt < WAIT_ANIM_MS
/** 주기적 다시 그리기가 필요한가: 보낸 지 얼마 안 된 답 대기가 하나라도 있나 */
export const hasFreshWaiting = (nodes: Nodes, now: number): boolean =>
  Object.values(nodes).some(n => n.status !== 'removed' && waitingReplies(n).some(r => isFreshWait(r, now)))

/** Claude의 답변에서 줄 맨 앞 `[답글id] 내용` 꼴을 뽑는다. 그 꼴이 없으면 빈 목록(보통 턴은 건드리지 않는다). */
export function parseAnswers(answer: string): { id: string; text: string }[] {
  // 줄머리의 빈칸·목록 기호(- *)·굵게(**)·백틱은 눈감아 준다: `- **[ab12.3]** 답`도 답으로 본다.
  const parts = answer.split(/^[ \t]*(?:[-*][ \t]+)?(?:\*\*|`)?\[([A-Za-z0-9_-]+\.\d+)\](?:\*\*|`)?[ \t:]*/m)
  const out: { id: string; text: string }[] = []
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const id = parts[i] ?? ''
    const text = (parts[i + 1] ?? '').trim()
    if (id && text) out.push({ id, text })
  }
  return out
}

/** 화면 칸 수(한글·이모지 등은 2칸으로 센다) */
export function cells(text: string): number {
  let w = 0
  for (const ch of text) w += (ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1
  return w
}
/** 그 폭에서 차지하는 줄 수(어림) */
export const linesAt = (text: string, width: number): number => Math.max(1, Math.ceil(cells(text) / Math.max(8, width)))

/** 그 칸 수 안에 들어가게 자른다(넘치면 끝에 …). 줄바꿈은 빈칸으로 편다. */
export function clip(text: string, maxCells: number): string {
  const flat = text.replace(/\s*\n\s*/g, ' ')
  if (cells(flat) <= maxCells) return flat
  let out = ''
  let w = 0
  for (const ch of flat) {
    const c = (ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1
    if (w + c > maxCells - 1) break
    out += ch
    w += c
  }
  return out + '…'
}

/** 줄 버튼의 글자: 빈 점자(U+2800). 한 칸을 차지하지만 아무것도 그리지 않는다 — 평소에도, 포커스돼 색이 바뀌어도 안 보인다. */
export const GUTTER = '\u2800'
/** 답글 입력칸: 기본 줄 수와 최대 줄 수 */
export const INPUT_MIN = 2
export const INPUT_MAX = 12
/** 그 폭의 입력칸에서 그 글이 차지하는 줄 수(줄바꿈 포함) */
export const inputLines = (text: string, width: number): number =>
  text.split('\n').reduce((sum, line) => sum + linesAt(line, width), 0)

/**
 * 글을 그 폭에 맞게 화면 줄로 접는다. 글 안의 줄바꿈(문단·번호 목록)은 살린다. maxLines를 넘으면 마지막 줄 끝에 …을 붙인다.
 * 빈 줄은 문단 사이 한 줄만 남긴다.
 */
export function wrapLines(text: string, width: number, maxLines: number): string[] {
  const w = Math.max(4, width)
  const out: string[] = []
  let cutOff = false
  const paras = text.replace(/\r/g, '').split('\n')
  outer: for (let p = 0; p < paras.length; p++) {
    const para = paras[p]!.replace(/\s+$/, '')
    if (para === '') {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('')
      continue
    }
    let line = ''
    let used = 0
    for (const ch of para) {
      const c = (ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1
      if (used + c > w) {
        out.push(line)
        if (out.length >= maxLines) {
          cutOff = true
          break outer
        }
        line = ''
        used = 0
      }
      line += ch
      used += c
    }
    out.push(line)
    if (out.length >= maxLines && p < paras.length - 1 && paras.slice(p + 1).some(x => x.trim() !== '')) {
      cutOff = true
      break
    }
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  if (out.length > maxLines) {
    out.length = maxLines
    cutOff = true
  }
  if (cutOff && out.length > 0) {
    const last = out[out.length - 1]!
    out[out.length - 1] = (cells(last) > w - 1 ? clip(last, w - 1).replace(/…$/, '') : last) + '…'
  }
  return out.length > 0 ? out : ['']
}

/**
 * 패널에 그릴 읽기용 글. 패널은 마크다운을 그리지 못하므로 꾸밈 기호만 걷어 낸다:
 * 굵게(**·__)·백틱·제목(#)은 지우고, 글머리표(- *)는 •로, 번호 목록은 그대로 둔다. 줄바꿈은 건드리지 않는다.
 */
export function plain(text: string): string {
  return text
    .split('\n')
    .map(line =>
      line
        .replace(/^(\s*)#{1,6}\s+/, '$1')
        .replace(/^(\s*)[-*]\s+/, '$1• ')
        .replace(/\*\*([^*\n]+)\*\*/g, '$1')
        .replace(/__([^_\n]+)__/g, '$1')
        .replace(/`([^`\n]+)`/g, '$1'),
    )
    .join('\n')
}

/** 답글 줄에 보일 한 줄 요약: 꾸밈 기호를 걷어 낸 글의 첫 줄(빈 줄 제외). */
export function summaryOf(text: string): string {
  for (const line of plain(text).split('\n')) {
    const t = line.trim()
    if (t !== '') return t.replace(/^•\s+/, '')
  }
  return ''
}

/**
 * 상세 보기용 줄 접기. 띄어쓰기에서 끊고(그 폭보다 긴 낱말만 중간에서 자른다), 문단 사이 빈 줄은 하나만 남기며,
 * 목록 항목(• - 1. 1))의 이어지는 줄은 글머리표 뒤에 맞춘다. 줄 수 제한은 없다(쪽 나눔은 그리는 쪽이 한다).
 */
export function wrapText(text: string, width: number): string[] {
  const w = Math.max(6, width)
  const out: string[] = []
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const para = raw.replace(/\s+$/, '')
    if (para.trim() === '') {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('')
      continue
    }
    const lead = /^(\s*(?:[•\-*]|\d+[.)])\s+|\s+)/.exec(para)?.[1] ?? ''
    const hang = ' '.repeat(Math.min(cells(lead), Math.floor(w / 3)))
    let line = ''
    let used = 0
    const flush = () => {
      out.push(line.replace(/\s+$/, ''))
      line = hang
      used = cells(hang)
    }
    for (const word of para.split(/(?<= )/)) {
      const cw = cells(word.replace(/ +$/, ''))
      if (used > cells(hang) && used + cw > w) flush()
      if (cw > w - used) {
        // 그 폭보다 긴 낱말: 글자 단위로 자른다.
        for (const ch of word) {
          const c = (ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1
          if (used + c > w) flush()
          line += ch
          used += c
        }
      } else {
        line += word
        used += cells(word)
      }
    }
    out.push(line.replace(/\s+$/, ''))
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out.length > 0 ? out : ['']
}

/** 답글 줄 요약의 글자 수 상한(노드 제목과 같은 감각) */
export const REPLY_TITLE_MAX = 15
/** 그 글자 수 안으로 자른다(넘치면 끝에 …) */
export const shortTitle = (text: string): string => {
  const chars = [...text.trim()]
  return chars.length > REPLY_TITLE_MAX ? chars.slice(0, REPLY_TITLE_MAX).join('') + '…' : chars.join('')
}
/** 트리의 답글 줄에 보일 글: 요약 제목이 있으면 그것, 없으면 글 앞머리. 어느 쪽이든 15자 안으로. */
export const replyLabel = (r: PtreeReply): string => shortTitle(r.title ?? summaryOf(r.text))

// ---------- 색 구성 ----------

/** work = 작업 중(반짝이는) 표식·제목의 색, done = 완료 표식의 색. 없으면 색 없이 굵기·밑줄로만 가른다. */
export type Palette = { work?: string; done?: string }
export function paletteOf(name: string): Palette {
  if (name === 'colorblind') return { work: '#56B4E9', done: 'subtle' } // 색각 보정: 하늘색(적록 색각에서도 구분되는 Okabe–Ito 색)
  if (name === 'mono') return {}
  return { work: 'claude', done: 'subtle' }
}

// ---------- 정리 담당의 출력 읽기·검사 ----------

/** 정리 담당이 낸 글(`질문요약: … / 답요약: … / 본문:` 꼴)을 읽는다. 못 읽은 칸은 비운다. */
export function parseOrganized(out: string): { askTitle?: string; title?: string; body?: string } {
  const text = out.replace(/\r/g, '')
  const pick = (name: string) => {
    const m = new RegExp('^[ \\t>*-]*' + name + '[*_]*\\s*[:：][*_]*[ \\t]*(.+)$', 'm').exec(text)
    return m ? plain(m[1]!).replace(/^["\u201c\u2018'<]+|["\u201d\u2019'>.]+$/g, '').trim() : ''
  }
  const askTitle = pick('질문요약')
  const title = pick('답요약')
  const at = /^[ \t>*-]*본문[*_]*\s*[:：][*_]*[ \t]*$/m.exec(text)
  const body = at ? text.slice(at.index + at[0].length).trim() : ''
  return { ...(askTitle ? { askTitle } : {}), ...(title ? { title } : {}), ...(body ? { body } : {}) }
}

/** 요약 제목으로 쓸 만한가: 비어 있지 않고, 15자 이내이고, 원문 앞머리를 그대로 베낀 것이 아니다. */
export function goodTitle(title: string | undefined, source: string): boolean {
  if (!title) return false
  const n = [...title].length
  if (n === 0 || n > REPLY_TITLE_MAX) return false
  const head = plain(source).replace(/\s+/g, ' ').trim()
  return !(n >= 8 && head.startsWith(title))
}

const wordsOf = (text: string): string[] =>
  plain(text)
    .split(/\s+/)
    .map(w => w.replace(/^[•\-*\d.)(\[\]"'“”‘’,:;]+|[.)(\[\]"'“”‘’,:;!?]+$/g, ''))
    .filter(w => [...w].length >= 2)

/**
 * 다듬은 본문이 원문의 내용을 지켰나: 원문의 낱말 90% 이상이 그대로 있고, 길이가 1.5배를 넘지 않는다.
 * 정리 담당은 형식만 고쳐야 한다 — 내용을 빼거나 지어내면 그 본문은 버리고 원문을 둔다.
 */
export function keepsContent(source: string, tidied: string): boolean {
  const words = wordsOf(source)
  if (words.length === 0) return tidied.trim() !== ''
  const hay = plain(tidied)
  const kept = words.filter(w => hay.includes(w)).length
  return kept / words.length >= 0.9 && [...tidied].length <= [...source].length * 1.5 + 80
}

/** 상세 보기에 펼친 답글의 줄 표식을 깜빡이는 시간(펼치거나 쪽을 넘긴 뒤부터). 그 뒤로는 밑줄만 남는다 — 열어 둔 채 두어도 끝없이 다시 그리지 않게. */
export const DETAIL_BLINK_MS = 10 * 60_000
export const isDetailBlinking = (detail: { at?: number } | undefined, now: number): boolean =>
  detail?.at !== undefined && now - detail.at < DETAIL_BLINK_MS
