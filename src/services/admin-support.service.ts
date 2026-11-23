import { Op } from 'sequelize';
import sequelize from '../config/database';
import { AdminAuditLog } from '../models/admin-audit-log.model';
import { OrganizationSetting } from '../models/organization.model';
import { User } from '../models/user.model';
import { SupportTicket, SupportTicketStatus } from '../models/support-ticket.model';
import { SupportTicketMessage } from '../models/support-ticket-message.model';
import {
  SUPPORT_CATEGORIES,
  SUPPORT_STATUSES,
  SupportError,
  canAdminMove,
  escapeLike,
  nameMap,
  parsePaging,
  ticketDetail,
  validateMessage,
} from './support-ticket.service';

/**
 * Super Admin side of support tickets. UNTESTED and INACTIVE: no route mounts it yet.
 *
 * Status changes run in one transaction with a row lock, and write an audit row in that transaction, so a
 * failed audit write rolls the change back. Replies do not change status (see GUIDE licensing-step9.md).
 */

interface Admin {
  id: number;
  email: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AdminTicketFilter {
  organizationId?: string;
  category?: string;
  status?: string;
  /** Matches the subject, the organization name, or an exact ticket id. */
  q?: string;
}

export async function listAdminTickets(filter: AdminTicketFilter, paging: { page: unknown; limit: unknown }) {
  const { page, limit, offset } = parsePaging(paging.page, paging.limit);
  const where: Record<string | symbol, unknown> = {};

  if (filter.organizationId) where.organizationId = filter.organizationId;
  if (filter.category) {
    if (!SUPPORT_CATEGORIES.includes(filter.category)) throw new SupportError('Unknown category', 400);
    where.category = filter.category;
  }
  if (filter.status) {
    if (!SUPPORT_STATUSES.includes(filter.status)) throw new SupportError('Unknown status', 400);
    where.status = filter.status;
  }

  const term = (filter.q ?? '').trim().slice(0, 150);
  if (term) {
    const pattern = `%${escapeLike(term)}%`;
    const orgs = await OrganizationSetting.findAll({
      where: { companyName: { [Op.iLike]: pattern } },
      attributes: ['id'],
    });
    const conditions: Record<string, unknown>[] = [
      { subject: { [Op.iLike]: pattern } },
      { organizationId: { [Op.in]: orgs.map((o) => o.id) } },
    ];
    if (UUID.test(term)) conditions.push({ id: term });
    where[Op.or] = conditions;
  }

  const { rows, count } = await SupportTicket.findAndCountAll({
    where,
    order: [['updatedAt', 'DESC']],
    limit,
    offset,
  });

  const [orgNames, creatorNames] = await Promise.all([
    organizationNames(rows.map((t) => t.organizationId)),
    creatorEmails(rows.map((t) => t.createdBy)),
  ]);

  return {
    items: rows.map((t) => ({
      id: t.id,
      organizationId: t.organizationId,
      organizationName: orgNames.get(t.organizationId) ?? null,
      subject: t.subject,
      category: t.category,
      status: t.status,
      createdBy: creatorNames.get(t.createdBy) ?? { id: t.createdBy, name: null, email: null },
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      resolvedAt: t.resolvedAt,
      closedAt: t.closedAt,
    })),
    total: count,
    page,
    limit,
  };
}

async function organizationNames(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const orgs = await OrganizationSetting.findAll({ where: { id: { [Op.in]: unique } }, attributes: ['id', 'companyName'] });
  return new Map(orgs.map((o) => [o.id, o.companyName]));
}

async function creatorEmails(ids: number[]): Promise<Map<number, { id: number; name: string | null; email: string | null }>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const users = await User.findAll({
    where: { id: { [Op.in]: unique } },
    attributes: ['id', 'firstName', 'lastName', 'email'],
  });
  return new Map(users.map((u) => [u.id, { id: u.id, name: `${u.firstName} ${u.lastName}`.trim(), email: u.email }]));
}

async function findTicket(ticketId: string): Promise<SupportTicket> {
  if (!UUID.test(ticketId)) throw new SupportError('Ticket not found', 404);
  const ticket = await SupportTicket.findByPk(ticketId);
  if (!ticket) throw new SupportError('Ticket not found', 404);
  return ticket;
}

export async function getAdminTicket(ticketId: string) {
  const ticket = await findTicket(ticketId);
  const detail = await ticketDetail(ticket, -1);
  const creator = (await creatorEmails([ticket.createdBy])).get(ticket.createdBy) ?? null;
  return { ...detail, createdBy: creator, assignedTo: ticket.assignedTo };
}

export async function replyAsSupport(ticketId: string, admin: Admin, input: unknown) {
  const text = validateMessage(input);
  const ticket = await findTicket(ticketId);
  await sequelize.transaction(async (transaction) => {
    const locked = await SupportTicket.findByPk(ticket.id, { lock: transaction.LOCK.UPDATE, transaction });
    if (!locked) throw new SupportError('Ticket not found', 404);
    if (locked.status === SupportTicketStatus.CLOSED) {
      throw new SupportError('This ticket is closed. Replies are no longer accepted.', 409);
    }
    await SupportTicketMessage.create({ ticketId: locked.id, senderId: admin.id, message: text }, { transaction });
  });
  return getAdminTicket(ticketId);
}

export async function changeTicketStatus(ticketId: string, admin: Admin, input: unknown) {
  const next = typeof (input as { status?: unknown })?.status === 'string'
    ? (input as { status: string }).status
    : '';
  if (!SUPPORT_STATUSES.includes(next)) throw new SupportError('Unknown status', 400);
  const target = next as SupportTicketStatus;

  const ticket = await findTicket(ticketId);
  const orgName = (await organizationNames([ticket.organizationId])).get(ticket.organizationId) ?? 'Organization';

  await sequelize.transaction(async (transaction) => {
    const locked = await SupportTicket.findByPk(ticket.id, { lock: transaction.LOCK.UPDATE, transaction });
    if (!locked) throw new SupportError('Ticket not found', 404);

    const from = locked.status;
    if (!canAdminMove(from, target)) {
      throw new SupportError(`A ticket cannot move from ${from.replace(/_/g, ' ').toLowerCase()} to ${target.replace(/_/g, ' ').toLowerCase()}.`, 409);
    }

    const now = new Date();
    await locked.update(
      {
        status: target,
        ...(target === SupportTicketStatus.RESOLVED ? { resolvedAt: now } : {}),
        // Reopening clears the resolved time, as a customer reopen does.
        ...(from === SupportTicketStatus.RESOLVED && target === SupportTicketStatus.IN_PROGRESS ? { resolvedAt: null } : {}),
        ...(target === SupportTicketStatus.CLOSED ? { closedAt: now } : {}),
      },
      { transaction },
    );

    const suffix = ` | ticket ${locked.id.slice(0, 8)} | ${from} -> ${target}`;
    await AdminAuditLog.create(
      {
        actorEmail: admin.email,
        action: 'SUPPORT_TICKET_STATUS',
        targetType: 'ORGANIZATION',
        targetId: locked.organizationId,
        targetName: `${orgName.slice(0, 255 - suffix.length)}${suffix}`,
      },
      { transaction },
    );
  });

  return getAdminTicket(ticketId);
}
