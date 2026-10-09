import { Op } from 'sequelize';
import sequelize from '../config/database';
import { OrganizationSetting } from '../models/organization.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { PLATFORM_ORG_NAME } from '../bootstrap';

export async function listOrganizations() {
  const organizations = await OrganizationSetting.findAll({
    where: { companyName: { [Op.ne]: PLATFORM_ORG_NAME } },
    attributes: [
      'id',
      'companyName',
      'businessAddress',
      'createdAt',
      [
        sequelize.literal('(SELECT COUNT(*) FROM "users" WHERE "users"."organizationId" = "OrganizationSetting"."id")'),
        'userCount',
      ],
    ],
    order: [['createdAt', 'DESC']],
  });

  return organizations.map((org) => {
    const row = org.toJSON() as Record<string, unknown>;
    return { ...row, userCount: Number(row.userCount) };
  });
}

export async function listUsers() {
  return User.findAll({
    attributes: ['id', 'firstName', 'lastName', 'email', 'status', 'roleId', 'organizationId', 'lastLogin', 'createdAt'],
    include: [
      { model: Role, attributes: ['name'], where: { name: { [Op.ne]: 'SuperAdmin' } } },
      { model: OrganizationSetting, attributes: ['companyName'] },
    ],
    order: [['createdAt', 'DESC']],
  });
}
