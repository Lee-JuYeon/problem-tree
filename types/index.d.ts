// problem-tree 영속 스키마와 세션 테이블의 타입.
// - 영속(store): 노드 행 1개 = PtreeNode, 키 `node:<treeKey>:<id>`.
// - 세션(atom): turn/pointer/agentBind/runningTasks + nodes 캐시.
// 정리(완료 접힘·숨김)는 파생이며 물리 삭제는 30일 GC(removedAt/doneAt)뿐이다.

export type PtreeStatus = 'open' | 'resolved' | 'removed'

export type PtreeHistory = {
  at: number
  event: 'add' | 'resolve' | 'reopen' | 'merge' | 'focus' | 'note' | 'rename' | 'move' | 'remove'
  by: 'user' | 'claude'
  ref?: string
}

/**
 * 문답 스레드의 답글 1개. id = `<노드id>.<순번>`(트리 안에서 유일). parent = 이 답글이 달린 다른 답글의 id,
 * 없으면 노드에 바로 달린 것. askedAt = 사용자 답글을 Claude에게 보낸 시각(한 번 보낸 것은 다시 안 보낸다).
 * title = 트리의 답글 줄에 보일 15자 안팎의 한 줄 요약(없으면 글 앞머리를 잘라 보인다). text = 전문.
 */
export type PtreeReply = {
  id: string
  parent?: string
  by: 'user' | 'claude'
  title?: string
  text: string
  at: number
  askedAt?: number
}

export type PtreeNode = {
  id: string
  title: string
  status: PtreeStatus
  parent?: string
  createdAt: number
  touchedAt: number
  /** 최초로 "작업이 시작된"(pointer가 그 위에서 메인 턴이 돈) 시각. 없으면 계획만, 있으면 멈춤. */
  startedAt?: number
  resolvedAt?: number
  resolvedBy?: string
  /** 정리는 파생이므로 삭제는 묘비(removed)로만 — 물리 제거는 30일 GC. */
  removedAt?: number
  reopenCount: number
  /** 행 버전: 이 행이 마지막으로 바뀐 시각(store.ts의 쓰기 창구가 찍는다). 형제 store 병합 기준. */
  modAt?: number
  note?: string
  history: PtreeHistory[]
  /**
   * 이 노드에 달린 문답 스레드(패널에서 노드를 펼치면 보인다). 답글도, 답글의 답글도 여기 한 줄씩이다.
   * 지우지 않는다: 스레드가 있는 노드는 30일 GC에서 빠진다(view.gcIds).
   */
  thread?: PtreeReply[]
}

/** 영속 store를 복제해 세션에 들고 있는 읽기 캐시(소유: store.ts). */
export type PtreeNodesCache = {
  tree: string
  nodes: Record<string, PtreeNode>
  syncedAt: number
}

/** 세션 테이블 4개 — 전부 `sid`를 들고 있어 /clear(세션 교체)를 가드한다. */
export type PtreeTurn = { sid: string; mainTurnId?: string; cutoffAt: number }
export type PtreePointer = { sid: string; node?: string; by?: 'user' | 'claude' }
export type PtreeAgentBind = { sid: string; map: Record<string, string> }
export type PtreeTaskSource = 'snapshot' | 'provisional'
export type PtreeTask = { type: string; node?: string; source: PtreeTaskSource }
export type PtreeRunningTasks = { sid: string; map: Record<string, PtreeTask> }

/**
 * 환경설정(영속, store 키 `config` — 모든 프로젝트 공통).
 * organizer = 글을 정리하는 담당(요약 제목·본문 다듬기)을 누가 하나:
 *   'claude' 항상 Claude / 'auto' 로컬 모델이 기준에 맞으면 로컬, 아니면 Claude / 'local' 항상 로컬(기준 미달이어도).
 * palette = 색 구성: 'default' / 'colorblind'(색각 보정: 파랑 계열) / 'mono'(색 없이 굵기·밑줄만).
 */
export type PtreeConfig = {
  organizer: 'claude' | 'auto' | 'local'
  claudeModel: string
  localUrl: string
  localModel?: string
  palette: 'default' | 'colorblind' | 'mono'
}
/** 설정의 세션 복제본 + 휘발 표시(찾은 로컬 모델 목록, 마지막 정리 결과 한 줄). */
export type PtreeConfigView = { value: PtreeConfig; models: string[]; note: string }
/**
 * 패널 화면 상태(휘발): open = 펼친 노드·답글 id, cur = 커서가 마지막으로 놓인 노드·답글 id(답글이 달릴 곳),
 * asked = 이 세션이 Claude에게 보내고 답을 기다리는 답글 id(이 목록에 있는 id의 답만 받아 붙인다),
 * inputRows = 답글 입력칸이 지금 쓰는 글에 맞춰 차지할 줄 수(없으면 기본 2줄),
 * detail = 입력칸 위 상세 보기에 펼친 답글 id와 지금 보는 쪽(0부터), at = 펼치거나 쪽을 넘긴 시각(그 줄 표식을 깜빡이는 기준).
 */
export type PtreeUi = {
  sid: string
  open: string[]
  cur?: string
  asked: string[]
  inputRows?: number
  detail?: { id: string; page: number; at?: number }
}

/**
 * 진단 로그 1건(store 키 `diag:<sessionId>`, 최근 50건). before/after = 그 훅이 쓰기 전/후의 turn.mainTurnId.
 * ev가 'complete'가 아닌 항목은 hooks/ptree-watch.py가 "패널이 살아 있다"는 박동으로 읽는다(`at`·`ev` 이름을 바꾸면 그쪽도).
 */
export type PtreeDiag = {
  at: number
  ev: 'start' | 'complete' | 'reset' | 'sstart' | 'clobber'
  turnId?: string
  agentId?: string
  before?: string
  after?: string
  match?: boolean
  ptr?: string
  tasks?: number
  note?: string
}

declare module 'claude-code' {
  interface PluginState {
    'problem-tree': {
      nodes: PtreeNodesCache
      turn: PtreeTurn
      pointer: PtreePointer
      agentBind: PtreeAgentBind
      runningTasks: PtreeRunningTasks
      ui: PtreeUi
      config: PtreeConfigView
    }
  }

  // 자기 도구의 입력 타입을 손으로 선언(생성 claude-code-mcp 스냅샷에 안 기댐). hooks/lib/tools.ts의 TOOLS와 짝.
  interface McpToolInputs {
    'mcp__problem-tree__add_problem': { title: string; parentId?: string }
    'mcp__problem-tree__resolve_problem': { nodeId: string; reason: string; alsoResolves?: string[] }
    'mcp__problem-tree__reopen_problem': { nodeId: string; reason: string }
    'mcp__problem-tree__rename_problem': { nodeId: string; title: string }
    'mcp__problem-tree__focus_problem': { nodeId: string }
    'mcp__problem-tree__list_problems': {}
    'mcp__problem-tree__move_problem': { nodeId: string; newParentId?: string }
  }
}
