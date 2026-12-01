import { useState } from 'react'
import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { demoLogin, demoLoginErrorMessage } from '../../services/api'
import IcpFooter from '../../components/IcpFooter'
import { DEMO_ENDED_LEAD, DEMO_ENDED_TITLE } from './content'
import './index.scss'
import { usePageEnter } from '../../components/motion'

/**
 * 「体验已结束」（公开页，H5）：体验账号被后台清理后，任何接口返回 401 + 4015 都会 reLaunch 到这里。
 * V4.4：体验号界面不出现注册 / 倒计时提示——这里只给「再体验一次」和「回到首页」。
 */
export default function DemoEndedPage() {
  const rootRef = usePageEnter<HTMLDivElement>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const goHome = () => {
    void Taro.reLaunch({ url: '/pages/landing/index' })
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
        <Text className='de-title'>{DEMO_ENDED_TITLE}</Text>
        <Text className='de-lead'>{DEMO_ENDED_LEAD}</Text>

        <View className={`wb-btn is-block de-primary ${busy ? 'is-disabled' : ''}`} role='button' onClick={() => void tryAgain()}>
          <Text>{busy ? '正在准备…' : '再体验一次'}</Text>
        </View>
        <View className='wb-btn is-ghost is-block de-secondary' role='button' onClick={goHome}>
          <Text>回到首页</Text>
        </View>
        {error ? <Text className='de-error'>{error}</Text> : null}
      </View>
      <IcpFooter />
    </View>
  )
}
