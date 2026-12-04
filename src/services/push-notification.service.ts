import { DevicePushToken } from '../models/device-push-token.model';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_TOKEN_PATTERN = /^(Expo|Exponent)PushToken\\[[^\\]]+\\]$/;

export async function registerPushToken(userId: number, organizationId: string, token: string, platform: string) {
  if (!EXPO_TOKEN_PATTERN.test(token)) throw new Error('Invalid Expo push token');
  await DevicePushToken.upsert({
    userId,
    organizationId,
    token,
    platform: platform === 'ios' ? 'ios' : 'android',
    lastSeenAt: new Date(),
    enabled: true,
  });
}

export async function unregisterPushToken(userId: number, token: string) {
  await DevicePushToken.update({ enabled: false }, { where: { userId, token } });
}

export async function sendPushToUsers(userIds: number[], payload: { title: string; body?: string | null; data?: Record<string, unknown> }) {
  if (userIds.length === 0) return;
  const devices = await DevicePushToken.findAll({ where: { userId: userIds, enabled: true }, attributes: ['id', 'token'] });
  if (devices.length === 0) return;

  const messages = devices.map(device => ({
    to: device.token,
    sound: 'default',
    channelId: 'flowtrium_updates',
    title: payload.title,
    body: payload.body ?? undefined,
    data: payload.data ?? {},
    priority: 'high',
  }));

  for (let offset = 0; offset < messages.length; offset += 100) {
    const batch = messages.slice(offset, offset + 100);
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(batch),
      });
      if (!response.ok) console.error('Expo push gateway returned', response.status);
      const result = await response.json().catch(() => null) as { data?: { status?: string; details?: { error?: string } }[] } | null;
      const invalid = (result?.data ?? []).filter(ticket => ticket.status === 'error' && ticket.details?.error === 'DeviceNotRegistered');
      if (invalid.length) {
        const invalidTokens = invalid.map((_, index) => batch[index]?.to).filter((token): token is string => Boolean(token));
        if (invalidTokens.length) await DevicePushToken.update({ enabled: false }, { where: { token: invalidTokens } });
      }
    } catch (error) {
      // Push delivery is best-effort and must never fail the business action that created the notification.
      console.error('Expo push delivery failed:', error);
    }
  }
}
