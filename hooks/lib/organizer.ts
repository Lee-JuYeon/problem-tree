// (b) ORGANIZER — 글을 정리하는 담당(호출 에이전트). 메인 턴의 Claude가 아니라 여기서 따로 모델을 불러
// 답글에 15자 요약 제목을 붙이고 본문을 읽기 좋게 다듬는다. 내용은 고치지 않는다(형식만).
//
// 누가 하나(환경설정 organizer):
//   'claude' 항상 Claude($.model.complete)  /  'auto' 로컬 모델이 기준에 맞으면 로컬, 아니면 Claude
//   'local'  항상 로컬(기준 미달이면 쓸 수 있는 칸만 쓰고 나머지는 원문 그대로)
// 로컬 모델은 이 컴퓨터의 OpenAI 호환 서버(Ollama·llama-server 등)다. 주소는 이 컴퓨터 안(loopback)만 허용한다 —
// 이 플러그인이 네트워크에 닿는 곳은 여기 하나뿐이고(static_guard), 밖으로는 나가지 않는다.

import type { PtreeConfig } from '../../types'
import { readConfig, setConfigView } from './store'
import * as view from './view'

type Any = any

/** 정리 담당의 지침(마크다운으로 글을 다듬는 규칙). */
const RULES = [
  '너는 문제트리(ptree) 패널의 글을 정리하는 담당이다. 사용자의 답글과 그에 대한 답을 받아, 폭이 좁은 패널에서 읽기 좋게 정리한다.',
  '',
  '출력은 정확히 아래 꼴만 쓴다. 인사·설명·따옴표를 붙이지 않는다.',
  '질문요약: <사용자 답글의 요약 제목>',
  '답요약: <답의 요약 제목>',
  '본문:',
  '<답을 다듬은 글>',
  '',
  '요약 제목 규칙',
  '- 15자 이내. 명사형으로 끝낸다. 따옴표·마침표를 쓰지 않는다.',
  '- 무엇에 관한 것인지 구체적으로 쓴다. "수정 사항 요약", "문제 해결"처럼 어디에나 붙는 말은 쓰지 않는다.',
  '- 글 앞머리를 그대로 베끼지 않는다.',
  '',
  '본문 규칙',
  '- 내용은 한 낱말도 빼거나 보태지 않는다. 형식만 고친다.',
  '- 첫 줄에 결론 한 줄. 그 다음 빈 줄.',
  '- 내용이 여러 가지면 한 덩어리 문단으로 잇지 말고 번호 목록(1. 2.)이나 글머리표(-)로 나눈다. 항목 하나는 한두 문장.',
  '- 문단 사이는 빈 줄 하나.',
  '- 표, 긴 코드 블록, 여러 단으로 중첩된 목록은 쓰지 않는다. 굵게(**)도 쓰지 않는다.',
].join('\n')

const ask = (q: string, a: string) => `사용자 답글:\n${q}\n\n답:\n${a}`

export type Organized = { askTitle?: string; title?: string; body?: string; by: string }

/** 이 컴퓨터 안의 주소인가(127.0.0.1 · localhost · [::1]). 그 밖의 주소로는 보내지 않는다. */
export const isLoopback = (url: string): boolean => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?(\/.*)?$/i.test(url.trim())

const base = (url: string) => url.trim().replace(/\/+$/, '')

/** 로컬 서버가 가진 모델 이름들(OpenAI 호환 /v1/models). 못 읽으면 빈 목록. */
export async function listLocalModels($: Any, url: string): Promise<string[]> {
  if (!isLoopback(url)) return []
  try {
    const r = await $.http.fetch(base(url) + '/v1/models')
    if (!r.ok) return []
    const data = JSON.parse(r.text)
    const ids = (Array.isArray(data?.data) ? data.data : []).map((m: Any) => m?.id).filter((x: unknown) => typeof x === 'string')
    return [...new Set<string>(ids)].sort().slice(0, 50)
  } catch {
    return []
  }
}

async function viaLocal($: Any, cfg: PtreeConfig, q: string, a: string): Promise<string | undefined> {
  if (!cfg.localModel || !isLoopback(cfg.localUrl)) return undefined
  try {
    const r = await $.http.fetch(base(cfg.localUrl) + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: cfg.localModel,
        temperature: 0,
        max_tokens: 2048,
        messages: [
          { role: 'system', content: RULES },
          { role: 'user', content: ask(q, a) },
        ],
      }),
    })
    if (!r.ok) return undefined
    const text = JSON.parse(r.text)?.choices?.[0]?.message?.content
    return typeof text === 'string' && text.trim() !== '' ? text : undefined
  } catch {
    return undefined
  }
}

async function viaClaude($: Any, cfg: PtreeConfig, q: string, a: string): Promise<string | undefined> {
  try {
    const r = await $.model.complete({
      model: cfg.claudeModel,
      system: RULES,
      prompt: ask(q, a),
      maxTokens: 3000,
      effort: 'low',
      timeoutMs: 60_000,
    })
    return r.isAnswered ? r.text : undefined
  } catch {
    return undefined
  }
}

/** 낸 글을 읽고, 쓸 수 있는 칸만 남긴다(제목은 기준에 맞을 때만, 본문은 내용을 지켰을 때만). */
function accept(out: string | undefined, q: string, a: string): { askTitle?: string; title?: string; body?: string; isFull: boolean } {
  const p = out ? view.parseOrganized(out) : {}
  const askTitle = view.goodTitle(p.askTitle, q) ? p.askTitle : undefined
  const title = view.goodTitle(p.title, a) ? p.title : undefined
  const body = p.body && view.keepsContent(a, p.body) ? p.body : undefined
  return { ...(askTitle ? { askTitle } : {}), ...(title ? { title } : {}), ...(body ? { body } : {}), isFull: !!askTitle && !!title && !!body }
}

/**
 * 답글 한 쌍(사용자 답글 q, 그 답 a)을 정리한다. 설정에 따라 로컬·Claude를 부르고, 기준에 맞는 칸만 돌려준다.
 * 아무것도 못 얻어도 던지지 않는다(그때 답글은 원문 그대로 남는다).
 */
export async function organize($: Any, q: string, a: string): Promise<Organized> {
  const cfg = (await readConfig($)).value
  const t0: number = await $.clock.now()
  let got: ReturnType<typeof accept> = { isFull: false }
  let by = ''
  if (cfg.organizer !== 'claude') {
    got = accept(await viaLocal($, cfg, q, a), q, a)
    by = `로컬(${cfg.localModel ?? '모델 미지정'})`
  }
  // 'auto': 로컬이 세 칸을 다 기준에 맞게 냈을 때만 로컬 것을 쓴다. 아니면 Claude에게 다시 시킨다.
  if (cfg.organizer === 'claude' || (cfg.organizer === 'auto' && !got.isFull)) {
    const why = cfg.organizer === 'auto' ? ' ← 로컬이 기준 미달' : ''
    got = accept(await viaClaude($, cfg, q, a), q, a)
    by = `Claude(${cfg.claudeModel})${why}`
  }
  const sec = (((await $.clock.now()) as number) - t0) / 1000
  const filled = [got.askTitle && '질문 제목', got.title && '답 제목', got.body && '본문'].filter(Boolean).join('·')
  await setConfigView($, { note: `마지막 정리: ${by} · ${sec.toFixed(1)}초 · ${filled || '쓸 수 있는 결과 없음(원문 그대로)'}` })
  const { isFull: _isFull, ...rest } = got
  return { ...rest, by }
}
