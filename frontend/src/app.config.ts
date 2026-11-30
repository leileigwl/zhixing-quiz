// V3.0 公开门头页只进 H5（小程序没有门头页，仍由 wx.login 静默登录直达首页）
const H5_ONLY_PAGES = process.env.TARO_ENV === 'h5' ? ['pages/landing/index', 'pages/demo-ended/index'] : []

export default defineAppConfig({
  pages: [
    'pages/index/index',
    'pages/sets/index',
    'pages/profile/index',
    'pages/set-detail/index',
    'pages/import/index',
    'pages/preview/index',
    'pages/chapter-study/index',
    'pages/round-report/index',
    'pages/anki-review/index',
    'pages/login/index',
    ...H5_ONLY_PAGES,
  ],
  // V4.2：关掉 Taro H5 自带的整页右滑动画。它在新页面进场的 300ms 内按返回（iOS 侧滑 / 内置浏览器返回键很容易做到）
  // 时有竞态：上一页先被 show、随后动画计时器又给它加上 taro_page_shade → 整页空白，用户只能再按返回。
  // 页面进场动效由 V4.2 motion 层用 transform/opacity 自己做。
  animation: false,
  networkTimeout: {
    request: 600000,
    connectSocket: 600000,
    uploadFile: 600000,
    downloadFile: 600000,
  },
  window: {
    backgroundTextStyle: 'light',
    navigationBarBackgroundColor: '#f6f5f1',
    navigationBarTitleText: '知行快刷',
    navigationBarTextStyle: 'black',
    backgroundColor: '#f6f5f1',
  },
  tabBar: {
    custom: true,
    color: '#8f93a0',
    selectedColor: '#18191e',
    backgroundColor: '#18191e',
    borderStyle: 'black',
    list: [
      {
        pagePath: 'pages/index/index',
        text: '今日',
      },
      {
        pagePath: 'pages/sets/index',
        text: '学习集',
      },
      {
        pagePath: 'pages/profile/index',
        text: '我的',
      },
    ],
  },
})
