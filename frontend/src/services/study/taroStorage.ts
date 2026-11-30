import Taro from '@tarojs/taro'
import type { KVStorage } from './draftStore'

/** draftStore 的 Taro 存储适配（H5 localStorage / 小程序 storage） */
export const taroStorage: KVStorage = {
  get: (key) => Taro.getStorageSync(key),
  set: (key, value) => Taro.setStorageSync(key, value),
  remove: (key) => Taro.removeStorageSync(key),
}
