import crypto from 'crypto';
import {
  InvalidSignatureError,
  MalformedEnvelopeError,
  MalformedSignatureError,
  SignatureTimestampError,
  parseWorkzenEnvelope,
  parseWorkzenSignature,
  signWorkzenPayload,
  verifyWorkzenWebhook,
} from '../utils/workzen-webhook';

const SECRET = 'wz_whsec_current_secret_for_tests';
const OLD = 'wz_whsec_previous_secret_for_tests';
const NOW = 1_800_000_000;
const body = Buffer.from(JSON.stringify({
  id: 'evt_01',
  type: 'attendance.started',
  sequence: 7,
  occurredAt: '2026-11-18T10:00:00.000Z',
  organizationId: 'org',
  connectionId: 'conn',
  data: { sessionId: 's1', externalEmployeeId: 'emp-1' },
}));

/** Builds the header exactly as WorkZen does: `t=<unix>,v1=<hex HMAC of "<t>.<raw body>">`. */
const header = (secret: string, t = NOW, raw = body) => `t=${t},v1=${signWorkzenPayload(secret, t, raw)}`;

describe('WorkZen signature verification', () => {
  it('accepts a delivery signed with the current secret inside the window', () => {
    expect(verifyWorkzenWebhook({ rawBody: body, header: header(SECRET), currentSecret: SECRET, nowSeconds: NOW }))
      .toEqual({ timestamp: NOW });
  });

  it('computes the HMAC over "<timestamp>.<raw body>", not over re-serialised JSON', () => {
    const reserialised = Buffer.from(JSON.stringify(JSON.parse(body.toString('utf8'))));
    const spaced = Buffer.from(body.toString('utf8').replace(/:/g, ': '));
    const sig = header(SECRET);
    expect(() => verifyWorkzenWebhook({ rawBody: spaced, header: sig, currentSecret: SECRET, nowSeconds: NOW })).toThrow(InvalidSignatureError);
    expect(() => verifyWorkzenWebhook({ rawBody: reserialised, header: sig, currentSecret: SECRET, nowSeconds: NOW })).not.toThrow();
    const manual = crypto.createHmac('sha256', SECRET).update(`${NOW}.`).update(body).digest('hex');
    expect(sig).toBe(`t=${NOW},v1=${manual}`);
  });

  it('rejects a body that was changed after signing', () => {
    const tampered = Buffer.from(body.toString('utf8').replace('attendance.started', 'attendance.stopped'));
    expect(() => verifyWorkzenWebhook({ rawBody: tampered, header: header(SECRET), currentSecret: SECRET, nowSeconds: NOW }))
      .toThrow(InvalidSignatureError);
  });

  it('rejects a signature made with a different secret', () => {
    expect(() => verifyWorkzenWebhook({ rawBody: body, header: header('wrong'), currentSecret: SECRET, nowSeconds: NOW }))
      .toThrow(InvalidSignatureError);
  });

  it('rejects a timestamp outside the five-minute replay window, in either direction', () => {
    const old = NOW - 301;
    const future = NOW + 301;
    expect(() => verifyWorkzenWebhook({ rawBody: body, header: header(SECRET, old), currentSecret: SECRET, nowSeconds: NOW }))
      .toThrow(SignatureTimestampError);
    expect(() => verifyWorkzenWebhook({ rawBody: body, header: header(SECRET, future), currentSecret: SECRET, nowSeconds: NOW }))
      .toThrow(SignatureTimestampError);
  });

  it('accepts a timestamp exactly at the edge of the window', () => {
    expect(() => verifyWorkzenWebhook({ rawBody: body, header: header(SECRET, NOW - 300), currentSecret: SECRET, nowSeconds: NOW })).not.toThrow();
  });

  it('accepts a delivery signed with the previous secret during rotation', () => {
    const sig = `t=${NOW},v1=${signWorkzenPayload(OLD, NOW, body)}`;
    expect(() => verifyWorkzenWebhook({ rawBody: body, header: sig, currentSecret: SECRET, previousSecret: OLD, nowSeconds: NOW })).not.toThrow();
    expect(() => verifyWorkzenWebhook({ rawBody: body, header: sig, currentSecret: SECRET, previousSecret: null, nowSeconds: NOW }))
      .toThrow(InvalidSignatureError);
  });

  it('accepts when WorkZen sends one v1 per active secret', () => {
    const both = `t=${NOW},v1=${signWorkzenPayload(SECRET, NOW, body)},v1=${signWorkzenPayload(OLD, NOW, body)}`;
    expect(() => verifyWorkzenWebhook({ rawBody: body, header: both, currentSecret: SECRET, previousSecret: OLD, nowSeconds: NOW })).not.toThrow();
  });
});

describe('malformed signature headers', () => {
  it.each([
    ['missing header', undefined],
    ['empty header', ''],
    ['no timestamp', `v1=${'a'.repeat(64)}`],
    ['no signature', `t=${NOW}`],
    ['non-numeric timestamp', `t=abc,v1=${'a'.repeat(64)}`],
    ['timestamp with a decimal', `t=1800000000.5,v1=${'a'.repeat(64)}`],
    ['signature not hex', `t=${NOW},v1=${'z'.repeat(64)}`],
    ['signature too short', `t=${NOW},v1=abcd`],
    ['two timestamps', `t=${NOW},t=${NOW},v1=${'a'.repeat(64)}`],
    ['bare hex (the old receiver format)', 'a'.repeat(64)],
  ])('rejects %s', (_label, value) => {
    expect(() => parseWorkzenSignature(value)).toThrow(MalformedSignatureError);
  });

  it('ignores unknown scheme keys so WorkZen can add new ones later', () => {
    const parsed = parseWorkzenSignature(`t=${NOW},v2=${'b'.repeat(64)},v1=${'a'.repeat(64)}`);
    expect(parsed.signatures).toEqual(['a'.repeat(64)]);
  });
});

describe('WorkZen event envelope', () => {
  it('parses the verified envelope fields', () => {
    const env = parseWorkzenEnvelope(body);
    expect(env).toMatchObject({ id: 'evt_01', type: 'attendance.started', sequence: 7 });
    expect(env.data).toMatchObject({ sessionId: 's1' });
  });

  it.each([
    ['not JSON', Buffer.from('{oops')],
    ['unknown type', Buffer.from(JSON.stringify({ id: 'x', type: 'payroll.paid', sequence: 1, occurredAt: '2026-11-18T10:00:00Z', data: {} }))],
    ['sequence zero', Buffer.from(JSON.stringify({ id: 'x', type: 'break.started', sequence: 0, occurredAt: '2026-11-18T10:00:00Z', data: {} }))],
    ['missing id', Buffer.from(JSON.stringify({ type: 'break.started', sequence: 1, occurredAt: '2026-11-18T10:00:00Z', data: {} }))],
    ['bad occurredAt', Buffer.from(JSON.stringify({ id: 'x', type: 'break.started', sequence: 1, occurredAt: 'yesterday', data: {} }))],
    ['data is an array', Buffer.from(JSON.stringify({ id: 'x', type: 'break.started', sequence: 1, occurredAt: '2026-11-18T10:00:00Z', organizationId: 'o', data: [] }))],
    ['missing organizationId', Buffer.from(JSON.stringify({ id: 'x', type: 'break.started', sequence: 1, occurredAt: '2026-11-18T10:00:00Z', data: {} }))],
  ])('rejects %s', (_label, raw) => {
    expect(() => parseWorkzenEnvelope(raw)).toThrow(MalformedEnvelopeError);
  });
});
