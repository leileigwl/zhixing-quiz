import { Text, View } from '@tarojs/components'
import LineIcon from '../LineIcon'
import { UPLOAD_FLOW_STEPS } from './steps'
import './index.scss'

/** V4.1 导入页顶部「资料会经历什么」流程图：手机竖排（带向下箭头），宽屏横排（带向右箭头） */
export default function UploadFlow({ id }: { id?: string }) {
  return (
    <View id={id} className='wb-card wb-card-sky uf-card' aria-label='使用流程图'>
      <Text className='uf-title'>资料放进来以后会发生什么？</Text>
      <View className='uf-steps' role='list'>
        {UPLOAD_FLOW_STEPS.map((s, i) => (
          <View key={s.key} className='uf-step' role='listitem'>
            <View className='uf-icon'>
              <LineIcon name={s.icon} size={32} color='#18191e' />
              <Text className='uf-no'>{i + 1}</Text>
            </View>
            <View className='uf-text'>
              <Text className='uf-step-title'>{s.title}</Text>
              <Text className='uf-step-desc'>{s.desc}</Text>
            </View>
            {i < UPLOAD_FLOW_STEPS.length - 1 ? (
              <Text className='uf-arrow' aria-hidden='true'>
                →
              </Text>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  )
}
