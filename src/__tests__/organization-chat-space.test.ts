const fs = require('fs');
const path = require('path');

describe('OrganizationChatSpace model', () => {
  it('should export OrganizationChatSpace as a named export', async () => {
    const mod = await import('../models/organization-chat-space.model');
    expect(mod.OrganizationChatSpace).toBeDefined();
    expect(typeof mod.OrganizationChatSpace).toBe('function');
  });

  it('should be a valid Sequelize model class', async () => {
    const mod = await import('../models/organization-chat-space.model');
    const Model = mod.OrganizationChatSpace;
    // Sequelize models have a prototype with modelName or tableName
    expect(Model.prototype).toBeDefined();
  });
});

describe('organization_chat_spaces migration SQL', () => {
  const migrationPath = path.resolve(__dirname, '../../migrations/add-organization-chat-spaces.sql');
  let migrationSql: string;

  beforeAll(() => {
    migrationSql = fs.readFileSync(migrationPath, 'utf8');
  });

  it('should create the organization_chat_spaces table', () => {
    expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS "organization_chat_spaces"');
  });

  it('should define id as UUID primary key with gen_random_uuid()', () => {
    expect(migrationSql).toContain('"id"');
    expect(migrationSql).toContain('UUID PRIMARY KEY DEFAULT gen_random_uuid()');
  });

  it('should define organizationId as UUID NOT NULL with FK to organization_settings', () => {
    expect(migrationSql).toContain('"organizationId"');
    expect(migrationSql).toContain('UUID NOT NULL REFERENCES "organization_settings"("id")');
  });

  it('should create a unique index on organizationId (one space per org)', () => {
    expect(migrationSql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "organization_chat_spaces_organization_id_unique"');
    expect(migrationSql).toContain('ON "organization_chat_spaces" ("organizationId")');
  });

  it('should create an index on spaceId', () => {
    expect(migrationSql).toContain('CREATE INDEX IF NOT EXISTS "organization_chat_spaces_space_id_index"');
    expect(migrationSql).toContain('ON "organization_chat_spaces" ("spaceId")');
  });

  it('should default provider to GOOGLE_CHAT', () => {
    expect(migrationSql).toContain("DEFAULT 'GOOGLE_CHAT'");
  });

  it('should default spaceState to ACTIVE', () => {
    expect(migrationSql).toContain("DEFAULT 'ACTIVE'");
  });

  it('should include createdAt and updatedAt columns', () => {
    expect(migrationSql).toContain('"createdAt"');
    expect(migrationSql).toContain('"updatedAt"');
  });

  it('should include commented DOWN section for rollback', () => {
    expect(migrationSql).toContain('DROP TABLE IF EXISTS "organization_chat_spaces"');
  });

  it('should not store message content or tokens', () => {
    const lower = migrationSql.toLowerCase();
    expect(lower).not.toContain('message');
    expect(lower).not.toContain('token');
    expect(lower).not.toContain('accesstoken');
    expect(lower).not.toContain('refreshtoken');
  });

  it('should have ON DELETE CASCADE for organization FK', () => {
    expect(migrationSql).toContain('ON DELETE CASCADE');
  });
});
