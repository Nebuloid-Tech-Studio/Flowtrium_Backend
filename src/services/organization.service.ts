import { OrganizationSetting } from "../models/organization.model";

interface CreateOrganizationInput {
  companyName: string;
  legalCompanyName?: string;
  websiteUrl?: string;
  gstNumber?: string;
  vatNumber?: string;
  businessAddress: string;
}

interface UpdateOrganizationInput {
  companyName?: string;
  legalCompanyName?: string;
  websiteUrl?: string;
  gstNumber?: string;
  vatNumber?: string;
  businessAddress?: string;
  timezone?: string;
  dateFormat?: string;
  timeFormat?: string;
  currency?: string;
}

export async function getOrganization(
  organizationId: string,
): Promise<OrganizationSetting | null> {
  return OrganizationSetting.findOne({ where: { id: organizationId } });
}

export async function createOrganization(
  data: CreateOrganizationInput,
): Promise<OrganizationSetting> {
  const existing = await OrganizationSetting.findOne();
  if (existing) {
    throw new Error("Organization settings already exist");
  }

  return OrganizationSetting.create(data as any);
}

const EDITABLE_FIELDS: (keyof UpdateOrganizationInput)[] = [
  "companyName",
  "legalCompanyName",
  "websiteUrl",
  "gstNumber",
  "vatNumber",
  "businessAddress",
  "timezone",
  "dateFormat",
  "timeFormat",
  "currency",
];

export async function updateOrganization(
  organizationId: string,
  data: UpdateOrganizationInput,
): Promise<OrganizationSetting> {
  const org = await OrganizationSetting.findOne({
    where: { id: organizationId },
  });
  if (!org) {
    throw new Error("Organization settings not found");
  }

  // Only these fields may be changed here. Status and scheduled deletion belong to the Super Admin.
  const changes: UpdateOrganizationInput = {};
  for (const field of EDITABLE_FIELDS) {
    if (data[field] !== undefined) {
      changes[field] = data[field];
    }
  }

  await org.update(changes);
  return org;
}
