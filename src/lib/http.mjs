// 外部 API 共用 fetch：強制 timeout，上游錯誤不把 response body
// 帶進錯誤訊息（body 可能含供應商細節，不應回給使用者或 LINE）。
export async function fetchWithTimeout(url, options = {}, { timeoutMs = 30000, label = '外部服務', fetchFn = fetch } = {}) {
  try {
    return await fetchFn(url, {
      ...options,
      signal: options.signal || AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      const timeout = new Error(`${label}連線逾時，請稍後再試`);
      timeout.code = 'UPSTREAM_TIMEOUT';
      timeout.statusCode = 504;
      timeout.expose = true;
      throw timeout;
    }
    throw error;
  }
}

// 上游非 2xx：只回狀態碼等級的安全訊息，body 僅供伺服器 log 判斷
// 狀態，不進 message。
export async function upstreamError(response, label) {
  await response.body?.cancel().catch(() => {});
  const error = new Error(`${label}暫時無法使用（${response.status}），請稍後再試`);
  error.code = 'UPSTREAM_ERROR';
  error.statusCode = 502;
  error.expose = true;
  return error;
}

export function userError(message, statusCode = 422) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.expose = true;
  return error;
}
