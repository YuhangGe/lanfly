import type {
  AppState,
  SendMessageInput,
  ChatMessage,
  RetryMessageInput,
  ConnectPeerInput,
  PeerInfo,
  ForgetPeerInput,
  SendFileInput,
  SendFileResult,
  TransferIdInput,
  TransferView,
  InputStatus,
  InputSettings,
  DesktopSessionView,
  DesktopResolutionChoice,
  DesktopDisplayModes,
  DesktopStatus,
  DesktopRequestInput,
  DesktopKeyboardInput,
  DesktopKeyboardResult,
  DesktopOfferResult,
  DesktopIceCandidate,
} from '@lanfly/common';

import { request, type WithInput, type RequestOptions } from './http';

interface DesktopState {
  sessions: DesktopSessionView[];
  bitrates: Record<string, number>;
  resolutions: Record<string, DesktopResolutionChoice>;
}

export function appState(options: RequestOptions = {}) {
  return request<AppState>('GET', '/state', options);
}
export function sendMessage(options: WithInput<SendMessageInput>) {
  return request<ChatMessage>('POST', '/messages', options, options.input);
}
export function retryMessage(options: WithInput<RetryMessageInput>) {
  return request<ChatMessage>(
    'POST',
    `/messages/${encodeURIComponent(options.input.messageId)}/retry`,
    options,
  );
}
export function connectPeer(options: WithInput<ConnectPeerInput>) {
  return request<PeerInfo>('POST', '/peers', options, options.input);
}
export function renameHost(peerId: string, name: string) {
  return request<void>(
    'PUT',
    `/peers/${encodeURIComponent(peerId)}/name`,
    { toastError: false },
    { name },
  );
}

export function forgetPeer(options: WithInput<ForgetPeerInput>) {
  return request<void>('DELETE', `/peers/${encodeURIComponent(options.input.peerId)}`, options);
}
export function pickNativeFiles(peerId: string) {
  return request<{ failed: string[] }>(
    'POST',
    '/transfers/pick',
    { toastError: false },
    { peerId },
  );
}
export function sendFile(options: WithInput<SendFileInput>) {
  return request<SendFileResult>('POST', '/transfers', options, options.input);
}
export function cancelTransfer(options: WithInput<TransferIdInput>) {
  return request<TransferView>(
    'DELETE',
    `/transfers/${encodeURIComponent(options.input.transferId)}`,
    options,
  );
}
export function openReceivedFile(id: string, action: 'open' | 'reveal') {
  return request<void>('POST', `/transfers/${encodeURIComponent(id)}/${action}`, {
    toastError: false,
  });
}

export function openDownloads(options: RequestOptions = {}) {
  return request<{ path: string }>('POST', '/downloads/open', options);
}
export function inputStatus(options: RequestOptions = {}) {
  return request<InputStatus>('GET', '/input/status', options);
}
export function inputRefresh(options: RequestOptions = {}) {
  return request<InputStatus>('POST', '/input/refresh', options);
}
export function inputPermissions(options: RequestOptions = {}) {
  return request<InputStatus>('POST', '/input/permissions', options);
}
export function inputConnect(options: WithInput<InputSettings & { peerId: string }>) {
  return request<InputStatus>('POST', '/input/connection', options, options.input);
}
export function inputDisable(options: RequestOptions = {}) {
  return request<InputStatus>('POST', '/input/disable', options);
}
export function inputForget(options: RequestOptions = {}) {
  return request<InputStatus>('DELETE', '/input/connection', options);
}
export function desktopState(options: RequestOptions = {}) {
  return request<DesktopState>('GET', '/desktop/state', options);
}
export function desktopDisplay(options: WithInput<{ peerId: string }>) {
  return request<DesktopDisplayModes>(
    'GET',
    `/desktop/displays/${encodeURIComponent(options.input.peerId)}`,
    options,
  );
}
export function desktopStatus(options: RequestOptions = {}) {
  return request<DesktopStatus>('GET', '/desktop/status', options);
}
export function desktopPermissions(options: RequestOptions = {}) {
  return request<DesktopStatus>('POST', '/desktop/permissions', options);
}
export function desktopRequest(options: WithInput<DesktopRequestInput>) {
  return request<DesktopSessionView>('POST', '/desktop/sessions', options, options.input);
}
export function desktopKeyboard(options: WithInput<DesktopKeyboardInput>) {
  return request<DesktopKeyboardResult>('POST', '/desktop/keyboard', options, options.input);
}
export function desktopOffer(options: WithInput<{ sessionId: string; sdp: string }>) {
  return request<DesktopOfferResult>('POST', '/desktop/offer', options, options.input);
}
export function desktopIce(
  options: WithInput<{ sessionId: string; candidate: DesktopIceCandidate }>,
) {
  return request<void>('POST', '/desktop/ice', options, options.input);
}
export function desktopStop(options: WithInput<{ sessionId: string; reason?: string }>) {
  return request<void>('POST', '/desktop/stop', options, options.input);
}
