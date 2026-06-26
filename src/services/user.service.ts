import { Op } from 'sequelize';
import { User } from '../models/user.model';
import { Role } from '../types';

const SAFE_ATTRIBUTES = { exclude: ['password', 'refreshToken'] };

interface UserQuery {
  page?: number;
  limit?: number;
  search?: string;
}

export async function getUsers(currentUserRole: Role, currentUserId: number, query: UserQuery) {
  const page = query.page || 1;
  const limit = query.limit || 20;
  const offset = (page - 1) * limit;

  const where: any = {};

  if (currentUserRole === Role.MANAGER) {
    where.id = currentUserId;
  }

  if (query.search) {
    where[Op.or] = [
      { name: { [Op.iLike]: `%${query.search}%` } },
      { email: { [Op.iLike]: `%${query.search}%` } },
    ];
  }

  const { rows, count } = await User.findAndCountAll({
    where,
    attributes: SAFE_ATTRIBUTES,
    limit,
    offset,
    order: [['createdAt', 'DESC']],
  });

  return {
    users: rows,
    pagination: {
      page,
      limit,
      total: count,
      totalPages: Math.ceil(count / limit),
    },
  };
}

export async function getUserById(currentUserRole: Role, currentUserId: number, targetId: number) {
  if (currentUserRole === Role.MANAGER && targetId !== currentUserId) {
    throw new Error('Forbidden');
  }

  const user = await User.findByPk(targetId, { attributes: SAFE_ATTRIBUTES });
  if (!user) {
    throw new Error('User not found');
  }

  return user;
}
