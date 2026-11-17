import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import sequelize from '../config/database';
import { DeviceAgent, DeviceType } from '../models/device-agent.model';
import { AttendanceError } from '../utils/attendance';
import { recordActivity } from './activity-event.service';

export function agentSummary(agent: DeviceAgent) {
  return { id: agent.id, name: agent.name, agentKey: agent.agentKey, deviceType: agent.deviceType,
    isActive: agent.isActive, revokedAt: agent.revokedAt, lastSeenAt: agent.lastSeenAt, lastIp: agent.lastIp, createdAt: agent.createdAt };
}

export async function registerAgent(organizationId: string, userId: number, input: { name: string; deviceType: DeviceType }) {
  const agentSecret = `ag_s_${crypto.randomBytes(32).toString('hex')}`;
  const agent = await DeviceAgent.create({ organizationId, registeredBy: userId, ...input,
    agentKey: `ag_k_${crypto.randomBytes(24).toString('hex')}`, agentSecretHash: await bcrypt.hash(agentSecret, 12) });
  await recordActivity({ organizationId, userId, action: 'DEVICE_REGISTERED', subject: agent.name, details: { agentId: agent.id } });
  return { ...agentSummary(agent), agentSecret };
}

export async function listAgents(organizationId: string) {
  return (await DeviceAgent.findAll({ where: { organizationId }, order: [['createdAt', 'DESC']] })).map(agentSummary);
}

export async function changeAgent(organizationId: string, userId: number, id: string, input: { name?: string; isActive?: boolean }, revoke = false) {
  const agent = await sequelize.transaction(async (transaction) => {
    const row = await DeviceAgent.findOne({ where: { id, organizationId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!row) throw new AttendanceError('Device not found', 404);
    if (row.revokedAt) throw new AttendanceError('This device has been permanently revoked', 409);
    await row.update(revoke ? { isActive: false, revokedAt: new Date() } : input, { transaction });
    return row;
  });
  await recordActivity({ organizationId, userId, action: revoke ? 'DEVICE_REVOKED' : 'DEVICE_UPDATED', subject: agent.name, details: { agentId: id, ...input } });
  return agentSummary(agent);
}

export async function authenticateAgent(organizationId: string, key: string, secret: string) {
  if (!/^ag_k_[a-f0-9]{48}$/.test(key) || !/^ag_s_[a-f0-9]{64}$/.test(secret)) return null;
  const agent = await DeviceAgent.findOne({ where: { organizationId, agentKey: key, isActive: true, revokedAt: null } });
  if (!agent || !await bcrypt.compare(secret, agent.agentSecretHash)) return null;
  return agent;
}
