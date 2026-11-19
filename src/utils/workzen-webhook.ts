import crypto from 'crypto';

/**
 * WorkZen signs each delivery as HMAC-SHA256 over `<unix-seconds>.<raw body>` and sends
 * `x-workzen-signature: t=<unix-seconds>,v1=<hex>`. During secret rotation WorkZen may send several
 * v1 values, one per active secret. Verification runs on the exact bytes received, never on re-serialised
 * JSON.
 */
export const WORKZEN_SIGNATURE_HEADER = 'x-workzen-signature';
export const WORKZEN_SIGNATURE_TOLERANCE_SECONDS = 300;

export const WORKZEN_EVENT_TYPES = [
  'attendance.started',
  'attendance.stopped',
  'attendance.paused',
  'attendance.resumed',
  'attendance.updated',
  'break.started',
  'break.ended',
] as const;

export class MalformedSignatureError extends Error {
  constructor() {
    super('Malformed webhook signature');
    this.name = 'MalformedSignatureError';
  }
}

export class SignatureTimestampError extends Error {
  constructor() {
    super('Webhook signature timestamp is outside the accepted window');
    this.name = 'SignatureTimestampError';
  }
}

export class InvalidSignatureError extends Error {
  constructor() {
    super('Webhook signature does not match');
    this.name = 'InvalidSignatureError';
  }
}

export interface ParsedSignature {
  timestamp: number;
  signatures: string[];
}

/** Parses `t=<unix>,v1=<hex>[,v1=<hex>]`. Anything else is malformed. Unknown schemes are ignored. */
export function parseWorkzenSignature(header: string | undefined): ParsedSignature {
  if (!header) throw new MalformedSignatureError();
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const raw of header.split(',')) {
    const part = raw.trim();
    const eq = part.indexOf('=');
    if (eq <= 0) throw new MalformedSignatureError();
    const key = part.slice(0, eq);
    const value = part.slice(eq + 1);
    if (key === 't') {
      if (timestamp !== null || !/^\d{1,12}$/.test(value)) throw new MalformedSignatureError();
      timestamp = Number(value);
    } else if (key === 'v1') {
      if (!/^[0-9a-f]{64}$/.test(value)) throw new MalformedSignatureError();
      signatures.push(value);
    }
  }
  if (timestamp === null || signatures.length === 0) throw new MalformedSignatureError();
  return { timestamp, signatures };
}

export function signWorkzenPayload(secret: string, timestamp: number, rawBody: Buffer): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.`, 'utf8')
    .update(rawBody)
    .digest('hex');
}

export interface VerifyOptions {
  rawBody: Buffer;
  header: string | undefined;
  currentSecret: string;
  previousSecret?: string | null;
  nowSeconds?: number;
  toleranceSeconds?: number;
}

/**
 * Verifies a delivery. Throws a specific error for malformed headers, a timestamp outside the replay
 * window, or a signature that matches neither the current nor the previous secret.
 */
export function verifyWorkzenWebhook(options: VerifyOptions): { timestamp: number } {
  const parsed = parseWorkzenSignature(options.header);
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = options.toleranceSeconds ?? WORKZEN_SIGNATURE_TOLERANCE_SECONDS;
  if (Math.abs(now - parsed.timestamp) > tolerance) throw new SignatureTimestampError();

  const secrets = [options.currentSecret, options.previousSecret].filter(
    (secret): secret is string => typeof secret === 'string' && secret.length > 0,
  );
  let matched = false;
  for (const secret of secrets) {
    const expected = Buffer.from(signWorkzenPayload(secret, parsed.timestamp, options.rawBody), 'utf8');
    for (const candidate of parsed.signatures) {
      // Both values are 64 hex characters, so the buffers have equal length. The loop never stops
      // early, so timing does not reveal which candidate matched.
      if (crypto.timingSafeEqual(Buffer.from(candidate, 'utf8'), expected)) matched = true;
    }
  }
  if (!matched) throw new InvalidSignatureError();
  return { timestamp: parsed.timestamp };
}

export interface WorkzenEnvelope {
  id: string;
  type: (typeof WORKZEN_EVENT_TYPES)[number];
  sequence: number;
  occurredAt: string;
  /** WorkZen's organization id, checked against the connection this delivery was addressed to. */
  organizationId: string;
  data: Record<string, unknown>;
}

export class MalformedEnvelopeError extends Error {
  constructor() {
    super('Webhook body is not a valid WorkZen event');
    this.name = 'MalformedEnvelopeError';
  }
}

/**
 * Parses the verified body. Only the fields Flowtrium relies on are checked; the rest of the payload
 * is left alone. Call this only after the signature has verified.
 */
export function parseWorkzenEnvelope(rawBody: Buffer): WorkzenEnvelope {
  let json: unknown;
  try {
    json = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new MalformedEnvelopeError();
  }
  const e = json as Record<string, unknown>;
  if (!e || typeof e !== 'object') throw new MalformedEnvelopeError();
  if (typeof e.id !== 'string' || e.id.length === 0 || e.id.length > 200) throw new MalformedEnvelopeError();
  if (typeof e.type !== 'string' || !(WORKZEN_EVENT_TYPES as readonly string[]).includes(e.type)) {
    throw new MalformedEnvelopeError();
  }
  if (!Number.isSafeInteger(e.sequence) || (e.sequence as number) < 1) throw new MalformedEnvelopeError();
  if (typeof e.occurredAt !== 'string' || Number.isNaN(Date.parse(e.occurredAt))) throw new MalformedEnvelopeError();
  if (typeof e.organizationId !== 'string' || e.organizationId.length === 0) throw new MalformedEnvelopeError();
  if (!e.data || typeof e.data !== 'object' || Array.isArray(e.data)) throw new MalformedEnvelopeError();
  return {
    id: e.id,
    type: e.type as WorkzenEnvelope['type'],
    sequence: e.sequence as number,
    occurredAt: e.occurredAt,
    organizationId: e.organizationId,
    data: e.data as Record<string, unknown>,
  };
}
