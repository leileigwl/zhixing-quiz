// V4.2：domAnimation 单独成异步 chunk（首屏不背这 ~11KB gz），LazyMotion 拿到后才开始动；拿到前元素按最终样式静止显示
import { domAnimation } from 'motion/react'

export default domAnimation
