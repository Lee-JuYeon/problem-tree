// (b) SETTINGS — 환경설정 패널(두 번째 탭). 그리는 동안은 읽기만 하고, 고른 값은 store 창구(setConfig)로 저장한다.
//   · 정리 담당: 요약 제목·본문 다듬기를 누가 하나(Claude / 로컬이 기준에 맞으면 로컬 / 로컬만)
//   · Claude 모델, 로컬 서버 주소와 모델(이 컴퓨터 안의 OpenAI 호환 서버에서 목록을 읽어 온다)
//   · 색 구성(색각 보정·흑백)

import { readConfig, setConfig, setConfigView } from './lib/store'
import { listLocalModels, isLoopback } from './lib/organizer'

// 패널 id는 register.tsx의 ui.render 매처(리터럴)와 같아야 한다.
export const SETTINGS_OPEN = { id: 'problem-tree-settings', title: '환경설정', columns: 48 } as const

const ORGANIZERS = [
  { value: 'claude', label: 'Claude가 정리' },
  { value: 'auto', label: '로컬 먼저, 기준 미달이면 Claude' },
  { value: 'local', label: '로컬만 (기준 미달이어도)' },
] as const
const CLAUDE_MODELS = [
  { value: 'sonnet', label: 'Sonnet (권장)' },
  { value: 'haiku', label: 'Haiku (싸지만 기준 미달이 잦음)' },
  { value: 'opus', label: 'Opus' },
] as const
const PALETTES = [
  { value: 'default', label: '기본' },
  { value: 'colorblind', label: '색각 보정 (파랑 계열)' },
  { value: 'mono', label: '흑백 (굵기·밑줄만)' },
] as const

export async function renderSettings($: any, e: any) {
  const { Box, Text, Button, Input, Select } = $.ui.resolve(e)
  const view = await readConfig($)
  const cfg = view.value
  const local = cfg.organizer !== 'claude'
  const models = cfg.localModel && !view.models.includes(cfg.localModel) ? [cfg.localModel, ...view.models] : view.models
  const findModels = async () => {
    const found = await listLocalModels($, cfg.localUrl)
    await setConfigView($, {
      models: found,
      note: found.length > 0 ? `로컬 모델 ${found.length}개를 찾았습니다` : `로컬 서버(${cfg.localUrl})에서 모델을 찾지 못했습니다`,
    })
    if (found.length > 0 && !cfg.localModel) await setConfig($, { localModel: found[0] })
  }

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Text weight="semibold">정리 담당</Text>
        <Text dimColor>답글에 15자 요약 제목을 붙이고 본문을 읽기 좋게 다듬는 일을 누가 하나</Text>
        <Select
          key="organizer"
          options={ORGANIZERS}
          value={cfg.organizer}
          onSelect={(value: string) => void setConfig($, { organizer: value as never })}
        />
      </Box>

      <Box flexDirection="column">
        <Text weight="semibold">Claude 모델</Text>
        <Select
          key="claudeModel"
          options={CLAUDE_MODELS.some(m => m.value === cfg.claudeModel) ? CLAUDE_MODELS : [{ value: cfg.claudeModel }, ...CLAUDE_MODELS]}
          value={cfg.claudeModel}
          onSelect={(value: string) => void setConfig($, { claudeModel: value })}
        />
      </Box>

      <Box flexDirection="column">
        <Text weight="semibold" dimColor={!local}>
          로컬 모델{local ? '' : ' (정리 담당이 Claude일 때는 쓰지 않음)'}
        </Text>
        <Input
          key="localUrl"
          label="주소"
          value={cfg.localUrl}
          submitLabel="저장"
          onSubmit={async (value: string) => {
            const url = value.trim()
            if (!isLoopback(url)) {
              await setConfigView($, { note: '주소는 이 컴퓨터 안(127.0.0.1 · localhost)만 됩니다. 바꾸지 않았습니다.' })
              return
            }
            await setConfig($, { localUrl: url })
            await setConfigView($, { note: '로컬 서버 주소를 저장했습니다' })
          }}
        />
        {models.length > 0 ? (
          <Select
            key="localModel"
            options={models.map(m => ({ value: m }))}
            value={cfg.localModel ?? models[0]}
            onSelect={(value: string) => void setConfig($, { localModel: value })}
          />
        ) : (
          <Text dimColor>아직 찾은 모델이 없습니다</Text>
        )}
        <Button key="findModels" onPress={findModels}>
          로컬 모델 찾기
        </Button>
        <Text dimColor>Ollama(11434)·llama-server(8080) 같은 OpenAI 호환 서버. 서버가 꺼져 있으면 Claude가 대신합니다('로컬만'이면 원문 그대로 둡니다).</Text>
      </Box>

      <Box flexDirection="column">
        <Text weight="semibold">색 구성</Text>
        <Select
          key="palette"
          options={PALETTES}
          value={cfg.palette}
          onSelect={(value: string) => void setConfig($, { palette: value as never })}
        />
      </Box>

      {view.note ? <Text dimColor>{view.note}</Text> : null}
    </Box>
  )
}
