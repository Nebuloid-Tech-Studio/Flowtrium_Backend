import { Op } from 'sequelize';
import sequelize from '../config/database';
import { PLATFORM_ORG_NAME } from '../bootstrap';
import { OrganizationSetting } from '../models/organization.model';
import { User } from '../models/user.model';
import { Role as RoleRecord } from '../models/role.model';
import {
  SupportTicket,
  SupportTicketCategory,
  SupportTicketPriority,
  SupportTicketStatus,
} from '../models/support-ticket.model';
import { SupportTicketMessage } from '../models/support-ticket-message.model';
import { Role } from '../types';

/**
 * Shared support-ticket rules and the tenant side. UNTESTED and INACTIVE: no route mounts it yet.
 * Dependencies: migrations/add-support-tickets.sql and model registration in config/database.ts.
 *
 * Organization isolation: every query filters by the organization id from the verified token. A ticket from
 * another organization is reported as "not found" (404), never as forbidden, so ids cannot be probed.
 */

export class SupportError extends Error {
  constructor(message: string, public statusCode: number = 400) {
    super(message);
    this.name = 'SupportError';
  }
}

export interface TenantActor {
  userId: number;
  orgId: string;
  role: string;
}

export const SUPPORT_CATEGORIES = Object.values(SupportTicketCategory) as string[];
export const SUPPORT_STATUSES = Object.values(SupportTicketStatus) as string[];

/** Status changes a Super Admin may make. Anything else is refused with 409 and the state is left alone. */
export const ADMIN_STATUS_TRANSITIONS: Record<SupportTicketStatus, SupportTicketStatus[]> = {
  [SupportTicketStatus.OPEN]: [SupportTicketStatus.IN_PROGRESS],
  [SupportTicketStatus.IN_PROGRESS]: [SupportTicketStatus.WAITING_FOR_CUSTOMER, SupportTicketStatus.RESOLVED],
  [SupportTicketStatus.WAITING_FOR_CUSTOMER]: [SupportTicketStatus.IN_PROGRESS],
  // Reopening is allowed for the Super Admin as well as for a customer reply (see statusAfterCustomerReply).
  [SupportTicketStatus.RESOLVED]: [SupportTicketStatus.CLOSED, SupportTicketStatus.IN_PROGRESS],
  [SupportTicketStatus.CLOSED]: [],
};

export function canAdminMove(from: SupportTicketStatus, to: SupportTicketStatus): boolean {
  return ADMIN_STATUS_TRANSITIONS[from].includes(to);
}

/**
 * The status after a customer reply. A reply to a waiting ticket returns it to IN_PROGRESS. A reply to a resolved
 * ticket reopens it (IN_PROGRESS). A closed ticket cannot take replies, so the caller refuses that case first.
 */
export function statusAfterCustomerReply(status: SupportTicketStatus): SupportTicketStatus {
  if (status === SupportTicketStatus.WAITING_FOR_CUSTOMER || status === SupportTicketStatus.RESOLVED) {
    return SupportTicketStatus.IN_PROGRESS;
  }
  return status;
}

function clean(text: unknown): string {
  return typeof text === 'string' ? text.trim() : '';
}

/** Rejects NUL bytes, which PostgreSQL text cannot store. Other characters are kept as the user typed them. */
function hasNul(text: string): boolean {
  return text.includes('\u0000');
}

export function validateNewTicket(input: unknown): { category: SupportTicketCategory; subject: string; description: string } {
  const body = (input ?? {}) as Record<string, unknown>;
  const category = typeof body.category === 'string' ? body.category : '';
  if (!SUPPORT_CATEGORIES.includes(category)) throw new SupportError('Choose a category.', 400);

  const subject = clean(body.subject);
  if (subject.length < 3 || subject.length > 150 || hasNul(subject)) {
    throw new SupportError('The subject must be between 3 and 150 characters.', 400);
  }
  const description = clean(body.description);
  if (description.length < 10 || description.length > 5000 || hasNul(description)) {
    throw new SupportError('The description must be between 10 and 5000 characters.', 400);
  }
  return { category: category as SupportTicketCategory, subject, description };
}

export function validateMessage(input: unknown): string {
  const text = clean(input);
  if (text.length < 1 || text.length > 5000 || hasNul(text)) {
    throw new SupportError('A message must be between 1 and 5000 characters.', 400);
  }
  return text;
}

/** Safe pagination: a bounded page size and a 1-based page. Anything out of range falls back to the default. */
export function parsePaging(page: unknown, limit: unknown): { page: number; limit: number; offset: number } {
  const p = Math.max(1, Math.floor(Number(page)) || 1);
  const l = Math.min(50, Math.max(1, Math.floor(Number(limit)) || 20));
  return { page: p, limit: l, offset: (p - 1) * l };
}

/** Escapes LIKE wildcards so a search for "50%" finds that text, not everything. */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}

async function assertActiveOrganization(organizationId: string): Promise<void> {
  const organization = await OrganizationSetting.findByPk(organizationId, {
    attributes: ['id', 'companyName', 'status', 'deletionScheduledFor'],
  });
  if (!organization || organization.companyName === PLATFORM_ORG_NAME) {
    throw new SupportError('Organization not found', 404);
  }
  if (organization.status !== 'ACTIVE' || organization.deletionScheduledFor) {
    throw new SupportError('Your organization is not active, so support tickets cannot be changed.', 403);
  }
}

/** Owners see every ticket in their organization. Everyone else sees only the tickets they created. */
function visibleWhere(actor: TenantActor): Record<string, unknown> {
  const base: Record<string, unknown> = { organizationId: actor.orgId };
  if (actor.role !== Role.OWNER) base.createdBy = actor.userId;
  return base;
}

export async function listTenantTickets(actor: TenantActor, paging: { page: unknown; limit: unknown }) {
  const { page, limit, offset } = parsePaging(paging.page, paging.limit);
  const { rows, count } = await SupportTicket.findAndCountAll({
    where: visibleWhere(actor),
    order: [['updatedAt', 'DESC']],
    limit,
    offset,
  });
  const names = await nameMap(rows.map((t) => t.createdBy));
  return {
    items: rows.map((t) => ({
      id: t.id,
      subject: t.subject,
      category: t.category,
      status: t.status,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      resolvedAt: t.resolvedAt,
      closedAt: t.closedAt,
      createdByName: names.get(t.createdBy) ?? null,
    })),
    total: count,
    page,
    limit,
  };
}

/** The first message is the description, so the conversation is complete from the start. */
export async function createTenantTicket(actor: TenantActor, input: unknown) {
  await assertActiveOrganization(actor.orgId);
  const data = validateNewTicket(input);

  const ticketId = await sequelize.transaction(async (transaction) => {
    const ticket = await SupportTicket.create(
      {
        organizationId: actor.orgId,
        createdBy: actor.userId,
        category: data.category,
        subject: data.subject,
        status: SupportTicketStatus.OPEN,
        priority: SupportTicketPriority.NORMAL,
      },
      { transaction },
    );
    await SupportTicketMessage.create(
      { ticketId: ticket.id, senderId: actor.userId, message: data.description },
      { transaction },
    );
    return ticket.id;
  });

  return getTenantTicket(actor, ticketId);
}

/** Returns a ticket and its conversation, or 404 when it is not visible to this actor. */
export async function getTenantTicket(actor: TenantActor, ticketId: string) {
  const ticket = await SupportTicket.findOne({ where: { id: ticketId, ...visibleWhere(actor) } });
  if (!ticket) throw new SupportError('Ticket not found', 404);
  return ticketDetail(ticket, actor.userId);
}

export async function replyToTenantTicket(actor: TenantActor, ticketId: string, input: unknown) {
  await assertActiveOrganization(actor.orgId);
  const text = validateMessage(input);

  await sequelize.transaction(async (transaction) => {
    const ticket = await SupportTicket.findOne({
      where: { id: ticketId, ...visibleWhere(actor) },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (!ticket) throw new SupportError('Ticket not found', 404);
    if (ticket.status === SupportTicketStatus.CLOSED) {
      throw new SupportError('This ticket is closed. Create a new ticket for a new question.', 409);
    }

    await SupportTicketMessage.create({ ticketId: ticket.id, senderId: actor.userId, message: text }, { transaction });

    const next = statusAfterCustomerReply(ticket.status);
    if (next !== ticket.status) {
      // Reopening clears the resolved time, so it reflects the most recent resolution only.
      await ticket.update({ status: next, resolvedAt: null }, { transaction });
    }
  });

  return getTenantTicket(actor, ticketId);
}

/** Names of the given users. Tenant views get names only, never emails. */
export async function nameMap(userIds: number[]): Promise<Map<number, string>> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return new Map();
  const users = await User.findAll({
    where: { id: { [Op.in]: unique } },
    attributes: ['id', 'firstName', 'lastName'],
  });
  return new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`.trim()]));
}

/**
 * The conversation as a tenant sees it. A message is "from support" when its sender belongs to a different
 * organization (the Super Admin's platform organization). That is decided here, on the server, and no
 * organization id is returned.
 */
export async function ticketDetail(ticket: SupportTicket, viewerUserId: number) {
  const [messages, organization] = await Promise.all([
    SupportTicketMessage.findAll({ where: { ticketId: ticket.id }, order: [['createdAt', 'ASC']] }),
    OrganizationSetting.findByPk(ticket.organizationId, { attributes: ['companyName'] }),
  ]);
  const senderIds = messages.map((m) => m.senderId);
  // A support reply is one written by a Super Admin (system role SuperAdmin). Organization membership is not used:
  // a Super Admin's account can sit in the platform organization, and that is not what makes a reply "support".
  const senders = await User.findAll({
    where: { id: { [Op.in]: [...new Set(senderIds)] } },
    attributes: ['id', 'firstName', 'lastName'],
    include: [{ model: RoleRecord, attributes: ['name'] }],
  });
  const senderById = new Map(senders.map((u) => [u.id, u]));
  const creatorName = (await nameMap([ticket.createdBy])).get(ticket.createdBy) ?? null;

  return {
    id: ticket.id,
    organizationName: organization?.companyName ?? null,
    category: ticket.category,
    subject: ticket.subject,
    status: ticket.status,
    priority: ticket.priority,
    createdByName: creatorName,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    resolvedAt: ticket.resolvedAt,
    closedAt: ticket.closedAt,
    /** Whether the signed-in viewer may reply. Only the status decides this, because visibility already did. */
    canReply: ticket.status !== SupportTicketStatus.CLOSED,
    isOwnTicket: ticket.createdBy === viewerUserId,
    messages: messages.map((m) => {
      const sender = senderById.get(m.senderId);
      return {
        id: m.id,
        senderName: sender ? `${sender.firstName} ${sender.lastName}`.trim() : null,
        fromSupport: sender?.role?.name === 'SuperAdmin',
        message: m.message,
        createdAt: m.createdAt,
      };
    }),
  };
}
