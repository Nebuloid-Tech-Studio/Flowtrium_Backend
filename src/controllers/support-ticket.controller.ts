import { Response } from 'express';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';
import * as tenant from '../services/support-ticket.service';
import * as admin from '../services/admin-support.service';

// UNTESTED and INACTIVE (Step 9). Mounted by nothing. Validation lives in the services, so these handlers only
// read the request and map errors to responses.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function respondWithError(err: unknown, res: Response, fallback: string): void {
  if (err instanceof tenant.SupportError) {
    sendError(res, err.message, err.statusCode);
    return;
  }
  console.error(`[support] storage error: ${err instanceof Error ? err.name : 'unknown error'}`);
  sendError(res, fallback, 503);
}

const UNAVAILABLE = 'Support tickets are not available on this server yet.';

function ticketId(req: AuthRequest, res: Response): string | null {
  const id = req.params.id as string;
  if (!UUID.test(id)) {
    sendError(res, 'Ticket not found', 404);
    return null;
  }
  return id;
}

/** The actor and organization come only from the verified token. Nothing in the body or query is trusted for them. */
function actor(req: AuthRequest): tenant.TenantActor {
  return { userId: req.user!.userId, orgId: req.user!.orgId, role: req.user!.role };
}

// Tenant

export async function listMine(req: AuthRequest, res: Response): Promise<void> {
  try {
    sendSuccess(res, await tenant.listTenantTickets(actor(req), { page: req.query.page, limit: req.query.limit }), 'Support tickets retrieved');
  } catch (err) {
    respondWithError(err, res, UNAVAILABLE);
  }
}

export async function createTicket(req: AuthRequest, res: Response): Promise<void> {
  try {
    sendSuccess(res, await tenant.createTenantTicket(actor(req), req.body), 'Support ticket submitted', 201);
  } catch (err) {
    respondWithError(err, res, 'The ticket was not submitted. Nothing was changed. Try again.');
  }
}

export async function getMine(req: AuthRequest, res: Response): Promise<void> {
  const id = ticketId(req, res);
  if (!id) return;
  try {
    sendSuccess(res, await tenant.getTenantTicket(actor(req), id), 'Support ticket retrieved');
  } catch (err) {
    respondWithError(err, res, UNAVAILABLE);
  }
}

export async function replyMine(req: AuthRequest, res: Response): Promise<void> {
  const id = ticketId(req, res);
  if (!id) return;
  try {
    sendSuccess(res, await tenant.replyToTenantTicket(actor(req), id, req.body?.message), 'Reply sent', 201);
  } catch (err) {
    respondWithError(err, res, 'The reply was not sent. Nothing was changed. Try again.');
  }
}

// Super Admin

export async function listAll(req: AuthRequest, res: Response): Promise<void> {
  try {
    const filter = {
      organizationId: typeof req.query.organizationId === 'string' ? req.query.organizationId : undefined,
      category: typeof req.query.category === 'string' ? req.query.category : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
    };
    if (filter.organizationId && !UUID.test(filter.organizationId)) {
      sendError(res, 'Invalid organization id', 400);
      return;
    }
    sendSuccess(res, await admin.listAdminTickets(filter, { page: req.query.page, limit: req.query.limit }), 'Support tickets retrieved');
  } catch (err) {
    respondWithError(err, res, UNAVAILABLE);
  }
}

export async function getAny(req: AuthRequest, res: Response): Promise<void> {
  const id = ticketId(req, res);
  if (!id) return;
  try {
    sendSuccess(res, await admin.getAdminTicket(id), 'Support ticket retrieved');
  } catch (err) {
    respondWithError(err, res, UNAVAILABLE);
  }
}

export async function replyAny(req: AuthRequest, res: Response): Promise<void> {
  const id = ticketId(req, res);
  if (!id) return;
  try {
    sendSuccess(res, await admin.replyAsSupport(id, { id: req.user!.userId, email: req.user!.email }, req.body), 'Reply sent', 201);
  } catch (err) {
    respondWithError(err, res, 'The reply was not sent. Nothing was changed. Try again.');
  }
}

export async function changeStatus(req: AuthRequest, res: Response): Promise<void> {
  const id = ticketId(req, res);
  if (!id) return;
  try {
    sendSuccess(
      res,
      await admin.changeTicketStatus(id, { id: req.user!.userId, email: req.user!.email }, req.body),
      'Status updated',
    );
  } catch (err) {
    respondWithError(err, res, 'The status was not changed. Nothing was changed. Try again.');
  }
}
