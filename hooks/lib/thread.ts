// (b) THREAD — 문답 고리. 패널에서 단 답글을 Claude에게 보내고, Claude의 답을 그 답글 밑에 단다.
// 영속 쓰기는 ops(→ store 창구)로만, 화면 상태는 session 창구로만 한다.
// "어느 답이 어느 답글의 것인가"는 글자 꼴만으로 정하지 않는다: 이 세션이 보낸 답글(ui.asked)의 id가
// 줄 맨 앞에 `[id]`로 붙은 것만 받는다 — 다른 세션의 턴이나 우연히 그 꼴을 가진 보통 답변은 붙지 않는다.

import type { PtreeNode, PtreeReply } from '../../types'
import { loadTree } from './store'
import { readUi, uiOpen, uiAsked, uiDetailShow } from './session'
import { replyAdd, replyAsked, replyTidy, focus } from './ops'
import { organize } from './organizer'
import * as view from './view'

type Any = any

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s)

/** 답글이 달린 자리를 한 줄로: 문제 "제목" › 사용자: "…" › Claude: "…" */
function chainOf(n: PtreeNode, r: PtreeReply): string {
  const byId = new Map((n.thread ?? []).map(x => [x.id, x]))
  const chain: string[] = []
  const seen = new Set<string>()
  for (let p = r.parent; p !== undefined && !seen.has(p); ) {
    seen.add(p)
    const pr = byId.get(p)
    if (!pr) break
    chain.unshift((pr.by === 'user' ? '사용자: ' : 'Claude: ') + '"' + cut(pr.text, 80) + '"')
    p = pr.parent
  }
  chain.unshift(`문제 "${n.title}"(${n.id})`)
  return chain.join(' › ')
}

/**
 * 답 대기 답글을 모아 Claude에게 프롬프트로 보낸다(턴이 도는 중이면 끝난 뒤에 돈다).
 * 보낸 답글에는 askedAt이 찍히고, 그 뒤 WAIT_ANIM_MS(10분) 동안은 다시 보내지 않는다. 그 시간이 지나도록
 * 답이 안 붙은 것(턴이 끊김·세션이 바뀜·Claude가 답 꼴을 안 지킴)은 다음 제출 때 같이 다시 나간다.
 * 부르는 곳은 submitReply(사람이 입력칸에서 Enter) 하나뿐이라, 세션 시작·리로드·턴 끝에 저절로 나가지 않는다.
 */
export async function sendWaiting($: Any): Promise<number> {
  const nodes = await loadTree($)
  const now: number = await $.clock.now()
  const lines: string[] = []
  const ids: string[] = []
  for (const n of Object.values(nodes)) {
    if (n.status === 'removed') continue
    for (const r of view.waitingReplies(n)) {
      if (view.isFreshWait(r, now)) continue
      ids.push(r.id)
      lines.push(`[${r.id}] ${chainOf(n, r)} 에 단 답글: ${r.text}`)
    }
  }
  if (ids.length === 0) return 0
  await replyAsked($, ids)
  await uiAsked($, ids)
  // 제출이 거부돼도(다른 플러그인이 막음 등) 답글은 이미 저장돼 있다 — 거부를 삼켜 패널 조작이 깨지지 않게 한다.
  void Promise.resolve(
    $.prompt.submit({
      text:
        `문제트리 패널에서 사용자가 답글 ${ids.length}개를 달았습니다. 각각에 답해 주세요. ` +
        '답마다 줄 맨 앞에 대괄호로 그 답글의 id를 붙이세요(예: [ab12.3] 답 내용). 그 밖의 글은 붙이지 마세요. ' +
        '(요약 제목을 붙이고 글을 다듬는 일은 문제트리의 정리 담당이 따로 합니다 — 답의 내용만 쓰면 됩니다.)\n\n' +
        lines.join('\n'),
    }),
  ).catch(() => undefined)
  return ids.length
}

/** 패널 입력칸에서 Enter: 커서가 마지막으로 놓였던 노드·답글 밑에 답글로 달고 Claude에게 보낸다. */
export async function submitReply($: Any, value: string): Promise<void> {
  const text = value.trim()
  if (!text) return
  const target = (await readUi($)).cur
  if (target === undefined) {
    // 쓴 글을 말없이 버리지 않는다.
    $.ui.toast('문제트리: 답글을 달 노드에 먼저 커서를 두세요(↑↓). 방금 쓴 글은 저장되지 않았습니다.')
    return
  }
  const r = await replyAdd($, { target, text, by: 'user' })
  if (r.id === undefined) {
    $.ui.toast(`문제트리: 답글을 달지 못했습니다(${r.error ?? '알 수 없는 이유'}). 방금 쓴 글은 저장되지 않았습니다.`)
    return
  }
  await uiOpen($, [target])
  // 답글을 단 노드가 곧 지금부터의 작업 대상이다 → 포인터를 그 노드로(이 답글의 턴이 도는 동안 그 노드가 반짝인다).
  // 완료된 노드면 focus가 거절하고 포인터는 그대로다.
  await focus($, view.isReplyId(target) ? view.replyNodeId(target) : target, 'user')
  await sendWaiting($)
}

/**
 * 메인 턴이 끝났을 때: 이 세션이 보낸 답글(ui.asked)에 대한 `[답글id] 내용` 줄이 답변에 있으면 그 답글 밑에
 * Claude의 답으로 단다. 반환 = 단 개수. 보낸 답글이 없거나 그 꼴이 없는 보통 턴은 아무것도 쓰지 않는다.
 */
export async function attachAnswers($: Any, answer: string): Promise<number> {
  const asked = (await readUi($)).asked
  if (asked.length === 0) return 0
  const got = view.parseAnswers(answer).filter(g => asked.includes(g.id))
  if (got.length === 0) return 0
  let n = 0
  const opened: string[] = []
  const settled: string[] = []
  let last: string | undefined
  const tidy: { askId: string; answerId: string; answer: string }[] = []
  for (const g of got) {
    const r = await replyAdd($, { target: g.id, text: g.text, by: 'claude', onlyIfUnanswered: true })
    settled.push(g.id)
    if (r.id !== undefined) {
      n++
      opened.push(view.replyNodeId(g.id))
      last = r.id
      tidy.push({ askId: g.id, answerId: r.id, answer: g.text })
    }
  }
  await uiAsked($, [], settled)
  if (opened.length > 0) await uiOpen($, opened)
  // 방금 달린 답을 입력칸 위 상세 보기에 펼치고 커서도 그 답으로 옮긴다(이어서 쓰는 답글은 그 답 밑에 달린다).
  if (last !== undefined) await uiDetailShow($, last)
  // 요약 제목과 본문 다듬기는 정리 담당에게 맡긴다. 턴 끝을 붙잡지 않도록 기다리지 않는다 —
  // 답은 이미 원문 그대로 달려 있고, 정리가 끝나면 제목과 본문이 바뀌어 다시 그려진다.
  for (const t of tidy) void tidyPair($, t.askId, t.answerId, t.answer).catch(() => undefined)
  return n
}

/** 답글 한 쌍을 정리 담당에게 넘기고, 돌아온 요약 제목·다듬은 본문을 두 답글에 반영한다. */
async function tidyPair($: Any, askId: string, answerId: string, answer: string): Promise<void> {
  const nodes = await loadTree($)
  const ask = (nodes[view.replyNodeId(askId)]?.thread ?? []).find(r => r.id === askId)
  if (!ask) return
  const o = await organize($, ask.text, answer)
  if (o.askTitle) await replyTidy($, askId, { title: o.askTitle })
  if (o.title || o.body) await replyTidy($, answerId, { title: o.title, text: o.body })
}
