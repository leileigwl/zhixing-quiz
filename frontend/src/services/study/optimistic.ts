/**
 * V4.2 乐观更新：先改界面（apply），再请求（commit）；失败就回滚（rollback）并把错误抛给调用方提示。
 * 只用于结果可预期、失败可完整撤回的开关类操作（标重错、邮件提醒、默认颗粒度）。
 */
export async function optimistic<T>(apply: () => void, commit: () => Promise<T>, rollback: () => void): Promise<T> {
  apply()
  try {
    return await commit()
  } catch (err) {
    rollback()
    throw err
  }
}
