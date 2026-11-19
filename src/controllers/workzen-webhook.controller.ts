import { Request, Response } from 'express';
import { receiveWorkzenDelivery } from '../services/workzen-webhook.service';
import { WORKZEN_SIGNATURE_HEADER } from '../utils/workzen-webhook';

/**
 * WorkZen's delivery endpoint for one connection. The body is the exact raw bytes (see app.ts).
 *  - 2xx: accepted, or already seen (duplicate). WorkZen stops retrying.
 *  - 400: malformed signature or event. 401: bad or expired signature. 404: unknown or inactive connection.
 * Nothing about the payload or the secrets is written to logs.
 */
export async function receiveWorkzenWebhook(req: Request, res: Response): Promise<void> {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : null;
  if (!rawBody) {
    res.status(400).json({ success: false, message: 'Request body is required' });
    return;
  }
  try {
    const result = await receiveWorkzenDelivery(
      String(req.params.connectionId),
      rawBody,
      req.get(WORKZEN_SIGNATURE_HEADER),
    );
    switch (result.kind) {
      case 'ACCEPTED':
        res.status(200).json({ received: true, outcome: result.outcome });
        return;
      case 'DUPLICATE':
        res.status(200).json({ received: true, duplicate: true });
        return;
      case 'MALFORMED_SIGNATURE':
      case 'INVALID_EVENT':
        res.status(400).json({ success: false, message: 'Malformed webhook delivery' });
        return;
      case 'SIGNATURE_EXPIRED':
      case 'BAD_SIGNATURE':
        res.status(401).json({ success: false, message: 'Invalid webhook signature' });
        return;
      case 'NOT_FOUND':
        res.status(404).json({ success: false, message: 'Not found' });
        return;
      default:
        res.status(500).json({ success: false, message: 'Internal server error' });
    }
  } catch (err) {
    console.error('[WorkZen:webhook] processing failed', err instanceof Error ? err.name : 'unknown');
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
}
