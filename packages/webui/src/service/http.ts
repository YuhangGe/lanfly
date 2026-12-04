import { t } from 'jinge';

import { browserMode } from './browser';

const ErrorMessages: Record<string | number, string | (() => string)> = {
  400: () => t('请求参数不正确'),
  401: () => t('没有权限'),
  403: () => t('没有权限'),
  404: () => t('服务端接口不存在'),
  413: () => t('内容过大'),
  500: () => t('本地服务异常，请查看终端日志'),
  502: () => t('对方接收失败'),
  999: () => t('无法连接本地服务，请确认 lanfly 仍在运行'),
};

export function registerErrorMessages(messages: Record<string, string>) {
  // Re-registering after a locale change refreshes locale-dependent error text.
  Object.assign(ErrorMessages, messages);
}

export class ApiError {
  readonly code: string | number;

  constructor(error: { code: string | number }) {
    this.code = error.code;
  }

  get message(): string {
    const value = ErrorMessages[this.code] ?? ErrorMessages[999];
    return typeof value === 'function' ? value() : (value ?? '');
  }
}

type ApiResult<T> = [ApiError, undefined?] | [null, T?];
export interface RequestOptions {
  toastError?: boolean;
}
export type WithInput<T> = RequestOptions & { input: T };

export async function request<T>(
  method: string,
  path: string,
  options: RequestOptions,
  body?: unknown,
): Promise<ApiResult<T>> {
  let code: number | string = 999;
  try {
    const response = await fetch(`/api/v1/${browserMode ? 'browser' : 'local'}${path}`, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.ok) return response.status === 204 ? [null] : [null, (await response.json()) as T];
    code = response.status;
    const failure = (await response.json()) as { error?: string };
    if (failure.error && failure.error in ErrorMessages) code = failure.error;
  } catch (error) {
    console.error(error);
  }
  const error = new ApiError({ code });
  if (options.toastError !== false) console.error(error.message);
  return [error];
}
