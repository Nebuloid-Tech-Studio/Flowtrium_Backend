import { Op } from 'sequelize';
import sequelize from '../config/database';
import { OrganizationSetting } from '../models/organization.model';
import { OrganizationWorkingSchedule } from '../models/organization-working-schedule.model';
import { OrganizationNonWorkingDay } from '../models/organization-non-working-day.model';
import { OrganizationHoliday } from '../models/organization-holiday.model';
import { DayOfWeek, HolidayType, ShiftType } from '../types';

const DAY_ORDER_LOWER: Record<DayOfWeek, string> = {
  [DayOfWeek.MONDAY]: 'monday',
  [DayOfWeek.TUESDAY]: 'tuesday',
  [DayOfWeek.WEDNESDAY]: 'wednesday',
  [DayOfWeek.THURSDAY]: 'thursday',
  [DayOfWeek.FRIDAY]: 'friday',
  [DayOfWeek.SATURDAY]: 'saturday',
  [DayOfWeek.SUNDAY]: 'sunday',
};

async function getOrganizationId(): Promise<string> {
  const org = await OrganizationSetting.findOne({ attributes: ['id'] });
  if (!org) {
    throw new Error('Organization not found');
  }
  return org.id;
}

export async function getSchedule(): Promise<OrganizationWorkingSchedule | null> {
  const organizationId = await getOrganizationId();
  return OrganizationWorkingSchedule.findOne({ where: { organizationId } });
}

export async function upsertSchedule(startTime: string, endTime: string, shiftType: ShiftType, nonWorkingDays?: DayOfWeek[]): Promise<OrganizationWorkingSchedule> {
  const organizationId = await getOrganizationId();

  return sequelize.transaction(async (t) => {
    let schedule = await OrganizationWorkingSchedule.findOne({ where: { organizationId }, transaction: t });

    if (schedule) {
      await schedule.update({ startTime, endTime, shiftType }, { transaction: t });
    } else {
      schedule = await OrganizationWorkingSchedule.create(
        { organizationId, startTime, endTime, shiftType },
        { transaction: t },
      );
    }

    if (nonWorkingDays !== undefined) {
      await OrganizationNonWorkingDay.destroy({ where: { organizationId }, transaction: t });
      if (nonWorkingDays.length > 0) {
        await OrganizationNonWorkingDay.bulkCreate(
          nonWorkingDays.map((dayOfWeek) => ({ organizationId, dayOfWeek })),
          { transaction: t },
        );
      }
    }

    return schedule;
  });
}

function buildWorkingDaysMap(nonWorkingDays: OrganizationNonWorkingDay[]): Record<string, boolean> {
  const nonWorkingSet = new Set(nonWorkingDays.map((d) => d.dayOfWeek));
  const result: Record<string, boolean> = {};
  for (const [enumVal, lowerKey] of Object.entries(DAY_ORDER_LOWER)) {
    result[lowerKey] = !nonWorkingSet.has(enumVal as DayOfWeek);
  }
  return result;
}

export async function getNonWorkingDays(): Promise<DayOfWeek[]> {
  const organizationId = await getOrganizationId();
  const rows = await OrganizationNonWorkingDay.findAll({ where: { organizationId } });
  return rows.map((r) => r.dayOfWeek);
}

export async function getWorkingDays(): Promise<{ workingDays: Record<string, boolean> }> {
  const organizationId = await getOrganizationId();
  const nonWorkingDays = await OrganizationNonWorkingDay.findAll({ where: { organizationId } });
  return { workingDays: buildWorkingDaysMap(nonWorkingDays) };
}

export async function updateWorkingDays(days: { dayOfWeek: DayOfWeek; isWorkingDay: boolean }[]): Promise<{ workingDays: Record<string, boolean> }> {
  const hasWorkingDay = days.some((d) => d.isWorkingDay);
  if (!hasWorkingDay) {
    throw new Error('At least one working day must be enabled');
  }

  const organizationId = await getOrganizationId();
  const nonWorkingDays = days.filter((d) => !d.isWorkingDay).map((d) => ({
    dayOfWeek: d.dayOfWeek,
    organizationId,
  }));

  await sequelize.transaction(async (t) => {
    await OrganizationNonWorkingDay.destroy({ where: { organizationId }, transaction: t });
    if (nonWorkingDays.length > 0) {
      await OrganizationNonWorkingDay.bulkCreate(nonWorkingDays, { transaction: t });
    }
  });

  const saved = await OrganizationNonWorkingDay.findAll({ where: { organizationId } });
  return { workingDays: buildWorkingDaysMap(saved) };
}

export async function getHolidays(): Promise<OrganizationHoliday[]> {
  const organizationId = await getOrganizationId();
  return OrganizationHoliday.findAll({
    where: { organizationId },
    order: [['holidayDate', 'ASC']],
  });
}

export async function createHoliday(data: { name: string; holidayDate: string; holidayType: HolidayType; description?: string }): Promise<OrganizationHoliday> {
  const organizationId = await getOrganizationId();

  const existing = await OrganizationHoliday.findOne({
    where: { organizationId, holidayDate: data.holidayDate },
  });
  if (existing) {
    throw new Error('A holiday already exists on this date');
  }

  return OrganizationHoliday.create({ ...data, organizationId });
}

export async function updateHoliday(
  holidayId: string,
  data: { name?: string; holidayDate?: string; holidayType?: HolidayType; description?: string },
): Promise<OrganizationHoliday> {
  const organizationId = await getOrganizationId();

  const holiday = await OrganizationHoliday.findOne({ where: { id: holidayId, organizationId } });
  if (!holiday) {
    throw new Error('Holiday not found');
  }

  if (data.holidayDate) {
    const duplicate = await OrganizationHoliday.findOne({
      where: { organizationId, holidayDate: data.holidayDate, id: { [Op.ne]: holidayId } },
    });
    if (duplicate) {
      throw new Error('A holiday already exists on this date');
    }
  }

  await holiday.update(data);
  return holiday;
}

export async function deleteHoliday(holidayId: string): Promise<void> {
  const organizationId = await getOrganizationId();

  const holiday = await OrganizationHoliday.findOne({ where: { id: holidayId, organizationId } });
  if (!holiday) {
    throw new Error('Holiday not found');
  }

  await holiday.destroy();
}
