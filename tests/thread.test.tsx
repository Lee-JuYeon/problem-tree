// 문답 스레드: 답글 저장(노드 행의 thread) · 답 대기 · Claude 답 붙이기 · 패널 표시 · GC 제외.
import { expect, test } from 'claude-code/testing'
import { boot, start, call, turnStart, nodeIds, nodeOf, mountPane } from './harness'
import { OPTS, peek } from './peek'
import * as view from '../hooks/lib/view'
import { isLoopback } from '../hooks/lib/organizer'
import type { PtreeNode, PtreeReply } from '../types'

const addId = async ($: any, store: any, title: string): Promise<string> => {
  const before = new Set(nodeIds(store))
  await call($, 'add_problem', { title })
  return nodeIds(store).find(id => !before.has(id))!
}
const prompts = (on: any): string[] => {
  const sent: string[] = []
  on('prompt.submit', ((_: any, e: any) => {
    sent.push(String(e.text))
    return { text: String(e.text) }
  }) as any)
  return sent
}
const texts = async ($: any): Promise<string[]> => {
  const ui = await mountPane($)
  const found = await ui.findAll({ type: 'Text' })
  await ui.unmount()
  return found.map((t: any) => t.text ?? '')
}

test('T1: view — 답글 id·답 대기·답 뽑기(순수함수)', () => {
  const n = { id: 'ab12', thread: [] } as unknown as PtreeNode
  expect(view.nextReplyId(n)).toBe('ab12.1')
  n.thread = [
    { id: 'ab12.1', by: 'user', text: 'q1', at: 1 },
    { id: 'ab12.2', parent: 'ab12.1', by: 'claude', text: 'a1', at: 2 },
    { id: 'ab12.5', parent: 'ab12.2', by: 'user', text: 'q2', at: 3 },
  ]
  expect(view.nextReplyId(n)).toBe('ab12.6')
  expect(view.waitingReplies(n).map(r => r.id)).toEqual(['ab12.5'])
  expect(view.isReplyId('ab12.5')).toBe(true)
  expect(view.isReplyId('ab12')).toBe(false)
  expect(view.replyNodeId('n-1.12')).toBe('n-1')
  // 줄 맨 앞의 [답글id]만 답으로 본다. 그 꼴이 없는 보통 답변은 빈 목록.
  expect(view.parseAnswers('그냥 답변이다. [ab12.5] 는 줄 중간이라 아님')).toEqual([])
  expect(view.parseAnswers('머리말\n[ab12.5] 첫 답\n이어지는 줄\n[n-1.2]   둘째 답')).toEqual([
    { id: 'ab12.5', text: '첫 답\n이어지는 줄' },
    { id: 'n-1.2', text: '둘째 답' },
  ])
  expect(view.parseAnswers('[1] 번호 목록은 답글 id가 아니다\n[ab12] 노드 id도 아니다')).toEqual([])
})

// 테스트의 $는 플러그인 함수에 넘길 수 없다(호스트 규칙). 그래서 사람이 하듯 패널로 몬다:
// 그 줄의 버튼을 눌러(Enter) 커서를 두고, 맨 아래 입력칸에 써서 제출한다.
const press = async ($: any, key: string) => {
  const ui = await mountPane($)
  await ui.press({ key } as any)
  await ui.unmount()
}
const reply = async ($: any, text: string) => {
  const ui = await mountPane($)
  await ui.input({ key: 'reply', text, kind: 'submit' } as any)
  await ui.unmount()
}
const done = ($: any, answer: string, agentId?: string) =>
  ($ as any).turn.complete({ turnId: 't1', reason: 'answer', answer, durationMs: 0, isAborted: false, ...(agentId ? { agentId } : {}) })

test('T2: 답글은 커서가 놓인 노드 행의 thread에만 쌓이고, 한 번 보낸 답글은 다시 안 나간다', async ($, on) => {
  const { store } = boot(on)
  const sent = prompts(on)
  await start($)
  const a = await addId($, store, '문제A')
  const b = await addId($, store, '문제B')
  await reply($, '커서 없이 쓴 글') // 커서를 어디에도 안 뒀으면 무시
  expect(nodeOf(store, a)?.thread).toBeUndefined()
  expect(sent.length).toBe(0)

  await press($, 'n:' + a)
  await reply($, '   ') // 빈 글은 무시
  await reply($, '  첫 물음  ')
  const t = nodeOf(store, a)!.thread!
  expect(t.map((r: PtreeReply) => [r.id, r.parent, r.by, r.text])).toEqual([[`${a}.1`, undefined, 'user', '첫 물음']])
  expect(nodeOf(store, b)?.thread).toBeUndefined() // 다른 노드 행은 안 건드린다
  expect(sent.length).toBe(1)
  expect(sent[0]).toContain(`[${a}.1] 문제 "문제A"(${a}) 에 단 답글: 첫 물음`)
  expect(typeof t[0]!.askedAt).toBe('number')

  // 답글의 답글: 그 답글 줄에 커서를 두고 쓴다. 앞서 보낸 답글은 다시 나가지 않는다.
  await press($, 'r:' + `${a}.1`)
  await reply($, '이어서')
  expect(nodeOf(store, a)!.thread!.map((r: PtreeReply) => [r.id, r.parent])).toEqual([[`${a}.1`, undefined], [`${a}.2`, `${a}.1`]])
  expect(sent.length).toBe(2)
  expect(sent[1]).toContain(`[${a}.2] 문제 "문제A"(${a}) › 사용자: "첫 물음" 에 단 답글: 이어서`)
  expect(sent[1]!.includes(`[${a}.1]`)).toBe(false)
})

test('T3: 메인 턴 답변의 [답글id] 줄만 그 답글 밑에 붙는다(한 번만), 보통 턴·에이전트 턴은 무동작', async ($, on) => {
  const { store } = boot(on)
  prompts(on)
  await start($)
  const a = await addId($, store, '문제A')
  await press($, 'n:' + a)
  await reply($, '물음')
  const nodeSets = () => store.sets.filter(x => x.key.startsWith('node:')).length
  await turnStart($, 't1')
  const before = nodeSets()
  await done($, '아무 표식 없는 보통 답변')
  expect(nodeSets()).toBe(before) // 보통 턴은 노드 쓰기 0
  await done($, `[${a}.1] 에이전트의 답`, 'ag1')
  expect(nodeOf(store, a)!.thread!.length).toBe(1) // 에이전트 턴의 답변은 안 붙는다
  await done($, `[${a}.1] 답이다\n[zzzz.1] 없는 노드\n[${a}.7] 없는 답글`)
  expect(nodeOf(store, a)!.thread!.map((r: PtreeReply) => [r.id, r.parent, r.by, r.text])).toEqual([
    [`${a}.1`, undefined, 'user', '물음'],
    [`${a}.2`, `${a}.1`, 'claude', '답이다'],
  ])
  expect(view.waitingReplies(nodeOf(store, a)!)).toEqual([])
  await done($, `[${a}.1] 같은 답을 또`) // 이미 답한 답글엔 다시 안 붙는다
  await done($, `[${a}.2] Claude 답글에 대한 Claude 답`) // 사용자 답글에만 붙는다
  expect(nodeOf(store, a)!.thread!.length).toBe(2)
})

test('T4: 패널 — 답 대기 모래시계, 펼치면 스레드(💬)와 커서, 맨 아래 입력칸, 다시 누르면 접힘', async ($, on) => {
  const { store } = boot(on)
  prompts(on)
  await start($)
  const a = await addId($, store, '문제A')
  expect((await texts($)).some(t => /[⌛⏳]/.test(t))).toBe(false)
  await press($, 'n:' + a) // 펼침 + 커서
  expect((await texts($)).some(t => t.includes(view.CURSOR))).toBe(true)
  await reply($, '물음이다')
  const opened = await texts($)
  expect(opened.some(t => t.includes('💬') || t.includes(view.CURSOR))).toBe(true)
  expect(opened.some(t => t.includes('물음이다'))).toBe(true)
  expect(opened.some(t => /[⌛⏳]/.test(t))).toBe(true) // 답 대기 모래시계

  await done($, `[${a}.1] 답이다`)
  const answered = await texts($)
  expect(answered.some(t => t.includes('답이다'))).toBe(true)
  expect(answered.some(t => /[⌛⏳]/.test(t))).toBe(false) // 답이 달리면 사라진다

  const ui = await mountPane($)
  expect(await ui.find({ type: 'Input' } as any)).toBeDefined()
  await ui.unmount()
  await press($, 'n:' + a) // 다시 누르면 접힌다
  expect((await texts($)).some(t => t.includes('물음이다'))).toBe(false)
})

test('T5: 문답이 달린 완료 노드는 30일 GC에서 빠진다', () => {
  const day = view.DAY
  const base = { status: 'resolved', createdAt: 0, touchedAt: 0, resolvedAt: 0, reopenCount: 0, history: [] }
  const nodes = {
    plain: { ...base, id: 'plain', title: 'p' },
    talk: { ...base, id: 'talk', title: 't', thread: [{ id: 'talk.1', by: 'user', text: 'q', at: 0 }] },
    kid: { ...base, id: 'kid', title: 'k', parent: 'talk' },
  } as unknown as Record<string, PtreeNode>
  expect([...view.gcIds(nodes, 31 * day)].sort()).toEqual(['plain']) // talk 단위(자식 kid 포함)는 남는다
})

test('T6: 답 꼴은 줄머리의 목록 기호·굵게·백틱·빈칸을 눈감아 준다', () => {
  for (const head of ['[ab12.3] ', '  [ab12.3] ', '- [ab12.3] ', '* **[ab12.3]** ', '`[ab12.3]` ', '**[ab12.3]**: '])
    expect(view.parseAnswers('머리말\n' + head + '답이다')).toEqual([{ id: 'ab12.3', text: '답이다' }])
})

test('T7: 이 세션이 보낸 답글의 답만 붙는다 — 보내지 않은 id가 줄머리에 있어도 무시', async ($, on) => {
  const { store } = boot(on)
  prompts(on)
  await start($)
  const a = await addId($, store, '문제A')
  await press($, 'n:' + a)
  await reply($, '물음')
  await turnStart($, 't1')
  // 다른 세션이 보낸(이 세션은 모르는) 답글 id 꼴의 줄: 붙지 않는다.
  await done($, `[${a}.9] 엉뚱한 줄\n[zzzz.1] 다른 노드`)
  expect(nodeOf(store, a)!.thread!.length).toBe(1)
  await done($, `[${a}.1] 진짜 답`)
  expect(nodeOf(store, a)!.thread!.map((r: PtreeReply) => r.text)).toEqual(['물음', '진짜 답'])
  // 답을 받은 뒤에는 같은 id의 줄이 또 와도(인용 등) 더 붙지 않는다.
  await done($, `[${a}.1] 인용된 줄`)
  expect(nodeOf(store, a)!.thread!.length).toBe(2)
})

test('T8: 답이 안 온 답글은 10분 뒤 다음 제출 때 같이 다시 나간다(그 전엔 안 나가고, 저절로도 안 나간다)', async ($, on) => {
  const b = boot(on)
  const { store } = b
  const sent = prompts(on)
  await start($)
  const a = await addId($, store, '문제A')
  await press($, 'n:' + a)
  await reply($, '첫 물음')
  // 답 없이 끊긴 턴: 보낸 표시는 그대로이고 아무것도 다시 나가지 않는다.
  await turnStart($, 't1')
  await ($ as any).turn.complete({ turnId: 't1', reason: 'aborted', answer: '', durationMs: 0, isAborted: true })
  expect(sent.length).toBe(1)
  await b.clock.advance(60_000)
  await reply($, '둘째 물음') // 10분 안: 첫 물음은 다시 안 나간다
  expect(sent.length).toBe(2)
  expect(sent[1]!.includes(`[${a}.1]`)).toBe(false)
  await b.clock.advance(view.WAIT_ANIM_MS + 1)
  await reply($, '셋째 물음') // 10분 뒤: 답 못 받은 앞의 둘이 같이 다시 나간다
  expect(sent.length).toBe(3)
  for (const k of [1, 2, 3]) expect(sent[2]).toContain(`[${a}.${k}]`)
  // 다시 나간 것의 답도 붙는다.
  await turnStart($, 't2')
  await done($, `[${a}.1] 늦은 답`)
  expect(nodeOf(store, a)!.thread!.some((r: PtreeReply) => r.by === 'claude' && r.parent === `${a}.1`)).toBe(true)
})

test('T9: 아주 긴 답글을 펼쳐도 위아래 줄이 그려진다(↑↓로 지나갈 수 있다)', async ($, on) => {
  const bt = boot(on)
  const { store } = bt
  prompts(on)
  await start($)
  const ids: string[] = []
  for (let i = 0; i < 12; i++) {
    ids.push(await addId($, store, '문제' + i))
    await bt.clock.advance(1000) // 만든 순서 = 화면 순서가 되게(같은 시각이면 id 글자순이라 가운데가 보장되지 않는다)
  }
  const mid = ids[5]!
  await press($, 'n:' + mid)
  await reply($, '가'.repeat(900))
  await press($, 'r:' + `${mid}.1`) // 긴 답글을 펼치고 커서를 그 위에
  const ui = await mountPane($)
  const keys = (await ui.findAll({ type: 'Button' } as any)).map((b: any) => b.key)
  await ui.unmount()
  const at = keys.indexOf('r:' + `${mid}.1`)
  expect(at).toBeGreaterThan(0) // 그 답글 위에 줄이 있다(그 노드)
  expect(keys[at - 1]).toBe('n:' + mid)
  expect(at).toBeLessThan(keys.length - 1) // 그 답글 아래에도 줄이 있다(다음 노드)
  expect(String(keys[at + 1]).startsWith('n:')).toBe(true)
})

test('T10: 오래된 답 대기는 멈춘 모래시계 — 주기적 다시 그리기 대상이 아니다', () => {
  const now = 100 * 60_000
  const mk = (askedAt?: number) =>
    ({ a: { id: 'a', status: 'open', thread: [{ id: 'a.1', by: 'user', text: 'q', at: 0, ...(askedAt !== undefined ? { askedAt } : {}) }] } }) as unknown as Record<string, PtreeNode>
  expect(view.hasFreshWaiting(mk(now - 60_000), now)).toBe(true)
  expect(view.hasFreshWaiting(mk(now - view.WAIT_ANIM_MS - 1), now)).toBe(false)
  expect(view.hasFreshWaiting(mk(undefined), now)).toBe(false)
})

test('T11: 답글 입력칸은 쓰는 글 길이만큼 키가 자라고(최대까지), 보내면 기본으로 돌아온다', async ($, on) => {
  const { store } = boot(on)
  prompts(on)
  await start($)
  const a = await addId($, store, '문제A')
  await press($, 'n:' + a)
  expect(view.inputLines('한 줄', 44)).toBe(1)
  expect(view.inputLines('가'.repeat(60), 44)).toBe(3) // 120칸 / 44칸
  expect(view.inputLines('a\nb\nc', 44)).toBe(3)
  const rowsNow = async () => {
    const ui = await mountPane($)
    const el: any = await ui.find({ type: 'Input' } as any)
    await ui.unmount()
    return el?.props?.rows ?? el?.rows
  }
  expect(await rowsNow()).toBe(2)
  const ui = await mountPane($)
  await ui.input({ key: 'reply', text: '가'.repeat(120), kind: 'change' } as any) // 240칸 / 입력칸 폭 36칸(패널 40칸 - 테두리·여백 4) → 7줄
  await ui.unmount()
  expect(await rowsNow()).toBe(7)
  const ui2 = await mountPane($)
  await ui2.input({ key: 'reply', text: '가'.repeat(2000), kind: 'change' } as any) // 아주 길어도 최대까지만
  await ui2.unmount()
  expect(await rowsNow()).toBeLessThanOrEqual(view.INPUT_MAX)
  await reply($, '가'.repeat(120))
  expect(await rowsNow()).toBe(2)
})

test('T12: 답글의 줄바꿈(문단·번호 목록)을 살려 접는다 — 넘치면 마지막 줄 끝에 …', () => {
  expect(view.wrapLines('한 줄', 20, 5)).toEqual(['한 줄'])
  expect(view.wrapLines('1. 첫째\n2. 둘째\n\n\n문단', 20, 9)).toEqual(['1. 첫째', '2. 둘째', '', '문단'])
  expect(view.wrapLines('가나다라마바사', 6, 9)).toEqual(['가나다', '라마바', '사']) // 한글은 2칸
  expect(view.wrapLines('a\nb\nc\nd', 10, 2)).toEqual(['a', 'b…'])
  expect(view.wrapLines('가'.repeat(40), 10, 2)).toEqual(['가가가가가', '가가가가…'])
  expect(view.wrapLines('', 10, 3)).toEqual([''])
})

test('T13: 패널에서 답글을 달면 그 노드가 작업 대상(포인터)이 되고, 펼친 답은 줄바꿈대로 여러 줄로 보인다', OPTS, async ($, on) => {
  const { store } = boot(on)
  prompts(on)
  await start($)
  const a = await addId($, store, '문제A')
  const b = await addId($, store, '문제B')
  await call($, 'focus_problem', { nodeId: b })
  expect((await peek($)).pointer.node).toBe(b)
  await press($, 'n:' + a)
  await reply($, '물음')
  expect((await peek($)).pointer.node).toBe(a) // 답글을 단 노드로 포인터가 옮겨 온다
  await turnStart($, 't1')
  await done($, `[${a}.1] **요약** 한 줄\n1. 첫째 항목\n- \`둘째\` 항목`)
  // 새로 달린 답은 누르지 않아도 펼쳐져 있고 커서가 그 위에 있다.
  const shown = await texts($)
  expect(shown).toContain(' 요약 한 줄') // 첫 줄은 트리의 요약 줄이 된다(꾸밈 기호는 걷어 낸다)
  for (const line of ['1. 첫째 항목', '• 둘째 항목']) expect(shown).toContain(line) // 본문은 상세 보기에
})

test('T14: 작업 중인 노드는 커서가 놓여도 반짝이는 표식을 유지한다(▶️로 덮지 않는다)', async ($, on) => {
  const { store } = boot(on)
  prompts(on)
  await start($)
  const a = await addId($, store, '문제A')
  await press($, 'n:' + a) // 커서를 그 노드에
  expect((await texts($)).some(t => t.includes(view.CURSOR))).toBe(true)
  await call($, 'focus_problem', { nodeId: a })
  await turnStart($, 't1') // 그 노드가 작업 중(반짝임)
  const lit = await texts($)
  expect(lit.some(t => t.includes(view.CURSOR))).toBe(false)
  expect(lit.some(t => /^[○◐●] $/.test(t))).toBe(true)
})

test('T15: 상세 보기용 줄 접기 — 띄어쓰기에서 끊고, 목록의 이어지는 줄은 글머리표 뒤에 맞춘다', () => {
  expect(view.wrapText('가나 다라 마바 사아', 10)).toEqual(['가나 다라', '마바 사아'])
  expect(view.wrapText('• 가나 다라 마바 사아', 12)).toEqual(['• 가나 다라', '  마바 사아'])
  expect(view.wrapText('1. abc def ghi', 9)).toEqual(['1. abc', '   def', '   ghi'])
  expect(view.wrapText('문단1\n\n\n문단2', 20)).toEqual(['문단1', '', '문단2'])
  expect(view.wrapText('abcdefghijklmn', 6)).toEqual(['abcdef', 'ghijkl', 'mn']) // 폭보다 긴 낱말만 중간에서 자른다
  expect(view.summaryOf('\n**요약 한 줄**\n- 본문')).toBe('요약 한 줄')
  expect(view.summaryOf('- 첫 항목\n둘째')).toBe('첫 항목')
})

test('T16: 답글은 트리에 한 줄 요약으로만 보이고, 그 줄에서 Enter를 누르면 전문이 입력칸 위에 펼쳐진다(쪽 넘김 → 닫힘)', async ($, on) => {
  const { store } = boot(on)
  prompts(on)
  await start($)
  const a = await addId($, store, '문제A')
  await press($, 'n:' + a)
  await reply($, '물음')
  await turnStart($, 't1')
  const body = Array.from({ length: 40 }, (_, i) => `${i + 1}. 본문 ${i + 1}째 줄`).join('\n')
  await done($, `[${a}.1] 한 줄 요약\n${body}`)
  // 새 답은 상세 보기에 바로 펼쳐진다: 트리에는 요약 한 줄, 상세에는 본문.
  let shown = await texts($)
  expect(shown).toContain(' 한 줄 요약')
  expect(shown.some(t => t.includes('💬 Claude의 답') && t.includes('1/'))).toBe(true)
  expect(shown).toContain('1. 본문 1째 줄')
  expect(shown).not.toContain('40. 본문 40째 줄') // 한 쪽에 다 안 들어간다
  // 입력칸과 트리는 그대로 있다.
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Input' } as any)).toBeDefined()
  const keys = (await ui.findAll({ type: 'Button' } as any)).map((b: any) => b.key)
  await ui.unmount()
  expect(keys).toContain('n:' + a)
  expect(keys).toContain('r:' + `${a}.2`)
  // 같은 줄에서 Enter를 거듭 누르면 끝 쪽까지 넘어가고, 그 다음엔 닫힌다.
  let sawLast = false
  for (let i = 0; i < 12; i++) {
    await press($, 'r:' + `${a}.2`)
    shown = await texts($)
    if (shown.includes('40. 본문 40째 줄')) sawLast = true
    if (!shown.some(t => t.includes('💬 Claude의 답'))) break
  }
  expect(sawLast).toBe(true)
  expect(shown.some(t => t.includes('💬 Claude의 답'))).toBe(false) // 닫혔다
  expect(shown).toContain(' 한 줄 요약') // 트리의 요약 줄은 남는다
  // 내 답글 줄에서 Enter: 내 글이 펼쳐진다.
  await press($, 'r:' + `${a}.1`)
  expect((await texts($)).some(t => t.includes('💬 내 답글'))).toBe(true)
})

test('T17: 상세 보기를 펼친 채로도 긴 트리를 위아래로 끝까지 지나갈 수 있다', async ($, on) => {
  const bt = boot(on)
  const { store } = bt
  prompts(on)
  await start($)
  const ids: string[] = []
  for (let i = 0; i < 25; i++) {
    ids.push(await addId($, store, '문제' + i))
    await bt.clock.advance(1000)
  }
  await press($, 'n:' + ids[3]!)
  await reply($, '가'.repeat(600))
  await press($, 'r:' + `${ids[3]}.1`) // 긴 답글을 상세 보기에
  expect((await texts($)).some(t => t.includes('💬 내 답글'))).toBe(true)
  // 줄 순서: 노드 0~3, 그 답글, 노드 4~24. 커서를 어느 노드에 두든 바로 위·아래 줄의 버튼이 그려져 있어야 한다.
  const order = ['n:' + ids[0], 'n:' + ids[1], 'n:' + ids[2], 'n:' + ids[3], 'r:' + `${ids[3]}.1`, ...ids.slice(4).map(x => 'n:' + x)]
  // 커서는 지금 답글 줄(4번째)에 있다. 사람이 ↑↓로 가듯 이웃 줄로만 옮긴다: 끝까지 내려갔다가 맨 위까지 올라온다.
  // 이웃 줄의 버튼이 안 그려져 있으면 press가 실패한다 = 그 줄을 지나갈 수 없다는 뜻.
  const visit = [...order.slice(5), ...order.slice(0, order.length - 1).reverse()]
  for (const key of visit) {
    await press($, key) // 커서를 그 줄로
    if (key.startsWith('n:')) await press($, key) // 노드는 한 번 더 눌러 펼침 상태를 되돌린다(커서는 그대로)
    const at = order.indexOf(key)
    const ui = await mountPane($)
    const keys = (await ui.findAll({ type: 'Button' } as any)).map((b: any) => b.key)
    await ui.unmount()
    if (at > 0) expect(keys, `${key} 위`).toContain(order[at - 1])
    if (at + 1 < order.length) expect(keys, `${key} 아래`).toContain(order[at + 1])
  }
})

test('T18: 답글 줄은 노드와 같은 가지 선으로 그린다 — 답글의 답글은 그 가지 밑에, 하위 노드가 있으면 가지가 이어진다', async ($, on) => {
  const bt = boot(on)
  const { store } = bt
  prompts(on)
  await start($)
  const a = await addId($, store, '문제A')
  await bt.clock.advance(1000)
  await call($, 'add_problem', { title: '하위노드', parentId: a })
  await press($, 'n:' + a)
  await reply($, '첫 물음')
  await turnStart($, 't1')
  await done($, `[${a}.1] 답 요약\n본문`)
  // 커서는 새 답(a.2)에 있다 → 그 줄의 표식은 ▶️, 나머지 답글은 💬.
  const shown = await texts($)
  const at = shown.indexOf('├─') // 첫 물음: 뒤에 하위 노드가 이어지므로 ├─
  expect(at).toBeGreaterThan(-1)
  expect(shown[at + 1]).toBe('💬')
  expect(shown[at + 2]).toBe(' 첫 물음')
  expect(shown).toContain('│ └─') // 그 답글의 답글: 한 단 안쪽, 마지막이라 └─
  expect(shown).toContain(' 답 요약')
  expect(shown.some(t => t === '└─○ ')).toBe(true) // 하위 노드가 가지를 닫는다
})

// ---------- 정리 담당(호출 에이전트) ----------
const ORGANIZED = (ask: string, title: string, body: string) => `질문요약: ${ask}\n답요약: ${title}\n본문:\n${body}`
/** 정리 담당이 부르는 모델들을 흉내 낸다. claude/local = 그 모델이 낼 글(없으면 실패). 부른 기록을 돌려준다. */
const models = (on: any, reply: { claude?: string; local?: string }) => {
  const calls: { who: 'claude' | 'local'; model?: string; url?: string }[] = []
  on('model.complete', ((_: any, e: any) => {
    calls.push({ who: 'claude', model: e.model })
    return { value: reply.claude !== undefined ? { isAnswered: true, text: reply.claude, usage: {} } : { isAnswered: false, reason: 'empty-reply' } }
  }) as any)
  on('http.fetch', ((_: any, e: any) => {
    calls.push({ who: 'local', url: e.url })
    if (reply.local === undefined) return { value: { status: 500, ok: false, headers: {}, text: '' } }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ choices: [{ message: { content: reply.local } }] }) } }
  }) as any)
  return calls
}
/** 정리는 턴 끝을 붙잡지 않고 뒤에서 돈다 → 끝날 때까지 잠깐 기다린다. */
const settle = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise(r => (globalThis as any).setTimeout(r, 5))
}
const ASK = '입력칸에 글을 길게 쓰면 중간부터 화면에서 사라지는 문제가 있어'
const ANSWER = '원인을 찾아서 고쳤어. 패널이 다시 그려질 때 입력칸이 비워졌어. 쓰던 글을 기억해 두게 했어.'
const TIDY = '원인을 찾아서 고쳤어.\n\n1. 패널이 다시 그려질 때 입력칸이 비워졌어.\n2. 쓰던 글을 기억해 두게 했어.'
const ask1 = async ($: any, store: any) => {
  const a = await addId($, store, '문제A')
  await press($, 'n:' + a)
  await reply($, ASK)
  await turnStart($, 't1')
  await done($, `[${a}.1] ${ANSWER}`)
  return a
}

test('T19: 정리 담당(기본 = Claude Sonnet)이 두 답글에 15자 요약 제목을 붙이고 본문을 다듬는다 — 메인 Claude에게는 형식을 시키지 않는다', async ($, on) => {
  expect(view.shortTitle('가'.repeat(15))).toBe('가'.repeat(15))
  expect(view.shortTitle('가'.repeat(16))).toBe('가'.repeat(15) + '…')
  const { store } = boot(on)
  const sent = prompts(on)
  const calls = models(on, { claude: ORGANIZED('입력칸 글 사라짐', '원인 찾아 고침', TIDY) })
  await start($)
  const a = await addId($, store, '문제A')
  await press($, 'n:' + a)
  await reply($, ASK)
  expect(await texts($)).toContain(' 입력칸에 글을 길게 쓰면 중…') // 정리 전: 글 앞 15자(빈칸 포함)
  expect(sent[0]!.includes('요약')).toBe(true) // "요약은 정리 담당이 한다"는 안내뿐
  expect(sent[0]!.includes('15자')).toBe(false) // 메인 Claude에게 제목·형식을 시키지 않는다
  await turnStart($, 't1')
  await done($, `[${a}.1] ${ANSWER}`)
  await settle(() => nodeOf(store, a)!.thread!.every((r: PtreeReply) => r.title !== undefined))
  expect(calls).toEqual([{ who: 'claude', model: 'sonnet' }])
  expect(nodeOf(store, a)!.thread!.map((r: PtreeReply) => [r.id, r.title, r.text])).toEqual([
    [`${a}.1`, '입력칸 글 사라짐', ASK],
    [`${a}.2`, '원인 찾아 고침', TIDY],
  ])
  const shown = await texts($)
  expect(shown).toContain(' 입력칸 글 사라짐')
  expect(shown).toContain(' 원인 찾아 고침')
})

test('T20: 기준에 못 미친 정리 결과는 버린다 — 긴 제목·베낀 제목은 안 쓰고, 내용을 덜어 낸 본문은 원문을 둔다', async ($, on) => {
  expect(view.goodTitle('입력칸 글 사라짐', ASK)).toBe(true)
  expect(view.goodTitle('가'.repeat(16), ASK)).toBe(false) // 15자 초과
  expect(view.goodTitle('입력칸에 글을 길게', ASK)).toBe(false) // 글 앞머리를 그대로 베낌
  expect(view.goodTitle('', ASK)).toBe(false)
  expect(view.keepsContent(ANSWER, TIDY)).toBe(true)
  expect(view.keepsContent(ANSWER, '원인을 찾아서 고쳤어.')).toBe(false) // 내용을 덜어 냄
  expect(view.parseOrganized('- **질문요약**: "가나다"\n답요약： 라마바.\n본문:\n한 줄')).toEqual({ askTitle: '가나다', title: '라마바', body: '한 줄' })
  const { store } = boot(on)
  prompts(on)
  models(on, { claude: ORGANIZED('입력칸에 글을 길게 쓰면 중간부터 사라짐', '원인 찾아 고침', '고쳤어.') })
  await start($)
  const a = await ask1($, store)
  await settle(() => nodeOf(store, a)!.thread![1]!.title !== undefined)
  const t = nodeOf(store, a)!.thread!
  expect(t[0]!.title).toBeUndefined() // 15자를 넘긴 제목은 안 쓴다
  expect(t[1]!.title).toBe('원인 찾아 고침')
  expect(t[1]!.text).toBe(ANSWER) // 내용을 덜어 낸 본문은 버리고 원문 그대로
})

test('T21: 정리 담당 설정 — 로컬 먼저(기준 미달이면 Claude) / 로컬만 / 이 컴퓨터 밖 주소로는 안 보낸다', async ($, on) => {
  expect(isLoopback('http://127.0.0.1:11434')).toBe(true)
  expect(isLoopback('http://localhost:8080/')).toBe(true)
  expect(isLoopback('http://[::1]:8080')).toBe(true)
  expect(isLoopback('https://api.example.com')).toBe(false)
  expect(isLoopback('http://127.0.0.1.evil.com')).toBe(false)
  expect(isLoopback('http://localhost@evil.com')).toBe(false)
  const good = ORGANIZED('입력칸 글 사라짐', '원인 찾아 고침', TIDY)
  const run = async (config: Record<string, unknown>, reply: { claude?: string; local?: string }) => {
    const { store } = boot(on, { config })
    prompts(on)
    const calls = models(on, reply)
    await start($)
    const a = await ask1($, store)
    await settle(() => calls.length >= 1 && nodeOf(store, a)!.thread![1]!.title !== undefined)
    await new Promise(r => (globalThis as any).setTimeout(r, 20))
    return { who: calls.map(c => c.who), t: nodeOf(store, a)!.thread! as PtreeReply[] }
  }
  const local = { localUrl: 'http://127.0.0.1:11434', localModel: 'gemma' }
  // 로컬 먼저: 로컬이 기준에 맞으면 Claude를 부르지 않는다.
  const r = await run({ organizer: 'auto', ...local }, { local: good, claude: good })
  expect(r.who).toEqual(['local'])
  expect(r.t[0]!.title).toBe('입력칸 글 사라짐')
})

test('T22: 로컬이 기준 미달이면 Claude가 다시 한다(로컬 먼저) — 로컬만이면 쓸 수 있는 칸만 쓴다', async ($, on) => {
  const good = ORGANIZED('입력칸 글 사라짐', '원인 찾아 고침', TIDY)
  const bad = ORGANIZED('가'.repeat(20), '로컬이 붙인 제목', TIDY)
  const { store } = boot(on, { config: { organizer: 'auto', localUrl: 'http://127.0.0.1:11434', localModel: 'gemma' } })
  prompts(on)
  const calls = models(on, { local: bad, claude: good })
  await start($)
  const a = await ask1($, store)
  await settle(() => nodeOf(store, a)!.thread![0]!.title !== undefined)
  expect(calls.map(c => c.who)).toEqual(['local', 'claude'])
  expect(nodeOf(store, a)!.thread!.map((r: PtreeReply) => r.title)).toEqual(['입력칸 글 사라짐', '원인 찾아 고침'])
})

test('T23: 로컬만 — 기준 미달이어도 Claude를 부르지 않고, 이 컴퓨터 밖 주소면 아예 보내지 않는다', async ($, on) => {
  const bad = ORGANIZED('가'.repeat(20), '로컬이 붙인 제목', TIDY)
  const { store } = boot(on, { config: { organizer: 'local', localUrl: 'http://127.0.0.1:11434', localModel: 'gemma' } })
  prompts(on)
  const calls = models(on, { local: bad, claude: 'x' })
  await start($)
  const a = await ask1($, store)
  await settle(() => nodeOf(store, a)!.thread![1]!.title !== undefined)
  expect(calls.map(c => c.who)).toEqual(['local'])
  expect(nodeOf(store, a)!.thread!.map((r: PtreeReply) => r.title)).toEqual([undefined, '로컬이 붙인 제목'])
})

test('T24: 저장된 주소가 이 컴퓨터 밖이면 로컬 호출을 하지 않는다', async ($, on) => {
  const { store } = boot(on, { config: { organizer: 'local', localUrl: 'https://api.example.com', localModel: 'gemma' } })
  prompts(on)
  const calls = models(on, { local: 'x', claude: 'x' })
  await start($)
  const a = await ask1($, store)
  await new Promise(r => (globalThis as any).setTimeout(r, 60))
  expect(calls).toEqual([])
  expect(nodeOf(store, a)!.thread![1]!.title).toBeUndefined()
  expect(nodeOf(store, a)!.thread![1]!.text).toBe(ANSWER)
})

test('T25: 상세 보기에 펼친 답글은 트리의 그 줄 표식이 깜빡인다(다른 답글 줄은 그대로)', async ($, on) => {
  const bt = boot(on)
  const { store } = bt
  prompts(on)
  await start($)
  const a = await addId($, store, '문제A')
  await press($, 'n:' + a)
  await reply($, '첫 물음')
  await reply($, '둘째 물음') // 커서는 노드에 있다 → 둘 다 노드 바로 밑
  await press($, 'r:' + `${a}.1`) // 첫 물음을 상세 보기에(커서도 그 줄)
  const iconsAt = async () => {
    const shown = await texts($)
    const i1 = shown.indexOf(' 첫 물음')
    const i2 = shown.indexOf(' 둘째 물음')
    return [shown[i1 - 1], shown[i2 - 1]]
  }
  const seen = new Set<string>()
  for (let i = 0; i < 4; i++) {
    const [first, second] = await iconsAt()
    seen.add(first!)
    expect(second).toBe('💬') // 펼치지 않은 줄은 깜빡이지 않는다
    await bt.clock.advance(view.FRAME_MS)
  }
  expect([...seen].sort()).toEqual(['  ', view.CURSOR].sort()) // 켜짐(커서 표식)·꺼짐(빈칸)을 번갈아
  await bt.clock.advance(view.DETAIL_BLINK_MS) // 오래 열어 두면 깜빡임을 멈춘다(밑줄만 남는다)
  const still = new Set<string>()
  for (let i = 0; i < 4; i++) {
    still.add((await iconsAt())[0]!)
    await bt.clock.advance(view.FRAME_MS)
  }
  expect([...still]).toEqual([view.CURSOR])
})
