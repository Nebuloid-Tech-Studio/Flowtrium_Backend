import { UniqueConstraintError } from 'sequelize';
import sequelize from '../config/database';
import { WorkzenConnection, WorkzenConnectionStatus } from '../models/workzen-connection.model';
import { WorkzenWebhookSubscription } from '../models/workzen-webhook-subscription.model';
import { WorkzenWebhookEvent, WorkzenWebhookOutcome } from '../models/workzen-webhook-event.model';
import {
  InvalidSignatureError,
  MalformedEnvelopeError,
  MalformedSignatureError,
  SignatureTimestampError,
  parseWorkzenEnvelope,
  verifyWorkzenWebhook,
} from '../utils/workzen-webhook';
import { webhookSecretsFor } from './workzen-connection.service';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type WorkzenDeliveryResult =
  | { kind: 'NOT_FOUND' }
  | { kind: 'MALFORMED_SIGNATURE' }
  | { kind: 'SIGNATURE_EXPIRED' }
  | { kind: 'BAD_SIGNATURE' }
  | { kind: 'INVALID_EVENT' }
  | { kind: 'DUPLICATE'; eventId: string }
  | { kind: 'ACCEPTED'; eventId: string; outcome: WorkzenWebhookOutcome };

/**
 * Handles one WorkZen delivery for one connection. Order of checks:
 *  1. The connection must exist and be CONNECTED. Otherwise nothing is processed.
 *  2. The signature is verified on the raw bytes, against the current or previous secret, inside the
 *     replay window. Only then is the body parsed.
 *  3. A repeated event ID is acknowledged and ignored (idempotency).
 *  4. The sequence is compared with the last one applied. An older event is stored as OUT_OF_ORDER and
 *     never moves the sequence backwards. Both checks run under a row lock on the subscription.
 */
export async function receiveWorkzenDelivery(
  connectionId: string,
  rawBody: Buffer,
  signatureHeader: string | undefined,
): Promise<WorkzenDeliveryResult> {
  if (!UUID_PATTERN.test(connectionId)) return { kind: 'NOT_FOUND' };

  const connection = await WorkzenConnection.findByPk(connectionId, {
    attributes: ['id', 'organizationId', 'status', 'workzenOrganizationId'],
  });
  if (!connection || connection.status !== WorkzenConnectionStatus.CONNECTED) return { kind: 'NOT_FOUND' };

  const secrets = await webhookSecretsFor(connectionId);
  if (!secrets) return { kind: 'NOT_FOUND' };

  try {
    verifyWorkzenWebhook({
      rawBody,
      header: signatureHeader,
      currentSecret: secrets.currentSecret,
      previousSecret: secrets.previousSecret,
    });
  } catch (err) {
    if (err instanceof MalformedSignatureError) return { kind: 'MALFORMED_SIGNATURE' };
    if (err instanceof SignatureTimestampError) return { kind: 'SIGNATURE_EXPIRED' };
    if (err instanceof InvalidSignatureError) return { kind: 'BAD_SIGNATURE' };
    throw err;
  }

  let envelope: ReturnType<typeof parseWorkzenEnvelope>;
  try {
    envelope = parseWorkzenEnvelope(rawBody);
  } catch (err) {
    if (err instanceof MalformedEnvelopeError) return { kind: 'INVALID_EVENT' };
    throw err;
  }
  // A correctly signed event must still belong to the WorkZen organization linked to this connection.
  if (envelope.organizationId !== connection.workzenOrganizationId) return { kind: 'INVALID_EVENT' };

  const seen = await WorkzenWebhookEvent.findOne({ where: { eventId: envelope.id }, attributes: ['id'] });
  if (seen) return { kind: 'DUPLICATE', eventId: envelope.id };

  try {
    const outcome = await sequelize.transaction(async (transaction) => {
      const subscription = await WorkzenWebhookSubscription.findOne({
        where: { connectionId },
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      if (!subscription) throw new Error('subscription disappeared during delivery');

      const last = BigInt(subscription.lastSequence);
      const current = BigInt(envelope.sequence);
      const result = current > last ? WorkzenWebhookOutcome.RECORDED : WorkzenWebhookOutcome.OUT_OF_ORDER;
      if (result === WorkzenWebhookOutcome.RECORDED) {
        await subscription.update({ lastSequence: envelope.sequence.toString() }, { transaction });
      }
      await WorkzenWebhookEvent.create({
        connectionId,
        organizationId: connection.organizationId,
        eventId: envelope.id,
        eventType: envelope.type,
        sequence: envelope.sequence.toString(),
        occurredAt: new Date(envelope.occurredAt),
        outcome: result,
      }, { transaction });
      return result;
    });
    return { kind: 'ACCEPTED', eventId: envelope.id, outcome };
  } catch (err) {
    // Two identical deliveries that raced past the lookup: the unique event ID keeps only one.
    if (err instanceof UniqueConstraintError) return { kind: 'DUPLICATE', eventId: envelope.id };
    throw err;
  }
}
