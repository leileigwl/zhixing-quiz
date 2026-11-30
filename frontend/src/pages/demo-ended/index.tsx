import { useState } from 'react'
import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { demoLogin, demoLoginErrorMessage } from '../../services/api'
import IcpFooter from '../../components/IcpFooter'
import { DEMO_ENDED_KEEPS, DEMO_ENDED_KEEP_TITLE, DEMO_ENDED_LEAD, DEMO_ENDED_NOTE, DEMO_ENDED_TITLE } from './content'
import './index.scss'
import { usePageEnter } from '../../components/motion'

/**
 * V4.2「体验结束了」（公开页，H5）：体验账号到期 / 被清理后，任何接口返回 401 + 4015 都会 reLaunch 到这里。
 * 用孩子也能看懂的话说清楚注册后能留下什么；两个出口：用邮箱注册 / 再体验一次。
 */
export default function DemoEndedPage() {
  const rootRef = usePageEnter<HTMLDivElement>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const register = () => {
    void Taro.reLaunch({ url: '/pages/login/index' })
  }

  const tryAgain = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await demoLogin()
      void Taro.reLaunch({ url: '/pages/index/index' })
    } catch (err) {
      setError(demoLoginErrorMessage(err))
      setBusy(false)
    }
  }

  return (
    <View ref={rootRef} className='zx-rpage wb-page de-page'>
      <View className='de-card'>
        <View className='de-badge' aria-hidden>
          <Text>⏳</Text>
        </View>
        <Text className='de-title'>{DEMO_ENDED_TITLE}</Text>
        <Text className='de-lead'>{DEMO_ENDED_LEAD}</Text>

        <View className='de-keep'>
          <Text className='de-keep-title'>{DEMO_ENDED_KEEP_TITLE}</Text>
          {DEMO_ENDED_KEEPS.map((k) => (
            <View key={k.text} className='de-keep-item'>
              <Text className='de-keep-icon' aria-hidden>
                {k.icon}
              </Text>
              <Text className='de-keep-text'>{k.text}</Text>
            </View>
          ))}
        </View>

        <View className='wb-btn is-light is-block de-primary' role='button' onClick={register}>
          <Text>用邮箱注册</Text>
        </View>
        <View className={`wb-btn is-ghost is-block de-secondary ${busy ? 'is-disabled' : ''}`} role='button' onClick={() => void tryAgain()}>
          <Text>{busy ? '正在准备体验账号…' : '再体验一次'}</Text>
        </View>
        {error ? (
          <Text className='de-error'>
            {error}
          </Text>
        ) : null}
        <Text className='de-note'>{DEMO_ENDED_NOTE}</Text>
      </View>
      <IcpFooter />
    </View>
  )
}
