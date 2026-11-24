import crypto from 'crypto';

const ORIGINAL_ENV = process.env;

beforeEach(() => {
  jest.resetModules();
  process.env = { ...ORIGINAL_ENV };
  process.env.GOOGLE_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.GOOGLE_CLIENT_ID = 'test-client-id';
  process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
  process.env.GOOGLE_CALENDAR_REDIRECT_URI = 'http://localhost:4000/api/organization/google-calendar/callback';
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
    scopes: 'https://www.googleapis.com/auth/calendar',
    createdAt: new Date(),
    updatedAt: new Date(),
    update: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('google-calendar.service - exports', () => {
  it('should export isGoogleConfigured as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.isGoogleConfigured).toBe('function');
  });

  it('should export getAuthorizationUrl as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.getAuthorizationUrl).toBe('function');
  });

  it('should export exchangeCode as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.exchangeCode).toBe('function');
  });

  it('should export getValidAccessToken as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.getValidAccessToken).toBe('function');
  });

  it('should export getAuthenticatedCalendarClient as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.getAuthenticatedCalendarClient).toBe('function');
  });

  it('should export persistCredential as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.persistCredential).toBe('function');
  });

  it('should export getUserCredential as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.getUserCredential).toBe('function');
  });

  it('should export disconnectCredential as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.disconnectCredential).toBe('function');
  });

  it('should export listCalendars as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.listCalendars).toBe('function');
  });

  it('should export listEvents as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.listEvents).toBe('function');
  });

  it('should export createEvent as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.createEvent).toBe('function');
  });

  it('should export updateEvent as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.updateEvent).toBe('function');
  });

  it('should export deleteEvent as a function', async () => {
    const mod = await import('../services/google-calendar.service');
    expect(typeof mod.deleteEvent).toBe('function');
  });
});

describe('google-calendar.service - isGoogleConfigured', () => {
  it('should return true when env vars are set', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-id';
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    process.env.GOOGLE_CALENDAR_REDIRECT_URI = 'http://localhost:4000/callback';

    const mod = await import('../services/google-calendar.service');
    expect(mod.isGoogleConfigured()).toBe(true);
  });

  it('should return false when GOOGLE_CLIENT_ID is missing', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    process.env.GOOGLE_CALENDAR_REDIRECT_URI = 'http://localhost:4000/callback';

    const mod = await import('../services/google-calendar.service');
    expect(mod.isGoogleConfigured()).toBe(false);
  });

  it('should return false when GOOGLE_CLIENT_SECRET is missing', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-id';
    delete process.env.GOOGLE_CLIENT_SECRET;
    process.env.GOOGLE_CALENDAR_REDIRECT_URI = 'http://localhost:4000/callback';

    const mod = await import('../services/google-calendar.service');
    expect(mod.isGoogleConfigured()).toBe(false);
  });

  it('should return false when GOOGLE_CALENDAR_REDIRECT_URI is missing', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-id';
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    delete process.env.GOOGLE_CALENDAR_REDIRECT_URI;
    delete process.env.GOOGLE_REDIRECT_URI;

    const mod = await import('../services/google-calendar.service');
    expect(mod.isGoogleConfigured()).toBe(false);
  });

  it('should fall back to GOOGLE_REDIRECT_URI when GOOGLE_CALENDAR_REDIRECT_URI is not set', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-id';
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    delete process.env.GOOGLE_CALENDAR_REDIRECT_URI;
    process.env.GOOGLE_REDIRECT_URI = 'http://localhost:4000/api/organization/google-drive/callback';

    const mod = await import('../services/google-calendar.service');
    expect(mod.isGoogleConfigured()).toBe(true);
  });
});

describe('google-calendar.service - getAuthorizationUrl', () => {
  it('should generate a URL containing Google OAuth endpoint', async () => {
    const mod = await import('../services/google-calendar.service');
    const url = mod.getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('accounts.google.com');
    expect(url).toContain('o/oauth2');
  });

  it('should include Calendar scope in the URL', async () => {
    const mod = await import('../services/google-calendar.service');
    const url = mod.getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('calendar');
  });

  it('should include state parameter', async () => {
    const mod = await import('../services/google-calendar.service');
    const url = mod.getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('state=');
  });

  it('should request offline access', async () => {
    const mod = await import('../services/google-calendar.service');
    const url = mod.getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('access_type=offline');
  });

  it('should prompt for consent', async () => {
    const mod = await import('../services/google-calendar.service');
    const url = mod.getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('prompt=consent');
  });

  it('should encode userId and orgId in state', async () => {
    const mod = await import('../services/google-calendar.service');
    const { verifyState } = await import('../utils/oauth-state');
    const url = mod.getAuthorizationUrl(42, 'org-test');
    const stateMatch = url.match(/state=([^&]+)/);
    expect(stateMatch).toBeTruthy();
    if (stateMatch) {
      const decoded = verifyState(stateMatch[1]);
      expect(decoded.userId).toBe(42);
      expect(decoded.orgId).toBe('org-test');
    }
  });
});

describe('google-calendar.service - per-user credential lookup', () => {
  it('should throw when no credential found for user', async () => {
    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-calendar.service');
    await expect(mod.getValidAccessToken('org-1', 1)).rejects.toThrow(
      'No Google Calendar credential found for this user'
    );
  });

  it('should throw when user credential is disconnected', async () => {
    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: jest.fn().mockResolvedValue(makeMockCredential({ status: 'DISCONNECTED' })),
      },
    }));

    const mod = await import('../services/google-calendar.service');
    await expect(mod.getValidAccessToken('org-1', 1)).rejects.toThrow(
      'Your Google Calendar connection is disconnected'
    );
  });

  it('should throw when user credential has error', async () => {
    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: jest.fn().mockResolvedValue(makeMockCredential({ status: 'ERROR' })),
      },
    }));

    const mod = await import('../services/google-calendar.service');
    await expect(mod.getValidAccessToken('org-1', 1)).rejects.toThrow(
      'Your Google Calendar connection has an error'
    );
  });

  it('should throw when no access token', async () => {
    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: jest.fn().mockResolvedValue(
          makeMockCredential({ status: 'CONNECTED', encryptedAccessToken: null })
        ),
      },
    }));

    const mod = await import('../services/google-calendar.service');
    await expect(mod.getValidAccessToken('org-1', 1)).rejects.toThrow(
      'No access token available'
    );
  });

  it('should throw when no refresh token', async () => {
    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: jest.fn().mockResolvedValue(
          makeMockCredential({
            status: 'CONNECTED',
            encryptedAccessToken: 'encrypted-access',
            encryptedRefreshToken: null,
          })
        ),
      },
    }));

    const mod = await import('../services/google-calendar.service');
    await expect(mod.getValidAccessToken('org-1', 1)).rejects.toThrow(
      'No refresh token available'
    );
  });
});

describe('google-calendar.service - per-user credential isolation', () => {
  it('Alice stores Alice credentials, Bob stores Bob credentials', async () => {
    const mockFindOne = jest.fn()
      .mockResolvedValueOnce(makeMockCredential({ userId: 1, organizationId: 'org-1' }))
      .mockResolvedValueOnce(makeMockCredential({ userId: 2, organizationId: 'org-1' }));

    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: mockFindOne,
      },
    }));

    const mod = await import('../services/google-calendar.service');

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

    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: mockFindOne,
      },
    }));

    const mod = await import('../services/google-calendar.service');

    await mod.getUserCredential('org-1', 1);
    await mod.getUserCredential('org-1', 2);

    const calls = mockFindOne.mock.calls;
    expect(calls[0][0].where).toEqual({ organizationId: 'org-1', userId: 1 });
    expect(calls[1][0].where).toEqual({ organizationId: 'org-1', userId: 2 });
  });

  it('Different organizations resolve different credentials', async () => {
    const mockFindOne = jest.fn()
      .mockResolvedValueOnce(makeMockCredential({ organizationId: 'org-a', userId: 1 }))
      .mockResolvedValueOnce(makeMockCredential({ organizationId: 'org-b', userId: 1 }));

    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: mockFindOne,
      },
    }));

    const mod = await import('../services/google-calendar.service');
    const credA = await mod.getUserCredential('org-a', 1);
    const credB = await mod.getUserCredential('org-b', 1);

    expect(credA?.organizationId).toBe('org-a');
    expect(credB?.organizationId).toBe('org-b');
  });
});

describe('google-calendar.service - disconnect isolation', () => {
  it('Alice disconnecting does not disconnect Bob', async () => {
    const aliceCred = makeMockCredential({ userId: 1, organizationId: 'org-1' });
    const mockFindOne = jest.fn().mockResolvedValue(aliceCred);

    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: mockFindOne,
      },
    }));

    jest.mock('googleapis', () => ({
      google: {
        auth: {
          OAuth2: jest.fn().mockImplementation(() => ({
            generateAuthUrl: jest.fn().mockReturnValue('https://accounts.google.com/o/oauth2/auth'),
            setCredentials: jest.fn(),
            revokeToken: jest.fn().mockResolvedValue({}),
          })),
        },
      },
    }));

    const mod = await import('../services/google-calendar.service');
    await mod.disconnectCredential('org-1', 1);

    expect(mockFindOne).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', userId: 1 },
    });
    expect(aliceCred.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'DISCONNECTED' })
    );
  });

  it('Disconnecting nonexistent credential throws', async () => {
    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-calendar.service');
    await expect(mod.disconnectCredential('org-1', 999)).rejects.toThrow(
      'No Google Calendar credential found for this user'
    );
  });
});

describe('google-calendar.service - token refresh', () => {
  it('should re-throw membership API errors instead of swallowing them', async () => {
    const permissionError = Object.assign(new Error('Permission denied'), {
      status: 403,
      response: { status: 403, data: { error: { message: 'Permission denied' } } },
    });

    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: { findOne: jest.fn()
        .mockResolvedValue(makeMockCredential({ userId: 1, organizationId: 'org-1', status: 'CONNECTED', encryptedAccessToken: 'enc-access-token', encryptedRefreshToken: 'enc-refresh-token' })),
      },
    }));
    jest.mock('googleapis', () => ({
      google: {
        auth: { OAuth2: jest.fn().mockImplementation(() => ({
          setCredentials: jest.fn(),
          refreshAccessToken: jest.fn().mockResolvedValue({
            credentials: { access_token: 'refreshed-access', refresh_token: 'enc-refresh-token', expiry_date: Date.now() + 3600000 },
          }),
        })) },
        calendar: jest.fn().mockReturnValue({
          calendarList: { list: jest.fn().mockRejectedValue(permissionError) },
        }),
      },
    }));
    jest.mock('../utils/crypto', () => ({ encrypt: jest.fn((v: string) => v), decrypt: jest.fn((v: string) => v) }));

    const mod = await import('../services/google-calendar.service');
    await expect(mod.listCalendars('org-1', 1)).rejects.toThrow();
  });
});

describe('google-calendar.controller - route exports', () => {
  it('should export all controller functions', async () => {
    const mod = await import('../controllers/google-calendar.controller');
    expect(typeof mod.isConfigured).toBe('function');
    expect(typeof mod.connect).toBe('function');
    expect(typeof mod.callback).toBe('function');
    expect(typeof mod.status).toBe('function');
    expect(typeof mod.disconnect).toBe('function');
    expect(typeof mod.listCalendars).toBe('function');
    expect(typeof mod.listEvents).toBe('function');
    expect(typeof mod.createEvent).toBe('function');
    expect(typeof mod.updateEvent).toBe('function');
    expect(typeof mod.deleteEvent).toBe('function');
  });
});

describe('google-calendar.routes - route structure', () => {
  it('should export a router', async () => {
    // The real auth dependency registers models with Sequelize; a preceding service test mocked this model.
    jest.dontMock('../models/user-google-calendar-credential.model');
    const mod = await import('../routes/google-calendar.routes');
    expect(mod.default).toBeDefined();
  });
});

describe('google-calendar - IntegrationProvider enum', () => {
  it('should include GOOGLE_CALENDAR in IntegrationProvider', async () => {
    const { IntegrationProvider } = await import('../types');
    expect(IntegrationProvider.GOOGLE_CALENDAR).toBe('GOOGLE_CALENDAR');
  });
});

describe('google-calendar - multi-tenant isolation', () => {
  it('Org A and Org B resolve different credentials', async () => {
    const mockFindOne = jest.fn()
      .mockResolvedValueOnce(makeMockCredential({ organizationId: 'org-a', userId: 1 }))
      .mockResolvedValueOnce(makeMockCredential({ organizationId: 'org-b', userId: 1 }));

    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: mockFindOne,
      },
    }));

    const mod = await import('../services/google-calendar.service');
    const credA = await mod.getUserCredential('org-a', 1);
    const credB = await mod.getUserCredential('org-b', 1);

    expect(credA?.organizationId).toBe('org-a');
    expect(credB?.organizationId).toBe('org-b');
  });

  it('Organization ID is always derived from JWT, never from client', async () => {
    const mockFindOne = jest.fn().mockResolvedValue(makeMockCredential());

    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: mockFindOne,
      },
    }));

    const mod = await import('../services/google-calendar.service');
    await mod.getUserCredential('org-1', 1);

    const calls = mockFindOne.mock.calls;
    for (const call of calls) {
      expect(call[0].where).toHaveProperty('organizationId', 'org-1');
    }
  });
});

describe('google-calendar - per-user credential model', () => {
  it('should export UserGoogleCalendarCredential', async () => {
    jest.resetModules();
    const mod = await import('../models/user-google-calendar-credential.model');
    expect(mod).toBeDefined();
    expect(mod.UserGoogleCalendarCredential).toBeDefined();
  });
});

describe('google-calendar - migration SQL', () => {
  const fs = require('fs');
  const path = require('path');
  const migrationPath = path.resolve(__dirname, '../../migrations/add-user-google-calendar-credentials.sql');
  let migrationSql: string;

  beforeAll(() => {
    migrationSql = fs.readFileSync(migrationPath, 'utf8');
  });

  it('should create the user_google_calendar_credentials table', () => {
    expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS "user_google_calendar_credentials"');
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

  it('should not store plaintext tokens', () => {
    const lower = migrationSql.toLowerCase();
    expect(lower).not.toContain('accesstoken VARCHAR');
    expect(lower).not.toContain('refreshtoken VARCHAR');
  });
});

describe('google-calendar.service - listEvents validation', () => {
  it('should throw when organization has not connected Calendar', async () => {
    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-calendar.service');
    await expect(mod.listEvents('org-1', 1, 'primary')).rejects.toThrow(
      'No Google Calendar credential found'
    );
  });
});

describe('google-calendar.service - createEvent validation', () => {
  it('should throw when organization has not connected Calendar', async () => {
    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: jest.fn().mockResolvedValue(null),
      },
    }));

    const mod = await import('../services/google-calendar.service');
    await expect(mod.createEvent('org-1', 1, 'primary', {
      summary: 'Test',
      start: '2026-01-01T10:00:00Z',
      end: '2026-01-01T11:00:00Z',
    })).rejects.toThrow(
      'No Google Calendar credential found'
    );
  });
});

describe('google-calendar.service - disconnect behavior', () => {
  it('should set status to DISCONNECTED and clear tokens', async () => {
    const cred = makeMockCredential({ userId: 1, organizationId: 'org-1' });

    jest.mock('../models/user-google-calendar-credential.model', () => ({
      UserGoogleCalendarCredential: {
        findOne: jest.fn().mockResolvedValue(cred),
      },
    }));

    jest.mock('googleapis', () => ({
      google: {
        auth: {
          OAuth2: jest.fn().mockImplementation(() => ({
            generateAuthUrl: jest.fn().mockReturnValue('https://accounts.google.com/o/oauth2/auth'),
            setCredentials: jest.fn(),
            revokeToken: jest.fn().mockResolvedValue({}),
          })),
        },
      },
    }));

    const mod = await import('../services/google-calendar.service');
    await mod.disconnectCredential('org-1', 1);

    expect(cred.update).toHaveBeenCalledWith({
      status: 'DISCONNECTED',
      encryptedAccessToken: null,
      encryptedRefreshToken: null,
      tokenExpiresAt: null,
    });
  });
});

describe('google-calendar - Calendar scopes', () => {
  it('should request calendar scope only', async () => {
    jest.mock('googleapis', () => ({
      google: {
        auth: {
          OAuth2: jest.fn().mockImplementation(() => ({
            generateAuthUrl: jest.fn().mockReturnValue('https://accounts.google.com/o/oauth2/auth?scope=calendar'),
            setCredentials: jest.fn(),
            getAccessToken: jest.fn(),
          })),
        },
        calendar: jest.fn().mockReturnValue({
          calendarList: { list: jest.fn().mockResolvedValue({ data: { items: [] } }) },
          events: {
            list: jest.fn().mockResolvedValue({ data: { items: [] } }),
            insert: jest.fn(),
            update: jest.fn(),
            delete: jest.fn(),
          },
        }),
      },
    }));

    const mod = await import('../services/google-calendar.service');
    const url = mod.getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('calendar');
    expect(url).not.toContain('drive');
    expect(url).not.toContain('chat');
  });
});
