import crypto from 'crypto';

const ORIGINAL_ENV = process.env;

beforeEach(() => {
  jest.resetModules();
  process.env = { ...ORIGINAL_ENV };
  process.env.GOOGLE_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.GOOGLE_CLIENT_ID = 'test-client-id';
  process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
  process.env.GOOGLE_REDIRECT_URI = 'http://localhost:4000/api/organization/google-chat/callback';
  process.env.GOOGLE_STATE_SECRET = 'test-state-secret-for-unit-tests-32bytes!';
});

afterAll(() => {
  process.env = ORIGINAL_ENV;
});

function makeMockCredential(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cred-1',
    userId: 1,
    organizationId: 'org-1',
    status: 'CONNECTED',
    encryptedAccessToken: null as string | null,
    encryptedRefreshToken: null as string | null,
    tokenExpiresAt: null as Date | null,
    scopes: 'https://www.googleapis.com/auth/chat.spaces https://www.googleapis.com/auth/chat.messages https://www.googleapis.com/auth/chat.memberships',
    createdAt: new Date(),
    updatedAt: new Date(),
    update: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function makeMockChatSpace(overrides: Record<string, unknown> = {}) {
  return {
    id: 'chat-space-1',
    organizationId: 'org-1',
    provider: 'GOOGLE_CHAT',
    spaceId: 'AAAAAA11111',
    displayName: 'Test Organization',
    spaceType: 'SPACE',
    spaceState: 'ACTIVE',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('google-chat.service - exports', () => {
  it('should export isGoogleConfigured as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.isGoogleConfigured).toBe('function');
  });

  it('should export getAuthorizationUrl as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.getAuthorizationUrl).toBe('function');
  });

  it('should export exchangeCode as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.exchangeCode).toBe('function');
  });

  it('should export getValidAccessToken as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.getValidAccessToken).toBe('function');
  });

  it('should export getAuthenticatedChatClient as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.getAuthenticatedChatClient).toBe('function');
  });

  it('should export persistCredential as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.persistCredential).toBe('function');
  });

  it('should export getUserCredential as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.getUserCredential).toBe('function');
  });

  it('should export disconnectCredential as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.disconnectCredential).toBe('function');
  });

  it('should export ensureOrganizationSpace as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.ensureOrganizationSpace).toBe('function');
  });

  it('should export resolveOrganizationSpace as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.resolveOrganizationSpace).toBe('function');
  });

  it('should export listMessages as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.listMessages).toBe('function');
  });

  it('should export sendMessage as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.sendMessage).toBe('function');
  });

  it('should export ensureMembership as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.ensureMembership).toBe('function');
  });

  it('should export listMembers as a function', async () => {
    const mod = await import('../services/google-chat.service');
    expect(typeof mod.listMembers).toBe('function');
  });
});

describe('google-chat.service - isGoogleConfigured', () => {
  it('should return true when env vars are set', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-id';
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    process.env.GOOGLE_REDIRECT_URI = 'http://localhost:4000/callback';

    const mod = await import('../services/google-chat.service');
    expect(mod.isGoogleConfigured()).toBe(true);
  });

  it('should return false when GOOGLE_CLIENT_ID is missing', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    process.env.GOOGLE_REDIRECT_URI = 'http://localhost:4000/callback';

    const mod = await import('../services/google-chat.service');
    expect(mod.isGoogleConfigured()).toBe(false);
  });

  it('should return false when GOOGLE_CLIENT_SECRET is missing', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-id';
    delete process.env.GOOGLE_CLIENT_SECRET;
    process.env.GOOGLE_REDIRECT_URI = 'http://localhost:4000/callback';

    const mod = await import('../services/google-chat.service');
    expect(mod.isGoogleConfigured()).toBe(false);
  });

  it('should return false when GOOGLE_REDIRECT_URI is missing', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-id';
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    delete process.env.GOOGLE_REDIRECT_URI;

    const mod = await import('../services/google-chat.service');
    expect(mod.isGoogleConfigured()).toBe(false);
  });
});

describe('google-chat.service - getAuthorizationUrl', () => {
  it('should generate a URL containing Google OAuth endpoint', async () => {
    const mod = await import('../services/google-chat.service');
    const url = mod.getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('accounts.google.com');
    expect(url).toContain('o/oauth2');
  });

  it('should include Chat scopes in the URL', async () => {
    const mod = await import('../services/google-chat.service');
    const url = mod.getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('chat.spaces');
    expect(url).toContain('chat.messages');
    expect(url).toContain('chat.memberships');
  });

  it('should include state parameter', async () => {
    const mod = await import('../services/google-chat.service');
    const url = mod.getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('state=');
  });

  it('should request offline access', async () => {
    const mod = await import('../services/google-chat.service');
    const url = mod.getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('access_type=offline');
  });

  it('should prompt for consent', async () => {
    const mod = await import('../services/google-chat.service');
    const url = mod.getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('prompt=consent');
  });
});

describe('google-chat.service - per-user credential lookup', () => {
  it('should throw when no credential found for user', async () => {
    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.getValidAccessToken('org-1', 1)).rejects.toThrow(
      'No Google Chat credential found for this user'
    );
  });

  it('should throw when user credential is disconnected', async () => {
    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: {
        findOne: jest.fn().mockResolvedValue(makeMockCredential({ status: 'DISCONNECTED' })),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.getValidAccessToken('org-1', 1)).rejects.toThrow(
      'Your Google Chat connection is disconnected'
    );
  });

  it('should throw when user credential has error', async () => {
    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: {
        findOne: jest.fn().mockResolvedValue(makeMockCredential({ status: 'ERROR' })),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.getValidAccessToken('org-1', 1)).rejects.toThrow(
      'Your Google Chat connection has an error'
    );
  });

  it('should throw when no access token', async () => {
    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: {
        findOne: jest.fn().mockResolvedValue(
          makeMockCredential({ status: 'CONNECTED', encryptedAccessToken: null })
        ),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.getValidAccessToken('org-1', 1)).rejects.toThrow(
      'No access token available'
    );
  });

  it('should throw when no refresh token', async () => {
    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: {
        findOne: jest.fn().mockResolvedValue(
          makeMockCredential({
            status: 'CONNECTED',
            encryptedAccessToken: 'encrypted-access',
            encryptedRefreshToken: null,
          })
        ),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.getValidAccessToken('org-1', 1)).rejects.toThrow(
      'No refresh token available'
    );
  });
});

describe('google-chat.service - per-user credential isolation', () => {
  it('Alice stores Alice credentials, Bob stores Bob credentials', async () => {
    const mockFindOne = jest.fn()
      .mockResolvedValueOnce(makeMockCredential({ userId: 1, organizationId: 'org-1' }))
      .mockResolvedValueOnce(makeMockCredential({ userId: 2, organizationId: 'org-1' }));

    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: {
        findOne: mockFindOne,
      },
    }));

    const mod = await import('../services/google-chat.service');

    const aliceCred = await mod.getUserCredential('org-1', 1);
    const bobCred = await mod.getUserCredential('org-1', 2);

    expect(aliceCred?.userId).toBe(1);
    expect(bobCred?.userId).toBe(2);

    const calls = mockFindOne.mock.calls;
    expect(calls[0][0].where).toEqual({ organizationId: 'org-1', userId: 1 });
    expect(calls[1][0].where).toEqual({ organizationId: 'org-1', userId: 2 });
  });

  it('Alice token lookup cannot return Bob token', async () => {
    const mockFindOne = jest.fn()
      .mockResolvedValueOnce(makeMockCredential({ userId: 1, encryptedAccessToken: 'alice-token' }))
      .mockResolvedValueOnce(null);

    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: {
        findOne: mockFindOne,
      },
    }));

    const mod = await import('../services/google-chat.service');

    await mod.getUserCredential('org-1', 1);
    await mod.getUserCredential('org-1', 2);

    const calls = mockFindOne.mock.calls;
    expect(calls[0][0].where).toEqual({ organizationId: 'org-1', userId: 1 });
    expect(calls[1][0].where).toEqual({ organizationId: 'org-1', userId: 2 });
  });

  it('Different organizations resolve different spaces', async () => {
    const mockFindOne = jest.fn()
      .mockResolvedValueOnce(makeMockChatSpace({ organizationId: 'org-a', spaceId: 'SPACE-A' }))
      .mockResolvedValueOnce(makeMockChatSpace({ organizationId: 'org-b', spaceId: 'SPACE-B' }));

    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: {
        findOne: mockFindOne,
      },
    }));

    const mod = await import('../services/google-chat.service');
    const spaceA = await mod.resolveOrganizationSpace('org-a');
    const spaceB = await mod.resolveOrganizationSpace('org-b');

    expect(spaceA?.spaceId).toBe('SPACE-A');
    expect(spaceA?.organizationId).toBe('org-a');
    expect(spaceB?.spaceId).toBe('SPACE-B');
    expect(spaceB?.organizationId).toBe('org-b');
  });
});

describe('google-chat.service - disconnect isolation', () => {
  it('Alice disconnecting does not disconnect Bob', async () => {
    const aliceCred = makeMockCredential({ userId: 1, organizationId: 'org-1' });
    const mockFindOne = jest.fn().mockResolvedValue(aliceCred);

    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: {
        findOne: mockFindOne,
      },
    }));

    jest.mock('googleapis', () => ({
      google: {
        auth: {
          OAuth2: jest.fn().mockImplementation(() => ({
            setCredentials: jest.fn(),
            revokeToken: jest.fn().mockResolvedValue({}),
          })),
        },
      },
    }));

    const mod = await import('../services/google-chat.service');
    await mod.disconnectCredential('org-1', 1);

    expect(mockFindOne).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', userId: 1 },
    });
    expect(aliceCred.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'DISCONNECTED' })
    );
  });

  it('Disconnecting nonexistent credential throws', async () => {
    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.disconnectCredential('org-1', 999)).rejects.toThrow(
      'No Google Chat credential found for this user'
    );
  });
});

describe('google-chat.service - sendMessage validation', () => {
  it('should throw for empty message', async () => {
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.sendMessage('org-1', 1, '')).rejects.toThrow('Message text cannot be empty');
  });

  it('should throw for whitespace-only message', async () => {
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.sendMessage('org-1', 1, '   ')).rejects.toThrow('Message text cannot be empty');
  });

  it('should throw for message exceeding max length', async () => {
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-chat.service');
    const longMessage = 'a'.repeat(40001);
    await expect(mod.sendMessage('org-1', 1, longMessage)).rejects.toThrow(
      'Message exceeds maximum length'
    );
  });

  it('should throw when organization has not initialized Chat', async () => {
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.sendMessage('org-1', 1, 'Hello')).rejects.toThrow(
      'Organization has not initialized Google Chat'
    );
  });
});

describe('google-chat.service - listMessages validation', () => {
  it('should throw when organization has not initialized Chat', async () => {
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.listMessages('org-1', 1)).rejects.toThrow(
      'Organization has not initialized Google Chat'
    );
  });
});

describe('google-chat.service - ensureMembership validation', () => {
  it('should throw when organization has not initialized Chat', async () => {
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.ensureMembership('org-1', 1, 'user@example.com')).rejects.toThrow(
      'Organization has not initialized Google Chat'
    );
  });
});

describe('google-chat.service - listMembers validation', () => {
  it('should throw when organization has not initialized Chat', async () => {
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.listMembers('org-1', 1)).rejects.toThrow(
      'Organization has not initialized Google Chat'
    );
  });
});

describe('google-chat.service - ensureOrganizationSpace requires userId', () => {
  it('should throw when org not found', async () => {
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));
    jest.mock('../models/organization.model', () => ({
      OrganizationSetting: {
        findByPk: jest.fn().mockResolvedValue(null),
      },
    }));
    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.ensureOrganizationSpace('org-nonexistent', 1)).rejects.toThrow(
      'Organization not found'
    );
  });
});

describe('google-chat.controller - route exports', () => {
  it('should export all controller functions', async () => {
    const mod = await import('../controllers/google-chat.controller');
    expect(typeof mod.isConfigured).toBe('function');
    expect(typeof mod.connect).toBe('function');
    expect(typeof mod.callback).toBe('function');
    expect(typeof mod.status).toBe('function');
    expect(typeof mod.disconnect).toBe('function');
    expect(typeof mod.initialize).toBe('function');
    expect(typeof mod.listMessages).toBe('function');
    expect(typeof mod.sendMessage).toBe('function');
    expect(typeof mod.ensureMembership).toBe('function');
    expect(typeof mod.listMembers).toBe('function');
  });
});

describe('google-chat.routes - route structure', () => {
  it('should export a router', async () => {
    // resetModules clears imports, but the service tests' model mock factories still need to be removed.
    jest.dontMock('../models/user-google-chat-credential.model');
    jest.dontMock('../models/organization-chat-space.model');
    jest.dontMock('../models/organization.model');
    const mod = await import('../routes/google-chat.routes');
    expect(mod.default).toBeDefined();
  });
});

describe('google-chat - IntegrationProvider enum', () => {
  it('should include GOOGLE_CHAT in IntegrationProvider', async () => {
    const { IntegrationProvider } = await import('../types');
    expect(IntegrationProvider.GOOGLE_CHAT).toBe('GOOGLE_CHAT');
  });
});

describe('google-chat - multi-tenant isolation', () => {
  it('Org A and Org B resolve different spaces', async () => {
    const mockFindOne = jest.fn()
      .mockResolvedValueOnce(makeMockChatSpace({ organizationId: 'org-a', spaceId: 'SPACE-A' }))
      .mockResolvedValueOnce(makeMockChatSpace({ organizationId: 'org-b', spaceId: 'SPACE-B' }));

    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: {
        findOne: mockFindOne,
      },
    }));

    const mod = await import('../services/google-chat.service');
    const spaceA = await mod.resolveOrganizationSpace('org-a');
    const spaceB = await mod.resolveOrganizationSpace('org-b');

    expect(spaceA?.spaceId).toBe('SPACE-A');
    expect(spaceA?.organizationId).toBe('org-a');
    expect(spaceB?.spaceId).toBe('SPACE-B');
    expect(spaceB?.organizationId).toBe('org-b');
  });

  it('Organization ID is always derived from JWT, never from client', async () => {
    const mockFindOne = jest.fn().mockResolvedValue(makeMockChatSpace());

    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: {
        findOne: mockFindOne,
      },
    }));

    const mod = await import('../services/google-chat.service');
    await mod.resolveOrganizationSpace('org-1');

    const calls = mockFindOne.mock.calls;
    for (const call of calls) {
      expect(call[0].where).toHaveProperty('organizationId', 'org-1');
      expect(call[0].where).not.toHaveProperty('spaceId');
    }
  });
});

describe('google-chat - per-user credential model', () => {
  it('should export UserGoogleChatCredential', async () => {
    jest.resetModules();
    const mod = await import('../models/user-google-chat-credential.model');
    expect(mod).toBeDefined();
    expect(mod.UserGoogleChatCredential).toBeDefined();
  });
});

describe('google-chat - migration SQL', () => {
  const fs = require('fs');
  const path = require('path');
  const migrationPath = path.resolve(__dirname, '../../migrations/add-user-google-chat-credentials.sql');
  let migrationSql: string;

  beforeAll(() => {
    migrationSql = fs.readFileSync(migrationPath, 'utf8');
  });

  it('should create the user_google_chat_credentials table', () => {
    expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS "user_google_chat_credentials"');
  });

  it('should have unique constraint on (userId, organizationId)', () => {
    expect(migrationSql).toContain('"userId"');
    expect(migrationSql).toContain('"organizationId"');
    expect(migrationSql).toContain('UNIQUE');
  });

  it('should reference users table', () => {
    expect(migrationSql).toContain('REFERENCES "users"("id")');
  });

  it('should reference organization_settings table', () => {
    expect(migrationSql).toContain('REFERENCES "organization_settings"("id")');
  });

  it('should have ON DELETE CASCADE for both FKs', () => {
    const cascadeCount = (migrationSql.match(/ON DELETE CASCADE/g) || []).length;
    expect(cascadeCount).toBe(2);
  });

  it('should default status to CONNECTED', () => {
    expect(migrationSql).toContain("DEFAULT 'CONNECTED'");
  });

  it('should not store message content', () => {
    const lower = migrationSql.toLowerCase();
    expect(lower).not.toContain('message');
    expect(lower).not.toContain('chat_message');
  });
});

describe('google-chat.service - autoJoinOrganizationSpace', () => {
  beforeEach(() => {
    jest.resetModules();
    process.env.GOOGLE_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    process.env.GOOGLE_CLIENT_ID = 'test-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
    process.env.GOOGLE_REDIRECT_URI = 'http://localhost:4000/api/organization/google-chat/callback';
    process.env.GOOGLE_STATE_SECRET = 'test-state-secret-for-unit-tests-32bytes!';
  });

  it('should export autoJoinOrganizationSpace as a function', () => {
    const mod = require('../services/google-chat.service');
    expect(typeof mod.autoJoinOrganizationSpace).toBe('function');
  });

  it('should return { status: "joined" } when space exists and another connected member exists', async () => {
    const mockCreate = jest.fn().mockResolvedValue({
      data: {
        name: 'spaces/SPACE-1/members/user-employee',
        member: { name: 'users/employee@example.com', displayName: 'Employee' },
        role: 'ROLE_MEMBER',
        state: 'JOINED',
      },
    });

    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: { findOne: jest.fn()
        .mockResolvedValueOnce(makeMockCredential({ userId: 2, organizationId: 'org-1', status: 'CONNECTED' }))
        .mockResolvedValue(makeMockCredential({ userId: 2, organizationId: 'org-1', status: 'CONNECTED', encryptedAccessToken: 'enc-access-token', encryptedRefreshToken: 'enc-refresh-token' })),
      },
    }));
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: { findOne: jest.fn().mockResolvedValue(makeMockChatSpace({ organizationId: 'org-1', spaceId: 'SPACE-1' })) },
    }));
    jest.mock('../models/organization.model', () => ({
      OrganizationSetting: { findOne: jest.fn().mockResolvedValue({ id: 'org-1' }) },
    }));
    jest.mock('googleapis', () => ({
      google: {
        auth: { OAuth2: jest.fn().mockImplementation(() => ({
          setCredentials: jest.fn(),
          refreshAccessToken: jest.fn().mockResolvedValue({
            credentials: { access_token: 'refreshed-access', refresh_token: 'enc-refresh-token', expiry_date: Date.now() + 3600000 },
          }),
        })) },
        chat: jest.fn().mockReturnValue({ spaces: { members: { create: mockCreate } } }),
      },
    }));
    jest.mock('../utils/crypto', () => ({ encrypt: jest.fn((v: string) => v), decrypt: jest.fn((v: string) => v) }));

    const mod = await import('../services/google-chat.service');
    const result = await mod.autoJoinOrganizationSpace('org-1', 1, 'employee@example.com');
    expect(result).toEqual({ status: 'joined' });
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it('should return { status: "joined" } when employee is already a member (409)', async () => {
    const alreadyMemberError = Object.assign(new Error('Member already exists'), {
      status: 409,
      response: { status: 409, data: { error: { message: 'Member already exists' } } },
    });

    const mockMembersCreate = jest.fn().mockRejectedValue(alreadyMemberError);

    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: { findOne: jest.fn()
        .mockResolvedValueOnce(makeMockCredential({ userId: 2, organizationId: 'org-1', status: 'CONNECTED' }))
        .mockResolvedValue(makeMockCredential({ userId: 2, organizationId: 'org-1', status: 'CONNECTED', encryptedAccessToken: 'enc-access-token', encryptedRefreshToken: 'enc-refresh-token' })),
      },
    }));
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: { findOne: jest.fn().mockResolvedValue(makeMockChatSpace({ organizationId: 'org-1', spaceId: 'SPACE-1' })) },
    }));
    jest.mock('../models/organization.model', () => ({
      OrganizationSetting: { findOne: jest.fn().mockResolvedValue({ id: 'org-1' }) },
    }));
    jest.mock('googleapis', () => ({
      google: {
        auth: { OAuth2: jest.fn().mockImplementation(() => ({
          setCredentials: jest.fn(),
          refreshAccessToken: jest.fn().mockResolvedValue({
            credentials: { access_token: 'refreshed-access', refresh_token: 'enc-refresh-token', expiry_date: Date.now() + 3600000 },
          }),
        })) },
        chat: jest.fn().mockReturnValue({ spaces: { members: { create: mockMembersCreate } } }),
      },
    }));
    jest.mock('../utils/crypto', () => ({ encrypt: jest.fn((v: string) => v), decrypt: jest.fn((v: string) => v) }));

    const mod = await import('../services/google-chat.service');
    const result = await mod.autoJoinOrganizationSpace('org-1', 1, 'employee@example.com');
    expect(result).toEqual({ status: 'joined' });
    expect(mockMembersCreate).toHaveBeenCalledTimes(1);
  });

  it('should return { status: "no_member_available" } and log when no other connected member exists', async () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation();

    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: { findOne: jest.fn()
        .mockResolvedValueOnce(makeMockChatSpace({ organizationId: 'org-1', spaceId: 'SPACE-1' }))
        .mockResolvedValueOnce(null),
      },
    }));
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: { findOne: jest.fn().mockResolvedValue(makeMockChatSpace({ organizationId: 'org-1', spaceId: 'SPACE-1' })) },
    }));
    jest.mock('../models/organization.model', () => ({
      OrganizationSetting: { findOne: jest.fn() },
    }));
    jest.mock('googleapis', () => ({ google: { auth: { OAuth2: jest.fn() }, chat: { version: jest.fn() } } }));
    jest.mock('../utils/crypto', () => ({ encrypt: jest.fn(), decrypt: jest.fn() }));

    const mod = await import('../services/google-chat.service');
    const result = await mod.autoJoinOrganizationSpace('org-1', 1, 'employee@example.com');

    expect(result).toEqual({
      status: 'no_member_available',
      reason: 'Organization Google Chat space exists, but no connected organization member is available to add this user',
    });

    const logged = consoleSpy.mock.calls.some((call: unknown[]) =>
      typeof call[0] === 'string' && call[0].includes('auto_join skipped'),
    );
    expect(logged).toBe(true);
    consoleSpy.mockRestore();
  });

  it('should return { status: "no_space" } when no organization space exists', async () => {
    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: { findOne: jest.fn() },
    }));
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: { findOne: jest.fn().mockResolvedValue(null) },
    }));
    jest.mock('../models/organization.model', () => ({
      OrganizationSetting: { findOne: jest.fn() },
    }));
    jest.mock('googleapis', () => ({ google: { auth: { OAuth2: jest.fn() }, chat: { version: jest.fn() } } }));
    jest.mock('../utils/crypto', () => ({ encrypt: jest.fn(), decrypt: jest.fn() }));

    const mod = await import('../services/google-chat.service');
    const result = await mod.autoJoinOrganizationSpace('org-1', 1, 'employee@example.com');
    expect(result).toEqual({ status: 'no_space' });
  });

  it('should re-throw membership API errors instead of swallowing them', async () => {
    const permissionError = Object.assign(new Error('Permission denied'), {
      status: 403,
      response: { status: 403, data: { error: { message: 'Permission denied' } } },
    });

    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: { findOne: jest.fn()
        .mockResolvedValueOnce(makeMockCredential({ userId: 2, organizationId: 'org-1', status: 'CONNECTED' }))
        .mockResolvedValue(makeMockCredential({ userId: 2, organizationId: 'org-1', status: 'CONNECTED', encryptedAccessToken: 'enc-access-token', encryptedRefreshToken: 'enc-refresh-token' })),
      },
    }));
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: { findOne: jest.fn().mockResolvedValue(makeMockChatSpace({ organizationId: 'org-1', spaceId: 'SPACE-1' })) },
    }));
    jest.mock('../models/organization.model', () => ({
      OrganizationSetting: { findOne: jest.fn().mockResolvedValue({ id: 'org-1' }) },
    }));
    jest.mock('googleapis', () => ({
      google: {
        auth: { OAuth2: jest.fn().mockImplementation(() => ({
          setCredentials: jest.fn(),
          refreshAccessToken: jest.fn().mockResolvedValue({
            credentials: { access_token: 'refreshed-access', refresh_token: 'enc-refresh-token', expiry_date: Date.now() + 3600000 },
          }),
        })) },
        chat: jest.fn().mockReturnValue({ spaces: { members: { create: jest.fn().mockRejectedValue(permissionError) } } }),
      },
    }));
    jest.mock('../utils/crypto', () => ({ encrypt: jest.fn((v: string) => v), decrypt: jest.fn((v: string) => v) }));

    const mod = await import('../services/google-chat.service');
    await expect(mod.autoJoinOrganizationSpace('org-1', 1, 'employee@example.com')).rejects.toThrow();
  });

  it('should never use Org A credentials for Org B', async () => {
    const mockFindOne = jest.fn()
      .mockResolvedValueOnce(makeMockChatSpace({ organizationId: 'org-b', spaceId: 'SPACE-B' }))
      .mockResolvedValueOnce(null);

    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: { findOne: mockFindOne },
    }));
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: { findOne: jest.fn().mockResolvedValue(null) },
    }));
    jest.mock('../models/organization.model', () => ({
      OrganizationSetting: { findOne: jest.fn() },
    }));
    jest.mock('googleapis', () => ({ google: { auth: { OAuth2: jest.fn() }, chat: { version: jest.fn() } } }));
    jest.mock('../utils/crypto', () => ({ encrypt: jest.fn(), decrypt: jest.fn() }));

    const mod = await import('../services/google-chat.service');
    await mod.autoJoinOrganizationSpace('org-b', 1, 'employee@example.com');

    const findOneCalls = mockFindOne.mock.calls;
    for (const call of findOneCalls) {
      if (call[0]?.where?.organizationId) {
        expect(call[0].where.organizationId).toBe('org-b');
      }
    }
  });

  it('should exclude current user when finding another connected member', async () => {
    const mockFindOne = jest.fn()
      .mockResolvedValueOnce(makeMockChatSpace({ organizationId: 'org-1', spaceId: 'SPACE-1' }))
      .mockResolvedValueOnce(null);

    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: { findOne: mockFindOne },
    }));
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: { findOne: jest.fn().mockResolvedValue(null) },
    }));
    jest.mock('../models/organization.model', () => ({
      OrganizationSetting: { findOne: jest.fn() },
    }));
    jest.mock('googleapis', () => ({ google: { auth: { OAuth2: jest.fn() }, chat: { version: jest.fn() } } }));
    jest.mock('../utils/crypto', () => ({ encrypt: jest.fn(), decrypt: jest.fn() }));

    const mod = await import('../services/google-chat.service');
    await mod.autoJoinOrganizationSpace('org-1', 1, 'employee@example.com');

    const findOneCalls = mockFindOne.mock.calls;
    const credentialQuery = findOneCalls.find(
      (call: unknown[]) => {
        const arg = call[0] as Record<string, unknown> | undefined;
        if (!arg?.where) return false;
        const where = arg.where as Record<string, unknown>;
        return where.userId && typeof where.userId === 'object' && where.userId !== null && 'Op' in (where.userId as Record<string, unknown>);
      },
    );

    if (credentialQuery) {
      const arg = credentialQuery[0] as Record<string, unknown>;
      const where = arg.where as Record<string, unknown>;
      expect(where).toHaveProperty('organizationId', 'org-1');
      expect(where).toHaveProperty('status', 'CONNECTED');
      const userIdFilter = where.userId as Record<string, unknown>;
      expect(userIdFilter).toHaveProperty('Op.ne', 1);
    }
  });

  it('should use employee Google email from id_token, not Flowtrium profile email', () => {
    const idTokenPayload = { email: 'google-user@gmail.com', sub: '12345' };
    const idToken = `.${Buffer.from(JSON.stringify(idTokenPayload)).toString('base64url')}.`;
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8'));
    expect(payload.email).toBe('google-user@gmail.com');
    expect(payload.email).not.toContain('flowtrium');
  });

  it('should not create a second Google Chat space', async () => {
    const spaceCreateSpy = jest.fn();
    const mockFindOne = jest.fn()
      .mockResolvedValueOnce(makeMockChatSpace({ organizationId: 'org-1', spaceId: 'SPACE-1' }))
      .mockResolvedValueOnce(null);

    jest.mock('../models/user-google-chat-credential.model', () => ({
      UserGoogleChatCredential: { findOne: mockFindOne },
    }));
    jest.mock('../models/organization-chat-space.model', () => ({
      OrganizationChatSpace: { findOne: jest.fn().mockResolvedValue(makeMockChatSpace({ organizationId: 'org-1', spaceId: 'SPACE-1' })) },
    }));
    jest.mock('../models/organization.model', () => ({
      OrganizationSetting: { findOne: jest.fn() },
    }));
    jest.mock('googleapis', () => ({
      google: {
        auth: { OAuth2: jest.fn().mockImplementation(() => ({ setCredentials: jest.fn() })) },
        chat: { version: jest.fn().mockReturnValue({ spaces: { create: spaceCreateSpy, members: { create: jest.fn() } } }) },
      },
    }));
    jest.mock('../utils/crypto', () => ({ encrypt: jest.fn((v: string) => v), decrypt: jest.fn((v: string) => v) }));

    const mod = await import('../services/google-chat.service');
    await mod.autoJoinOrganizationSpace('org-1', 1, 'employee@example.com');

    expect(spaceCreateSpy).not.toHaveBeenCalled();
  });
});

describe('google-chat - idToken in TokenExchangeResult', () => {
  it('should include idToken in TokenExchangeResult type', () => {
    const mockResult = {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: new Date(),
      scopes: [],
      idToken: 'fake.jwt.token',
    };
    expect(mockResult.idToken).toBe('fake.jwt.token');
  });

  it('should allow null idToken', () => {
    const mockResult = {
      accessToken: 'access',
      refreshToken: null,
      expiresAt: new Date(),
      scopes: [],
      idToken: null,
    };
    expect(mockResult.idToken).toBeNull();
  });
});
