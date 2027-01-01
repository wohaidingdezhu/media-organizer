// 跨窗口的异常未必是当前窗口的 Error 实例，空异常也要给用户可见的反馈。
export function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message.trim() || '操作未完成，请重试。';
  }
  return typeof error === 'string' && error.trim() ? error : '操作未完成，请重试。';
}
