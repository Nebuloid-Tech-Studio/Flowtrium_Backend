import { OrganizationSetting } from '../models/organization.model';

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
}

export async function getOrganization(): Promise<OrganizationSetting | null> {
  return OrganizationSetting.findOne();
}

export async function createOrganization(data: CreateOrganizationInput): Promise<OrganizationSetting> {
  const existing = await OrganizationSetting.findOne();
  if (existing) {
    throw new Error('Organization settings already exist');
  }

  return OrganizationSetting.create(data as any);
}

export async function updateOrganization(data: UpdateOrganizationInput): Promise<OrganizationSetting> {
  const org = await OrganizationSetting.findOne();
  if (!org) {
    throw new Error('Organization settings not found');
  }

  await org.update(data);
  return org;
}
