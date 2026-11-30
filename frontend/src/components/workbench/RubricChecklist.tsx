import { Text, View } from '@tarojs/components'
import { CHECK_LABEL } from '../../services/study/reviewModel'
import type { Rubric, RubricCheckView } from '../../services/study/types'
import InlineText from './InlineText'

const MARK = { full: '✓', partial: '½', missed: '✗' } as const

interface RubricChecklistProps {
  rubrics: Array<Rubric | RubricCheckView>
}

/** 采分点清单：有批改结果时显示 命中 / 部分 / 遗漏 打勾，否则只列采分点（每个 1 分）。 */
export default function RubricChecklist({ rubrics }: RubricChecklistProps) {
  return (
    <View className='wb-rubrics'>
      {rubrics.map((r, i) => {
        const status = 'status' in r ? r.status : null
        return (
          <View key={r.id || i} className='wb-rubric'>
            <View className={`wb-rubric-mark ${status ? `is-${status}` : 'is-neutral'}`} aria-label={status ? CHECK_LABEL[status] : '采分点'}>
              <Text>{status ? MARK[status] : i + 1}</Text>
            </View>
            <View className='wb-col'>
              <InlineText text={r.text} />
              {status && status !== 'full' && 'missing_hint' in r && r.missing_hint ? (
                <InlineText className='wb-item-meta' text={r.missing_hint} />
              ) : null}
            </View>
          </View>
        )
      })}
    </View>
  )
}
