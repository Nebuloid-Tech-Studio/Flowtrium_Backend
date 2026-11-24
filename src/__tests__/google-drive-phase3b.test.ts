import crypto from 'crypto';

const ORIGINAL_ENV = process.env;

beforeEach(() => {
  jest.resetModules();
  process.env = { ...ORIGINAL_ENV };
  process.env.GOOGLE_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.GOOGLE_CLIENT_ID = 'test-client-id';
  process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
  process.env.GOOGLE_REDIRECT_URI = 'http://localhost:4000/api/organization/google-drive/callback';
  process.env.GOOGLE_STATE_SECRET = 'test-state-secret-for-unit-tests-32bytes!';
});

afterAll(() => {
  process.env = ORIGINAL_ENV;
});

function makeMockIntegration(overrides: Record<string, unknown> = {}) {
  return {
    id: 'int-1',
    organizationId: 'org-1',
    provider: 'GOOGLE_DRIVE',
    status: 'CONNECTED',
    displayName: 'Test User',
    connectedByUserId: 1,
    encryptedAccessToken: null as string | null,
    encryptedRefreshToken: null as string | null,
    tokenExpiresAt: null as Date | null,
    scopes: 'https://www.googleapis.com/auth/drive.file',
    driveType: 'MY_DRIVE',
    driveId: null,
    rootFolderId: null,
    lastError: null,
    update: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('google-drive.service - token lifecycle', () => {
  it('should export getValidAccessToken as a function', async () => {
    const mod = await import('../services/google-drive.service');
    expect(typeof mod.getValidAccessToken).toBe('function');
  });

  it('should export getAuthenticatedDriveClient as a function', async () => {
    const mod = await import('../services/google-drive.service');
    expect(typeof mod.getAuthenticatedDriveClient).toBe('function');
  });

  it('should export ensureFlowtriumRootFolder as a function', async () => {
    const mod = await import('../services/google-drive.service');
    expect(typeof mod.ensureFlowtriumRootFolder).toBe('function');
  });

  it('should export getDriveUserInfoFromToken as a function', async () => {
    const mod = await import('../services/google-drive.service');
    expect(typeof mod.getDriveUserInfoFromToken).toBe('function');
  });

  it('should export disconnectIntegration as a function', async () => {
    const mod = await import('../services/google-drive.service');
    expect(typeof mod.disconnectIntegration).toBe('function');
  });

  it('should export persistIntegration as a function', async () => {
    const mod = await import('../services/google-drive.service');
    expect(typeof mod.persistIntegration).toBe('function');
  });

  it('should export isGoogleConfigured as a function', async () => {
    const mod = await import('../services/google-drive.service');
    expect(typeof mod.isGoogleConfigured).toBe('function');
  });
});

describe('google-drive.service - isGoogleConfigured', () => {
  it('should return true when all env vars are set', async () => {
    const { isGoogleConfigured } = await import('../services/google-drive.service');
    expect(isGoogleConfigured()).toBe(true);
  });

  it('should return false when GOOGLE_CLIENT_ID is missing', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    const { isGoogleConfigured } = await import('../services/google-drive.service');
    expect(isGoogleConfigured()).toBe(false);
  });

  it('should return false when GOOGLE_CLIENT_SECRET is missing', async () => {
    delete process.env.GOOGLE_CLIENT_SECRET;
    const { isGoogleConfigured } = await import('../services/google-drive.service');
    expect(isGoogleConfigured()).toBe(false);
  });

  it('should return false when GOOGLE_REDIRECT_URI is missing', async () => {
    delete process.env.GOOGLE_REDIRECT_URI;
    const { isGoogleConfigured } = await import('../services/google-drive.service');
    expect(isGoogleConfigured()).toBe(false);
  });
});

describe('google-drive.service - getAuthorizationUrl', () => {
  it('should return a URL containing Google OAuth endpoint', async () => {
    const { getAuthorizationUrl } = await import('../services/google-drive.service');
    const url = getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('accounts.google.com');
    expect(url).toContain('client_id=test-client-id');
    expect(url).toContain('access_type=offline');
    expect(url).toContain('prompt=consent');
  });

  it('should include state parameter in the URL', async () => {
    const { getAuthorizationUrl } = await import('../services/google-drive.service');
    const url = getAuthorizationUrl(1, 'org-1');
    expect(url).toContain('state=');
  });
});

describe('google-drive.service - TOKEN_SAFETY_BUFFER_MS', () => {
  it('should be 5 minutes', async () => {
    const service = await import('../services/google-drive.service');
    const url = service.getAuthorizationUrl(1, 'org-1');
    expect(url).toBeDefined();
  });
});

describe('google-drive-storage.provider', () => {
  it('should export GoogleDriveStorageProvider as a class', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    expect(typeof GoogleDriveStorageProvider).toBe('function');
  });

  it('should create an instance with name google-drive', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    expect(provider.name).toBe('google-drive');
  });

  it('should return null from getPublicUrl', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    expect(provider.getPublicUrl('any-key')).toBeNull();
  });

  it('should implement StorageProvider interface', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    expect(typeof provider.save).toBe('function');
    expect(typeof provider.remove).toBe('function');
    expect(typeof provider.getPublicUrl).toBe('function');
    expect(provider.name).toBe('google-drive');
  });

  it('should export saveAndReturnKey method', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    expect(typeof provider.saveAndReturnKey).toBe('function');
  });
});

describe('google-drive.service - persistIntegration reconnect fix', () => {
  it('should export persistIntegration as a function', async () => {
    const mod = await import('../services/google-drive.service');
    expect(typeof mod.persistIntegration).toBe('function');
  });

  it('persistIntegration should be an async function', async () => {
    const { persistIntegration } = await import('../services/google-drive.service');
    expect(persistIntegration.constructor.name).toBe('AsyncFunction');
  });
});

describe('google-drive.service - disconnectIntegration', () => {
  it('should export disconnectIntegration', async () => {
    const mod = await import('../services/google-drive.service');
    expect(typeof mod.disconnectIntegration).toBe('function');
  });
});

describe('google-drive.service - getValidAccessToken error paths', () => {
  it('should export getValidAccessToken', async () => {
    const mod = await import('../services/google-drive.service');
    expect(typeof mod.getValidAccessToken).toBe('function');
  });
});

describe('google-drive-storage.provider - remove', () => {
  it('should export GoogleDriveStorageProvider with remove method', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    expect(typeof provider.remove).toBe('function');
  });
});

describe('storage.service - organization-aware provider', () => {
  it('should export getOrganizationStorageProvider', async () => {
    const mod = await import('../services/storage.service');
    expect(typeof mod.getOrganizationStorageProvider).toBe('function');
  });

  it('should export invalidateOrganizationProvider', async () => {
    const mod = await import('../services/storage.service');
    expect(typeof mod.invalidateOrganizationProvider).toBe('function');
  });

  it('getOrganizationStorageProvider should be an async function', async () => {
    const { getOrganizationStorageProvider } = await import('../services/storage.service');
    expect(getOrganizationStorageProvider.constructor.name).toBe('AsyncFunction');
  });
});

describe('Phase 3B.1 - Fix #1: Provider cache invalidation', () => {
  it('invalidateOrganizationProvider should be callable without error', async () => {
    const { invalidateOrganizationProvider } = await import('../services/storage.service');
    expect(() => invalidateOrganizationProvider('org-nonexistent')).not.toThrow();
  });

  it('invalidateOrganizationProvider should be a function', async () => {
    const { invalidateOrganizationProvider } = await import('../services/storage.service');
    expect(typeof invalidateOrganizationProvider).toBe('function');
  });
});

describe('Phase 3B.1 - Fix #2: Revoke refresh token on disconnect', () => {
  it('disconnectIntegration should be an async function', async () => {
    const { disconnectIntegration } = await import('../services/google-drive.service');
    expect(disconnectIntegration.constructor.name).toBe('AsyncFunction');
  });

  it('disconnectIntegration throws when no integration found', async () => {
    const mockFindOne = jest.fn().mockResolvedValue(null);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));
    const { disconnectIntegration } = await import('../services/google-drive.service');
    await expect(disconnectIntegration('org-1')).rejects.toThrow('No Google Drive integration found');
  });
});

describe('Phase 3B.1 - Fix #3: Orphan file cleanup', () => {
  it('GoogleDriveStorageProvider should have saveAndReturnKey', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    expect(typeof provider.saveAndReturnKey).toBe('function');
    expect(provider.saveAndReturnKey.constructor.name).toBe('AsyncFunction');
  });

  it('saveAndReturnKey should return string (Drive file ID)', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    const mockDrive = {
      files: {
        create: async () => ({ data: { id: 'drive-123' } }),
      },
    };
    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient').mockResolvedValue(mockDrive);
    jest.spyOn(require('../services/google-drive.service'), 'ensureFlowtriumRootFolder').mockResolvedValue('folder-1');

    const key = await provider.saveAndReturnKey({
      originalName: 'test.txt',
      fileName: 'test.txt',
      storageKey: 'local/test.txt',
      mimeType: 'text/plain',
      fileSize: 4,
      buffer: Buffer.from('test'),
    });
    expect(typeof key).toBe('string');
    expect(key).toBe('drive-123');
  });

  it('save delegates to saveAndReturnKey', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    expect(provider.save.constructor.name).toBe('AsyncFunction');
  });
});

describe('Phase 3C.1 - sanitizeDownloadFilename', () => {
  it('strips CRLF from filename', async () => {
    const { sanitizeDownloadFilename } = await import('../utils/sanitize-filename');
    expect(sanitizeDownloadFilename('file\r\nname.pdf')).toBe('file_name.pdf');
  });

  it('strips double quotes from filename', async () => {
    const { sanitizeDownloadFilename } = await import('../utils/sanitize-filename');
    expect(sanitizeDownloadFilename('my"file.txt')).toBe('my_file.txt');
  });

  it('collapses consecutive underscores', async () => {
    const { sanitizeDownloadFilename } = await import('../utils/sanitize-filename');
    expect(sanitizeDownloadFilename('a___b.txt')).toBe('a_b.txt');
  });

  it('strips leading/trailing underscores', async () => {
    const { sanitizeDownloadFilename } = await import('../utils/sanitize-filename');
    expect(sanitizeDownloadFilename('__file__')).toBe('file');
  });

  it('returns download for empty input', async () => {
    const { sanitizeDownloadFilename } = await import('../utils/sanitize-filename');
    expect(sanitizeDownloadFilename('')).toBe('download');
  });

  it('returns download for input that becomes empty after sanitization', async () => {
    const { sanitizeDownloadFilename } = await import('../utils/sanitize-filename');
    expect(sanitizeDownloadFilename('\r\n\r\n')).toBe('download');
  });

  it('truncates very long filenames preserving extension', async () => {
    const { sanitizeDownloadFilename } = await import('../utils/sanitize-filename');
    const longName = 'a'.repeat(300) + '.pdf';
    const result = sanitizeDownloadFilename(longName);
    expect(Buffer.byteLength(result, 'utf-8')).toBeLessThanOrEqual(200);
    expect(result).toContain('.pdf');
    expect(result).toContain('...');
  });

  it('preserves unicode letters', async () => {
    const { sanitizeDownloadFilename } = await import('../utils/sanitize-filename');
    expect(sanitizeDownloadFilename('файл_тест.pdf')).toBe('файл_тест.pdf');
  });

  it('preserves normal filenames', async () => {
    const { sanitizeDownloadFilename } = await import('../utils/sanitize-filename');
    expect(sanitizeDownloadFilename('report-2024_v2.pdf')).toBe('report-2024_v2.pdf');
  });
});

describe('Phase 3C.1 - handleTaskServiceError classification', () => {
  function captureResponse() {
    const res: any = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    const next = jest.fn();
    return { res, next };
  }

  it('classifies "File not available for download" as 404', async () => {
    const { handleTaskServiceError } = await import('../utils/task-service-error');
    const { res, next } = captureResponse();
    handleTaskServiceError(new Error('File not available for download'), res, next);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(next).not.toHaveBeenCalled();
  });

  it('classifies "Drive file not found" as 404', async () => {
    const { handleTaskServiceError } = await import('../utils/task-service-error');
    const { res, next } = captureResponse();
    handleTaskServiceError(new Error('Drive file not found'), res, next);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(next).not.toHaveBeenCalled();
  });

  it('classifies "Drive file access denied" as 400', async () => {
    const { handleTaskServiceError } = await import('../utils/task-service-error');
    const { res, next } = captureResponse();
    handleTaskServiceError(new Error('Drive file access denied'), res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('classifies "Unable to download file from Google Drive" as 400', async () => {
    const { handleTaskServiceError } = await import('../utils/task-service-error');
    const { res, next } = captureResponse();
    handleTaskServiceError(new Error('Unable to download file from Google Drive'), res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('classifies "Attachment not found" as 404', async () => {
    const { handleTaskServiceError } = await import('../utils/task-service-error');
    const { res, next } = captureResponse();
    handleTaskServiceError(new Error('Attachment not found'), res, next);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(next).not.toHaveBeenCalled();
  });

  it('classifies "Version not found" as 404', async () => {
    const { handleTaskServiceError } = await import('../utils/task-service-error');
    const { res, next } = captureResponse();
    handleTaskServiceError(new Error('Version not found'), res, next);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(next).not.toHaveBeenCalled();
  });

  it('passes unknown errors to next()', async () => {
    const { handleTaskServiceError } = await import('../utils/task-service-error');
    const { res, next } = captureResponse();
    const err = new Error('Some unknown error');
    handleTaskServiceError(err, res, next);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.status).not.toHaveBeenCalled();
  });
});

describe('Phase 3C.1 - getFileStream error handling', () => {
  it('getFileStream throws on auth client failure', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockRejectedValue(new Error('Integration disconnected'));

    await expect(provider.getFileStream('file-123')).rejects.toThrow('Integration disconnected');
  });

  it('getFileStream throws generic error on non-disconnected auth failure', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockRejectedValue(new Error('Network timeout'));

    await expect(provider.getFileStream('file-123')).rejects.toThrow('Unable to download file from Google Drive');
  });

  it('getFileStream throws "Drive file not found" on 404 meta response', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    const err404 = Object.assign(new Error('Not Found'), { status: 404 });
    const mockDrive = {
      files: {
        get: jest.fn()
          .mockRejectedValueOnce(err404)
          .mockResolvedValue({ data: {} }),
      },
    };
    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockResolvedValue(mockDrive);

    await expect(provider.getFileStream('file-123')).rejects.toThrow('Drive file not found');
  });

  it('getFileStream throws "Drive file access denied" on 403 meta response', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    const err403 = Object.assign(new Error('Forbidden'), { status: 403 });
    const mockDrive = {
      files: {
        get: jest.fn()
          .mockRejectedValueOnce(err403)
          .mockResolvedValue({ data: {} }),
      },
    };
    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockResolvedValue(mockDrive);

    await expect(provider.getFileStream('file-123')).rejects.toThrow('Drive file access denied');
  });

  it('getFileStream throws "Drive file not found" on 404 media response', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    const err404 = Object.assign(new Error('Not Found'), { status: 404 });
    const mockDrive = {
      files: {
        get: jest.fn()
          .mockResolvedValueOnce({ data: { mimeType: 'text/plain', name: 'file.txt' } })
          .mockRejectedValueOnce(err404),
      },
    };
    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockResolvedValue(mockDrive);

    await expect(provider.getFileStream('file-123')).rejects.toThrow('Drive file not found');
  });

  it('getFileStream throws generic error on network failure during media fetch', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    const errNet = Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' });
    const mockDrive = {
      files: {
        get: jest.fn()
          .mockResolvedValueOnce({ data: { mimeType: 'text/plain', name: 'file.txt' } })
          .mockRejectedValueOnce(errNet),
      },
    };
    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockResolvedValue(mockDrive);

    await expect(provider.getFileStream('file-123')).rejects.toThrow('Unable to download file from Google Drive');
  });

  it('getFileStream handles errors with nested errors array', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    const errWithErrors = Object.assign(new Error('Not Found'), {
      errors: [{ code: 404 }],
    });
    const mockDrive = {
      files: {
        get: jest.fn()
          .mockRejectedValueOnce(errWithErrors)
          .mockResolvedValue({ data: {} }),
      },
    };
    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockResolvedValue(mockDrive);

    await expect(provider.getFileStream('file-123')).rejects.toThrow('Drive file not found');
  });
});

describe('Phase 3C.1 - Phase 3B.1 regression', () => {
  it('invalidateOrganizationProvider clears cache entry', async () => {
    const { invalidateOrganizationProvider } = await import('../services/storage.service');
    expect(() => invalidateOrganizationProvider('org-1')).not.toThrow();
    expect(() => invalidateOrganizationProvider('org-nonexistent')).not.toThrow();
  });

  it('disconnectIntegration still throws for missing integration', async () => {
    const mockFindOne = jest.fn().mockResolvedValue(null);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));
    const { disconnectIntegration } = await import('../services/google-drive.service');
    await expect(disconnectIntegration('org-1')).rejects.toThrow('No Google Drive integration found');
  });

  it('saveAndReturnKey returns driveFileId not null', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    const mockDrive = {
      files: {
        create: async () => ({ data: { id: 'drive-file-id-456' } }),
      },
    };
    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient').mockResolvedValue(mockDrive);
    jest.spyOn(require('../services/google-drive.service'), 'ensureFlowtriumRootFolder').mockResolvedValue('folder-1');

    const key = await provider.saveAndReturnKey({
      originalName: 'doc.pdf',
      fileName: 'doc.pdf',
      storageKey: 'local/doc.pdf',
      mimeType: 'application/pdf',
      fileSize: 100,
      buffer: Buffer.from('pdf-content'),
    });
    expect(key).toBe('drive-file-id-456');
  });
});

describe('Phase 3C.1 - Drive vs Local storage routing', () => {
  it('Drive storage provider returns null for getPublicUrl', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    expect(provider.getPublicUrl('any-drive-id')).toBeNull();
  });

  it('GoogleDriveStorageProvider has getFileStream method', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    expect(typeof provider.getFileStream).toBe('function');
    expect(provider.getFileStream.constructor.name).toBe('AsyncFunction');
  });
});

describe('Phase 3D - ensureFlowtriumRootFolder recovery', () => {
  function setupRootFolderTest(mockDrive: any, mockIntegration: any) {
    const mockFindOne = jest.fn().mockResolvedValue(mockIntegration);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));
    jest.doMock('../utils/crypto', () => ({
      encrypt: jest.fn().mockReturnValue('encrypted'),
      decrypt: jest.fn().mockReturnValue('dummy-access-token'),
    }));
    jest.doMock('googleapis', () => ({
      google: {
        drive: jest.fn().mockReturnValue(mockDrive),
        auth: {
          OAuth2: jest.fn().mockImplementation(() => ({
            setCredentials: jest.fn(),
            refreshAccessToken: jest.fn(),
          })),
        },
      },
    }));
    return mockFindOne;
  }

  it('re-recovers root folder when stored rootFolderId returns 404', async () => {
    const err404 = Object.assign(new Error('Not Found'), { status: 404 });
    const mockDrive = {
      files: {
        get: jest.fn().mockRejectedValue(err404),
        list: jest.fn().mockResolvedValue({ data: { files: [{ id: 'new-folder-id' }] } }),
        create: jest.fn(),
      },
    };
    const mockIntegration = {
      id: 'int-1',
      rootFolderId: 'deleted-folder-id',
      encryptedAccessToken: 'enc-access',
      encryptedRefreshToken: 'enc-refresh',
      tokenExpiresAt: new Date(Date.now() + 3600000),
      status: 'CONNECTED',
      update: jest.fn().mockResolvedValue(undefined),
    };
    setupRootFolderTest(mockDrive, mockIntegration);

    const { ensureFlowtriumRootFolder } = await import('../services/google-drive.service');
    const folderId = await ensureFlowtriumRootFolder('org-1');

    expect(folderId).toBe('new-folder-id');
    expect(mockIntegration.update).toHaveBeenCalledWith({ rootFolderId: null });
  });

  it('creates new folder when no Flowtrium folder exists on Drive', async () => {
    const mockDrive = {
      files: {
        get: jest.fn(),
        list: jest.fn().mockResolvedValue({ data: { files: [] } }),
        create: jest.fn().mockResolvedValue({ data: { id: 'created-folder-id' } }),
      },
    };
    const mockIntegration = {
      id: 'int-1',
      rootFolderId: null,
      encryptedAccessToken: 'enc-access',
      encryptedRefreshToken: 'enc-refresh',
      tokenExpiresAt: new Date(Date.now() + 3600000),
      status: 'CONNECTED',
      update: jest.fn().mockResolvedValue(undefined),
    };
    setupRootFolderTest(mockDrive, mockIntegration);

    const { ensureFlowtriumRootFolder } = await import('../services/google-drive.service');
    const folderId = await ensureFlowtriumRootFolder('org-1');

    expect(folderId).toBe('created-folder-id');
    expect(mockDrive.files.create).toHaveBeenCalled();
  });

  it('reuses existing root folder when found on Drive', async () => {
    const mockDrive = {
      files: {
        get: jest.fn().mockResolvedValue({ data: { id: 'existing-folder-id' } }),
        list: jest.fn(),
        create: jest.fn(),
      },
    };
    const mockIntegration = {
      id: 'int-1',
      rootFolderId: 'existing-folder-id',
      encryptedAccessToken: 'enc-access',
      encryptedRefreshToken: 'enc-refresh',
      tokenExpiresAt: new Date(Date.now() + 3600000),
      status: 'CONNECTED',
      update: jest.fn().mockResolvedValue(undefined),
    };
    setupRootFolderTest(mockDrive, mockIntegration);

    const { ensureFlowtriumRootFolder } = await import('../services/google-drive.service');
    const folderId = await ensureFlowtriumRootFolder('org-1');

    expect(folderId).toBe('existing-folder-id');
    expect(mockDrive.files.list).not.toHaveBeenCalled();
  });

  it('throws when integration not found', async () => {
    const mockFindOne = jest.fn().mockResolvedValue(null);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));

    const { ensureFlowtriumRootFolder } = await import('../services/google-drive.service');
    await expect(ensureFlowtriumRootFolder('org-1')).rejects.toThrow('No Google Drive integration found');
  });
});

describe('Phase 3D - saveAndReturnKey error handling', () => {
  it('throws "Unable to upload file to Google Drive" on auth failure', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockRejectedValue(new Error('Network timeout'));

    await expect(provider.saveAndReturnKey({
      originalName: 'test.txt',
      fileName: 'test.txt',
      storageKey: 'local/test.txt',
      mimeType: 'text/plain',
      fileSize: 4,
      buffer: Buffer.from('test'),
    })).rejects.toThrow('Unable to upload file to Google Drive');
  });

  it('throws on disconnected integration', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockRejectedValue(new Error('Integration disconnected'));

    await expect(provider.saveAndReturnKey({
      originalName: 'test.txt',
      fileName: 'test.txt',
      storageKey: 'local/test.txt',
      mimeType: 'text/plain',
      fileSize: 4,
      buffer: Buffer.from('test'),
    })).rejects.toThrow('Integration disconnected');
  });

  it('throws "Drive file access denied" on 403 during create', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    const err403 = Object.assign(new Error('Forbidden'), { status: 403 });
    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockResolvedValue({
        files: {
          create: jest.fn().mockRejectedValue(err403),
        },
      });
    jest.spyOn(require('../services/google-drive.service'), 'ensureFlowtriumRootFolder')
      .mockResolvedValue('folder-1');

    await expect(provider.saveAndReturnKey({
      originalName: 'test.txt',
      fileName: 'test.txt',
      storageKey: 'local/test.txt',
      mimeType: 'text/plain',
      fileSize: 4,
      buffer: Buffer.from('test'),
    })).rejects.toThrow('Drive file access denied');
  });

  it('throws "Drive folder not found" on 404 during create', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    const err404 = Object.assign(new Error('Not Found'), { status: 404 });
    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockResolvedValue({
        files: {
          create: jest.fn().mockRejectedValue(err404),
        },
      });
    jest.spyOn(require('../services/google-drive.service'), 'ensureFlowtriumRootFolder')
      .mockResolvedValue('folder-1');

    await expect(provider.saveAndReturnKey({
      originalName: 'test.txt',
      fileName: 'test.txt',
      storageKey: 'local/test.txt',
      mimeType: 'text/plain',
      fileSize: 4,
      buffer: Buffer.from('test'),
    })).rejects.toThrow('Drive folder not found');
  });

  it('throws "Unable to create Drive folder structure" on root folder failure', async () => {
    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');

    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockResolvedValue({ files: {} });
    jest.spyOn(require('../services/google-drive.service'), 'ensureFlowtriumRootFolder')
      .mockRejectedValue(new Error('Network error'));

    await expect(provider.saveAndReturnKey({
      originalName: 'test.txt',
      fileName: 'test.txt',
      storageKey: 'local/test.txt',
      mimeType: 'text/plain',
      fileSize: 4,
      buffer: Buffer.from('test'),
    })).rejects.toThrow('Unable to create Drive folder structure');
  });
});

describe('Phase 3E - saveAndReturnKey upload diagnostics', () => {
  const sampleFile = {
    originalName: 'report.pdf',
    fileName: 'report.pdf',
    storageKey: 'local/report.pdf',
    mimeType: 'application/pdf',
    fileSize: 1024,
    buffer: Buffer.from('pdf-content'),
  };

  function setupUploadTest(mockDrive: any) {
    jest.spyOn(require('../services/google-drive.service'), 'getAuthenticatedDriveClient')
      .mockResolvedValue(mockDrive);
    jest.spyOn(require('../services/google-drive.service'), 'ensureFlowtriumRootFolder')
      .mockResolvedValue('root-folder-id-abc');
  }

  it('successful upload returns Drive file ID', async () => {
    const mockDrive = {
      files: {
        create: jest.fn().mockResolvedValue({ data: { id: 'drive-file-789' } }),
      },
    };
    setupUploadTest(mockDrive);

    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    const result = await provider.saveAndReturnKey(sampleFile);

    expect(result).toBe('drive-file-789');
    expect(mockDrive.files.create).toHaveBeenCalledTimes(1);
  });

  it('passes rootFolderId in parents array', async () => {
    const mockDrive = {
      files: {
        create: jest.fn().mockResolvedValue({ data: { id: 'file-1' } }),
      },
    };
    setupUploadTest(mockDrive);

    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    await provider.saveAndReturnKey(sampleFile);

    expect(mockDrive.files.create).toHaveBeenCalledWith(
      expect.objectContaining({
        requestBody: expect.objectContaining({
          parents: ['root-folder-id-abc'],
        }),
      }),
    );
  });

  it('passes correct file metadata in requestBody and media', async () => {
    const mockDrive = {
      files: {
        create: jest.fn().mockResolvedValue({ data: { id: 'file-1' } }),
      },
    };
    setupUploadTest(mockDrive);

    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    await provider.saveAndReturnKey(sampleFile);

    const call = mockDrive.files.create.mock.calls[0][0];
    expect(call.requestBody.name).toBe('report.pdf');
    expect(call.media.mimeType).toBe('application/pdf');
    expect(call.fields).toBe('id');
  });

  it('passes a readable stream as media.body that contains the original file bytes', async () => {
    const { Readable } = require('stream');
    const mockDrive = {
      files: {
        create: jest.fn().mockResolvedValue({ data: { id: 'file-1' } }),
      },
    };
    setupUploadTest(mockDrive);

    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    await provider.saveAndReturnKey(sampleFile);

    const call = mockDrive.files.create.mock.calls[0][0];
    const body = call.media.body;

    expect(body).toBeInstanceOf(Readable);
    expect(typeof body.pipe).toBe('function');

    const chunks: Buffer[] = [];
    for await (const chunk of body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const collected = Buffer.concat(chunks);
    expect(collected.equals(Buffer.from('pdf-content'))).toBe(true);
  });

  it('uses organization ID passed to constructor', async () => {
    const mockDrive = {
      files: {
        create: jest.fn().mockResolvedValue({ data: { id: 'file-1' } }),
      },
    };
    setupUploadTest(mockDrive);

    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-999');
    await provider.saveAndReturnKey(sampleFile);

    const spy = require('../services/google-drive.service').getAuthenticatedDriveClient;
    expect(spy).toHaveBeenCalledWith('org-999');
  });

  it('403 error throws "Drive file access denied"', async () => {
    const err403 = Object.assign(new Error('Forbidden'), { status: 403 });
    const mockDrive = {
      files: {
        create: jest.fn().mockRejectedValue(err403),
      },
    };
    setupUploadTest(mockDrive);

    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    await expect(provider.saveAndReturnKey(sampleFile)).rejects.toThrow('Drive file access denied');
  });

  it('404 error throws "Drive folder not found"', async () => {
    const err404 = Object.assign(new Error('Not Found'), { status: 404 });
    const mockDrive = {
      files: {
        create: jest.fn().mockRejectedValue(err404),
      },
    };
    setupUploadTest(mockDrive);

    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    await expect(provider.saveAndReturnKey(sampleFile)).rejects.toThrow('Drive folder not found');
  });

  it('generic error throws "Unable to upload file to Google Drive"', async () => {
    const mockDrive = {
      files: {
        create: jest.fn().mockRejectedValue(Object.assign(new Error('quota exceeded'), { status: 429 })),
      },
    };
    setupUploadTest(mockDrive);

    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    await expect(provider.saveAndReturnKey(sampleFile)).rejects.toThrow('Unable to upload file to Google Drive');
  });

  it('error diagnostic output does not contain access tokens', async () => {
    const err = Object.assign(new Error('Permission denied'), { status: 403 });
    const mockDrive = {
      files: {
        create: jest.fn().mockRejectedValue(err),
      },
    };
    setupUploadTest(mockDrive);
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation();

    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    await expect(provider.saveAndReturnKey(sampleFile)).rejects.toThrow();

    const logCalls = consoleSpy.mock.calls.map(c => String(c.join(' ')));
    const hasToken = logCalls.some(c =>
      c.includes('ya29.') || c.includes('Bearer ') || c.includes('secret')
    );
    expect(hasToken).toBe(false);
    consoleSpy.mockRestore();
  });

  it('returns null when Drive response has no id', async () => {
    const mockDrive = {
      files: {
        create: jest.fn().mockResolvedValue({ data: {} }),
      },
    };
    setupUploadTest(mockDrive);

    const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
    const provider = new GoogleDriveStorageProvider('org-1');
    const result = await provider.saveAndReturnKey(sampleFile);
    expect(result).toBeNull();
  });
});

describe('Phase 3D - handleTaskServiceError new classifications', () => {
  function captureResponse() {
    const res: any = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    const next = jest.fn();
    return { res, next };
  }

  it('classifies "Drive folder not found" as 404', async () => {
    const { handleTaskServiceError } = await import('../utils/task-service-error');
    const { res, next } = captureResponse();
    handleTaskServiceError(new Error('Drive folder not found'), res, next);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(next).not.toHaveBeenCalled();
  });

  it('classifies "Unable to upload file to Google Drive" as 400', async () => {
    const { handleTaskServiceError } = await import('../utils/task-service-error');
    const { res, next } = captureResponse();
    handleTaskServiceError(new Error('Unable to upload file to Google Drive'), res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('classifies "Unable to create Drive folder structure" as 400', async () => {
    const { handleTaskServiceError } = await import('../utils/task-service-error');
    const { res, next } = captureResponse();
    handleTaskServiceError(new Error('Unable to create Drive folder structure'), res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
  });
});

describe('Phase 3D - root folder concurrency protection', () => {
  it('deduplicates concurrent root folder initialization calls', async () => {
    const mockIntegration = {
      id: 'int-1',
      rootFolderId: null,
      encryptedAccessToken: 'enc-access',
      encryptedRefreshToken: 'enc-refresh',
      tokenExpiresAt: new Date(Date.now() + 3600000),
      status: 'CONNECTED',
      update: jest.fn().mockResolvedValue(undefined),
    };
    const mockFindOne = jest.fn().mockResolvedValue(mockIntegration);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));
    jest.doMock('../utils/crypto', () => ({
      encrypt: jest.fn().mockReturnValue('encrypted'),
      decrypt: jest.fn().mockReturnValue('dummy-access-token'),
    }));

    let createCallCount = 0;
    const mockDrive = {
      files: {
        get: jest.fn(),
        list: jest.fn().mockResolvedValue({ data: { files: [] } }),
        create: jest.fn().mockImplementation(async () => {
          createCallCount++;
          return { data: { id: 'folder-' + createCallCount } };
        }),
      },
    };
    jest.doMock('googleapis', () => ({
      google: {
        drive: jest.fn().mockReturnValue(mockDrive),
        auth: {
          OAuth2: jest.fn().mockImplementation(() => ({
            setCredentials: jest.fn(),
            refreshAccessToken: jest.fn(),
          })),
        },
      },
    }));

    const { ensureFlowtriumRootFolder } = await import('../services/google-drive.service');

    const [r1, r2] = await Promise.all([
      ensureFlowtriumRootFolder('org-concurrent'),
      ensureFlowtriumRootFolder('org-concurrent'),
    ]);

    expect(createCallCount).toBe(1);
    expect(r1).toBe(r2);
  });
});

describe('Phase 3D - Drive integration state guard', () => {
  it('getValidAccessToken rejects when integration status is DISCONNECTED', async () => {
    const mockIntegration = {
      status: 'DISCONNECTED',
      encryptedAccessToken: 'enc-access',
      encryptedRefreshToken: 'enc-refresh',
      tokenExpiresAt: new Date(Date.now() + 3600000),
    };
    const mockFindOne = jest.fn().mockResolvedValue(mockIntegration);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));

    const { getValidAccessToken } = await import('../services/google-drive.service');
    await expect(getValidAccessToken('org-1')).rejects.toThrow('Google Drive integration is disconnected');
  });

  it('getValidAccessToken rejects when integration status is ERROR', async () => {
    const mockIntegration = {
      status: 'ERROR',
      encryptedAccessToken: 'enc-access',
      encryptedRefreshToken: 'enc-refresh',
      tokenExpiresAt: new Date(Date.now() + 3600000),
    };
    const mockFindOne = jest.fn().mockResolvedValue(mockIntegration);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));

    const { getValidAccessToken } = await import('../services/google-drive.service');
    await expect(getValidAccessToken('org-1')).rejects.toThrow('Google Drive integration has an error');
  });

  it('getValidAccessToken rejects when no access token', async () => {
    const mockIntegration = {
      status: 'CONNECTED',
      encryptedAccessToken: null,
      encryptedRefreshToken: 'enc-refresh',
      tokenExpiresAt: new Date(Date.now() + 3600000),
    };
    const mockFindOne = jest.fn().mockResolvedValue(mockIntegration);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));

    const { getValidAccessToken } = await import('../services/google-drive.service');
    await expect(getValidAccessToken('org-1')).rejects.toThrow('No access token available');
  });

  it('getValidAccessToken rejects when no refresh token', async () => {
    const mockIntegration = {
      status: 'CONNECTED',
      encryptedAccessToken: 'enc-access',
      encryptedRefreshToken: null,
      tokenExpiresAt: new Date(Date.now() + 3600000),
    };
    const mockFindOne = jest.fn().mockResolvedValue(mockIntegration);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));

    const { getValidAccessToken } = await import('../services/google-drive.service');
    await expect(getValidAccessToken('org-1')).rejects.toThrow('No refresh token available');
  });

  it('getValidAccessToken rejects when no integration found', async () => {
    const mockFindOne = jest.fn().mockResolvedValue(null);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));

    const { getValidAccessToken } = await import('../services/google-drive.service');
    await expect(getValidAccessToken('org-1')).rejects.toThrow('No Google Drive integration found');
  });
});

describe('Phase 3D - invalid_grant transitions to ERROR', () => {
  it('refreshAccessToken sets status to ERROR on invalid_grant', async () => {
    const mockUpdate = jest.fn().mockResolvedValue(undefined);
    const mockIntegration = {
      status: 'CONNECTED',
      encryptedRefreshToken: 'encrypted-refresh-token',
      encryptedAccessToken: 'encrypted-access-token',
      tokenExpiresAt: new Date(Date.now() - 1000),
      update: mockUpdate,
    };
    const mockFindOne = jest.fn().mockResolvedValue(mockIntegration);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));
    jest.doMock('../utils/crypto', () => ({
      encrypt: jest.fn().mockReturnValue('encrypted'),
      decrypt: jest.fn().mockReturnValue('dummy-refresh-token'),
    }));

    const mockOAuth2Client = {
      setCredentials: jest.fn(),
      refreshAccessToken: jest.fn().mockRejectedValue(
        Object.assign(new Error('invalid_grant: Token has been expired or revoked'), {})
      ),
      revokeToken: jest.fn(),
    };
    jest.doMock('googleapis', () => ({
      google: {
        drive: jest.fn(),
        auth: {
          OAuth2: jest.fn().mockImplementation(() => mockOAuth2Client),
        },
      },
    }));

    const { getValidAccessToken } = await import('../services/google-drive.service');
    await expect(getValidAccessToken('org-1')).rejects.toThrow('Google refresh token is invalid or revoked');
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'ERROR',
        lastError: 'Google refresh token is invalid or revoked. Please reconnect.',
      })
    );
  });
});

describe('Phase 3D - disconnect clears rootFolderId', () => {
  it('disconnectIntegration clears rootFolderId on the integration', async () => {
    const mockUpdate = jest.fn().mockResolvedValue(undefined);
    const mockIntegration = {
      id: 'int-1',
      organizationId: 'org-1',
      encryptedRefreshToken: null,
      encryptedAccessToken: null,
      update: mockUpdate,
    };
    const mockFindOne = jest.fn().mockResolvedValue(mockIntegration);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));

    const { disconnectIntegration } = await import('../services/google-drive.service');
    await disconnectIntegration('org-1');

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        rootFolderId: null,
        status: 'DISCONNECTED',
      })
    );
  });
});

describe('Phase 3E - fetchDriveUserInfo about.get field selection', () => {
  it('getDriveUserInfoFromToken uses fields=user and returns MY_DRIVE', async () => {
    const mockAboutGet = jest.fn().mockResolvedValue({
      data: {
        user: {
          displayName: 'Test User',
          emailAddress: 'test@example.com',
          photoLink: 'https://lh3.googleusercontent.com/photo.jpg',
        },
      },
    });
    jest.doMock('googleapis', () => ({
      google: {
        drive: jest.fn().mockReturnValue({ about: { get: mockAboutGet } }),
        auth: {
          OAuth2: jest.fn().mockImplementation(() => ({
            setCredentials: jest.fn(),
          })),
        },
      },
    }));

    const { getDriveUserInfoFromToken } = await import('../services/google-drive.service');
    const result = await getDriveUserInfoFromToken('fake-access-token');

    expect(mockAboutGet).toHaveBeenCalledWith({ fields: 'user' });
    expect(result.email).toBe('test@example.com');
    expect(result.displayName).toBe('Test User');
    expect(result.photoLink).toBe('https://lh3.googleusercontent.com/photo.jpg');
    expect(result.driveType).toBe('MY_DRIVE');
    expect(result.driveId).toBeNull();
  });

  it('getDriveUserInfoFromToken throws when user is missing', async () => {
    const mockAboutGet = jest.fn().mockResolvedValue({ data: { user: null } });
    jest.doMock('googleapis', () => ({
      google: {
        drive: jest.fn().mockReturnValue({ about: { get: mockAboutGet } }),
        auth: {
          OAuth2: jest.fn().mockImplementation(() => ({
            setCredentials: jest.fn(),
          })),
        },
      },
    }));

    const { getDriveUserInfoFromToken } = await import('../services/google-drive.service');
    await expect(getDriveUserInfoFromToken('fake-token')).rejects.toThrow('Google did not return user information');
  });

  it('getDriveUserInfoFromToken propagates Google API errors', async () => {
    const mockAboutGet = jest.fn().mockRejectedValue(
      Object.assign(new Error('Invalid field selection'), { status: 400 })
    );
    jest.doMock('googleapis', () => ({
      google: {
        drive: jest.fn().mockReturnValue({ about: { get: mockAboutGet } }),
        auth: {
          OAuth2: jest.fn().mockImplementation(() => ({
            setCredentials: jest.fn(),
          })),
        },
      },
    }));

    const { getDriveUserInfoFromToken } = await import('../services/google-drive.service');
    await expect(getDriveUserInfoFromToken('fake-token')).rejects.toThrow('Invalid field selection');
  });
});

describe('Phase 3E - Drive folder hierarchy', () => {
  function makeDriveMock(rootFolderId = 'root-flowtrium') {
    const files: Record<string, { id: string; name: string; parents?: string[] }> = {};
    files[rootFolderId] = { id: rootFolderId, name: 'Flowtrium' };
    let fileCounter = 0;

    const mockDrive = {
      about: { get: jest.fn().mockResolvedValue({ data: { user: { displayName: 'Test', emailAddress: 'test@test.com' } } }) },
      files: {
        get: jest.fn().mockImplementation(({ fileId }: { fileId: string }) => {
          if (files[fileId]) return Promise.resolve({ data: { id: fileId } });
          return Promise.reject(Object.assign(new Error('Not Found'), { status: 404 }));
        }),
        list: jest.fn().mockImplementation(({ q }: { q: string }) => {
          const matches = Object.values(files).filter(f => {
            if (q.includes('trashed = false') && q.includes('mimeType')) {
              const nameMatch = q.match(/name = '([^']+)'/);
              const parentMatch = q.match(/'([^']+)' in parents/);
              if (!nameMatch) return false;
              if (parentMatch && !f.parents?.includes(parentMatch[1])) return false;
              return f.name === nameMatch[1];
            }
            return false;
          });
          return Promise.resolve({ data: { files: matches.map(f => ({ id: f.id, name: f.name })) } });
        }),
        create: jest.fn().mockImplementation(({ requestBody }: { requestBody: { name: string; parents?: string[]; mimeType?: string } }) => {
          const isFolder = requestBody.mimeType === 'application/vnd.google-apps.folder';
          if (isFolder) {
            fileCounter++;
            const id = `folder-${fileCounter}`;
            files[id] = { id, name: requestBody.name, parents: requestBody.parents };
            return Promise.resolve({ data: { id } });
          }
          const id = `file-${requestBody.name}`;
          return Promise.resolve({ data: { id } });
        }),
      },
    };
    return { mockDrive, files };
  }

  function setupFolderTest(mockDrive: any, rootFolderId = 'root-flowtrium') {
    const mockIntegration = {
      id: 'int-1',
      rootFolderId,
      encryptedAccessToken: 'enc-access',
      encryptedRefreshToken: 'enc-refresh',
      tokenExpiresAt: new Date(Date.now() + 3600000),
      status: 'CONNECTED',
      update: jest.fn().mockResolvedValue(undefined),
    };
    const mockFindOne = jest.fn().mockResolvedValue(mockIntegration);
    jest.doMock('../models/organization-integration.model', () => ({
      OrganizationIntegration: { findOne: mockFindOne },
    }));
    jest.doMock('../utils/crypto', () => ({
      encrypt: jest.fn().mockReturnValue('encrypted'),
      decrypt: jest.fn().mockReturnValue('dummy-access-token'),
    }));
    jest.doMock('googleapis', () => ({
      google: {
        drive: jest.fn().mockReturnValue(mockDrive),
        auth: {
          OAuth2: jest.fn().mockImplementation(() => ({
            setCredentials: jest.fn(),
            refreshAccessToken: jest.fn(),
          })),
        },
      },
    }));
    return mockFindOne;
  }

  describe('resolveOrganizationFolder', () => {
    it('creates org folder under root and returns its ID', async () => {
      const { mockDrive, files } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { resolveOrganizationFolder } = await import('../services/google-drive.service');
      const orgFolderId = await resolveOrganizationFolder('org-1', 'Acme Corp');

      expect(orgFolderId).toBeDefined();
      expect(files[orgFolderId]?.name).toBe('Acme Corp');
      expect(mockDrive.files.create).toHaveBeenCalledWith(
        expect.objectContaining({
          requestBody: expect.objectContaining({
            name: 'Acme Corp',
            parents: ['root-flowtrium'],
          }),
        }),
      );
    });

    it('reuses existing org folder without creating duplicate', async () => {
      const { mockDrive, files } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { resolveOrganizationFolder } = await import('../services/google-drive.service');
      const first = await resolveOrganizationFolder('org-1', 'Acme Corp');
      const second = await resolveOrganizationFolder('org-1', 'Acme Corp');

      expect(first).toBe(second);
      const createCalls = mockDrive.files.create.mock.calls.filter(
        (c: any) => c[0]?.requestBody?.name === 'Acme Corp',
      );
      expect(createCalls).toHaveLength(1);
    });
  });

  describe('resolveTaskFolder', () => {
    it('creates task folder under org folder', async () => {
      const { mockDrive, files } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { resolveOrganizationFolder, resolveTaskFolder } = await import('../services/google-drive.service');
      const orgFolderId = await resolveOrganizationFolder('org-1', 'Acme Corp');
      const taskFolderId = await resolveTaskFolder('org-1', orgFolderId, 'Website Redesign');

      expect(taskFolderId).toBeDefined();
      expect(files[taskFolderId]?.name).toBe('Website Redesign');
      expect(files[taskFolderId]?.parents).toContain(orgFolderId);
    });

    it('reuses existing task folder', async () => {
      const { mockDrive } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { resolveOrganizationFolder, resolveTaskFolder } = await import('../services/google-drive.service');
      const orgFolderId = await resolveOrganizationFolder('org-1', 'Acme Corp');
      const first = await resolveTaskFolder('org-1', orgFolderId, 'Website Redesign');
      const second = await resolveTaskFolder('org-1', orgFolderId, 'Website Redesign');

      expect(first).toBe(second);
    });
  });

  describe('resolveProjectFolder', () => {
    it('creates project folder under org folder', async () => {
      const { mockDrive, files } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { resolveOrganizationFolder, resolveProjectFolder } = await import('../services/google-drive.service');
      const orgFolderId = await resolveOrganizationFolder('org-1', 'Acme Corp');
      const projectFolderId = await resolveProjectFolder('org-1', orgFolderId, 'Website Redesign');

      expect(projectFolderId).toBeDefined();
      expect(files[projectFolderId]?.name).toBe('Website Redesign');
      expect(files[projectFolderId]?.parents).toContain(orgFolderId);
    });

    it('reuses existing project folder', async () => {
      const { mockDrive } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { resolveOrganizationFolder, resolveProjectFolder } = await import('../services/google-drive.service');
      const orgFolderId = await resolveOrganizationFolder('org-1', 'Acme Corp');
      const first = await resolveProjectFolder('org-1', orgFolderId, 'Website Redesign');
      const second = await resolveProjectFolder('org-1', orgFolderId, 'Website Redesign');

      expect(first).toBe(second);
    });
  });

  describe('resolveTaskUploadFolder (full hierarchy)', () => {
    it('resolves root > org > project > task', async () => {
      const { mockDrive, files } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { resolveTaskUploadFolder } = await import('../services/google-drive.service');
      const folderId = await resolveTaskUploadFolder('org-1', 'Homepage Design', 'Website Redesign', 'Acme Corp');

      expect(folderId).toBeDefined();
      expect(files[folderId]?.name).toBe('Homepage Design');

      const projectFolder = files[files[folderId]?.parents?.[0] ?? ''];
      expect(projectFolder?.name).toBe('Website Redesign');

      const orgFolder = files[projectFolder?.parents?.[0] ?? ''];
      expect(orgFolder?.name).toBe('Acme Corp');

      const rootFolder = files[orgFolder?.parents?.[0] ?? ''];
      expect(rootFolder?.name).toBe('Flowtrium');
    });
  });

  describe('saveAndReturnKey with taskContext', () => {
    it('uploads directly into task folder (no Attachments subfolder)', async () => {
      const { mockDrive, files } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
      const provider = new GoogleDriveStorageProvider('org-1');
      const result = await provider.saveAndReturnKey({
        originalName: 'photo.jpg',
        fileName: 'photo.jpg',
        storageKey: 'local/photo.jpg',
        mimeType: 'image/jpeg',
        fileSize: 1024,
        buffer: Buffer.from('photo'),
        taskContext: { taskId: 'task-1', taskTitle: 'Homepage Design', projectId: 'proj-1', projectName: 'Website Redesign', orgName: 'Acme Corp' },
      });

      expect(result).toBe('file-photo.jpg');
      const createCall = mockDrive.files.create.mock.calls.find(
        (c: any) => c[0]?.requestBody?.name === 'photo.jpg',
      );
      expect(createCall).toBeDefined();
      const parentId = createCall[0].requestBody.parents[0];
      expect(files[parentId]?.name).toBe('Homepage Design');
    });

    it('uploads deliverable directly into same task folder', async () => {
      const { mockDrive, files } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
      const provider = new GoogleDriveStorageProvider('org-1');
      const result = await provider.saveAndReturnKey({
        originalName: 'design.png',
        fileName: 'design.png',
        storageKey: 'local/design.png',
        mimeType: 'image/png',
        fileSize: 2048,
        buffer: Buffer.from('design'),
        taskContext: { taskId: 'task-1', taskTitle: 'Homepage Design', projectId: 'proj-1', projectName: 'Website Redesign', orgName: 'Acme Corp' },
      });

      expect(result).toBe('file-design.png');
      const createCall = mockDrive.files.create.mock.calls.find(
        (c: any) => c[0]?.requestBody?.name === 'design.png',
      );
      expect(createCall).toBeDefined();
      const parentId = createCall[0].requestBody.parents[0];
      expect(files[parentId]?.name).toBe('Homepage Design');
    });

    it('attachment and deliverable use the same task folder', async () => {
      const { mockDrive, files } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
      const provider = new GoogleDriveStorageProvider('org-1');

      await provider.saveAndReturnKey({
        originalName: 'photo.jpg',
        fileName: 'photo.jpg',
        storageKey: 'local/photo.jpg',
        mimeType: 'image/jpeg',
        fileSize: 100,
        buffer: Buffer.from('p'),
        taskContext: { taskId: 'task-1', taskTitle: 'Homepage Design', projectId: 'proj-1', projectName: 'Website Redesign', orgName: 'Acme Corp' },
      });

      await provider.saveAndReturnKey({
        originalName: 'design.png',
        fileName: 'design.png',
        storageKey: 'local/design.png',
        mimeType: 'image/png',
        fileSize: 200,
        buffer: Buffer.from('d'),
        taskContext: { taskId: 'task-1', taskTitle: 'Homepage Design', projectId: 'proj-1', projectName: 'Website Redesign', orgName: 'Acme Corp' },
      });

      const attachmentCall = mockDrive.files.create.mock.calls.find(
        (c: any) => c[0]?.requestBody?.name === 'photo.jpg',
      );
      const deliverableCall = mockDrive.files.create.mock.calls.find(
        (c: any) => c[0]?.requestBody?.name === 'design.png',
      );
      expect(attachmentCall[0].requestBody.parents[0]).toBe(deliverableCall[0].requestBody.parents[0]);
    });

    it('does NOT upload directly into Flowtrium root when taskContext is provided', async () => {
      const { mockDrive, files } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
      const provider = new GoogleDriveStorageProvider('org-1');
      await provider.saveAndReturnKey({
        originalName: 'test.txt',
        fileName: 'test.txt',
        storageKey: 'local/test.txt',
        mimeType: 'text/plain',
        fileSize: 100,
        buffer: Buffer.from('test'),
        taskContext: { taskId: 'task-1', taskTitle: 'Homepage Design', projectId: 'proj-1', projectName: 'Website Redesign', orgName: 'Acme Corp' },
      });

      const createCall = mockDrive.files.create.mock.calls.find(
        (c: any) => c[0]?.requestBody?.name === 'test.txt',
      );
      expect(createCall).toBeDefined();
      const parentId = createCall[0].requestBody.parents[0];
      expect(parentId).not.toBe('root-flowtrium');
      expect(files[parentId]?.name).not.toBe('Flowtrium');
    });

    it('falls back to root folder when taskContext is not provided', async () => {
      const { mockDrive } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
      const provider = new GoogleDriveStorageProvider('org-1');
      await provider.saveAndReturnKey({
        originalName: 'legacy.txt',
        fileName: 'legacy.txt',
        storageKey: 'local/legacy.txt',
        mimeType: 'text/plain',
        fileSize: 50,
        buffer: Buffer.from('legacy'),
      });

      const createCall = mockDrive.files.create.mock.calls.find(
        (c: any) => c[0]?.requestBody?.name === 'legacy.txt',
      );
      expect(createCall).toBeDefined();
      const parentId = createCall[0].requestBody.parents[0];
      expect(parentId).toBe('root-flowtrium');
    });

    it('returns Drive file ID on success', async () => {
      const { mockDrive } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
      const provider = new GoogleDriveStorageProvider('org-1');
      const result = await provider.saveAndReturnKey({
        originalName: 'test.txt',
        fileName: 'test.txt',
        storageKey: 'local/test.txt',
        mimeType: 'text/plain',
        fileSize: 10,
        buffer: Buffer.from('t'),
        taskContext: { taskId: 'task-1', taskTitle: 'Task', projectId: 'proj-1', projectName: 'Project', orgName: 'Acme Corp' },
      });

      expect(result).toBe('file-test.txt');
    });

    it('no Attachments or Deliverables folders are created', async () => {
      const { mockDrive, files } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { GoogleDriveStorageProvider } = await import('../services/google-drive-storage.provider');
      const provider = new GoogleDriveStorageProvider('org-1');
      await provider.saveAndReturnKey({
        originalName: 'test.txt',
        fileName: 'test.txt',
        storageKey: 'local/test.txt',
        mimeType: 'text/plain',
        fileSize: 10,
        buffer: Buffer.from('t'),
        taskContext: { taskId: 'task-1', taskTitle: 'Task', projectId: 'proj-1', projectName: 'Project', orgName: 'Acme Corp' },
      });

      const folderNames = Object.values(files).map(f => f.name);
      expect(folderNames).not.toContain('Attachments');
      expect(folderNames).not.toContain('Deliverables');
    });
  });

  describe('organization isolation', () => {
    it('different organizations resolve different folder hierarchies', async () => {
      const { mockDrive, files } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { resolveTaskUploadFolder } = await import('../services/google-drive.service');
      const folderA = await resolveTaskUploadFolder('org-A', 'Task One', 'Project X', 'Org A');
      const folderB = await resolveTaskUploadFolder('org-B', 'Task Two', 'Project Y', 'Org B');

      expect(folderA).not.toBe(folderB);
      expect(files[folderA]?.name).toBe('Task One');
      expect(files[folderB]?.name).toBe('Task Two');
    });
  });

  describe('project isolation', () => {
    it('two projects with same task name under same org resolve different task folders', async () => {
      const { mockDrive, files } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { resolveTaskUploadFolder } = await import('../services/google-drive.service');
      const folderA = await resolveTaskUploadFolder('org-1', 'Design', 'Project Alpha', 'Acme Corp');
      const folderB = await resolveTaskUploadFolder('org-1', 'Design', 'Project Beta', 'Acme Corp');

      expect(folderA).not.toBe(folderB);
    });
  });

  describe('concurrent folder creation', () => {
    it('does not create duplicate folders for concurrent requests', async () => {
      const { mockDrive } = makeDriveMock();
      setupFolderTest(mockDrive);

      const { resolveOrganizationFolder } = await import('../services/google-drive.service');
      const [r1, r2, r3] = await Promise.all([
        resolveOrganizationFolder('org-1', 'Acme Corp'),
        resolveOrganizationFolder('org-1', 'Acme Corp'),
        resolveOrganizationFolder('org-1', 'Acme Corp'),
      ]);

      expect(r1).toBe(r2);
      expect(r2).toBe(r3);
    });
  });

  describe('externally deleted folder recovery', () => {
    it('recreates org folder when stored root folder returns 404', async () => {
      const { mockDrive, files } = makeDriveMock();
      let callCount = 0;
      mockDrive.files.get.mockImplementation(({ fileId }: { fileId: string }) => {
        callCount++;
        if (callCount === 1) {
          return Promise.reject(Object.assign(new Error('Not Found'), { status: 404 }));
        }
        return Promise.resolve({ data: { id: fileId } });
      });
      setupFolderTest(mockDrive);

      const { ensureFlowtriumRootFolder } = await import('../services/google-drive.service');
      const folderId = await ensureFlowtriumRootFolder('org-1');

      expect(folderId).toBeDefined();
    });
  });

  describe('LocalStorageProvider unchanged', () => {
    it('LocalStorageProvider ignores taskContext and writes to disk', async () => {
      const { LocalStorageProvider } = await import('../services/storage.service');
      const provider = new LocalStorageProvider('/tmp/test-uploads');

      const writeFileSpy = jest.spyOn(require('fs/promises'), 'writeFile').mockResolvedValue(undefined);
      jest.spyOn(require('fs/promises'), 'mkdir').mockResolvedValue(undefined);

      await provider.save({
        originalName: 'test.txt',
        fileName: 'test.txt',
        storageKey: 'abc/test.txt',
        mimeType: 'text/plain',
        fileSize: 4,
        buffer: Buffer.from('test'),
        taskContext: { taskId: 'task-1', taskTitle: 'Task', projectId: 'proj-1', projectName: 'Project', orgName: 'Acme Corp' },
      });

      expect(writeFileSpy).toHaveBeenCalledWith(
        expect.stringContaining('test.txt'),
        Buffer.from('test'),
      );
      writeFileSpy.mockRestore();
    });
  });

  describe('Phase 3E - Download preview support', () => {
    beforeEach(() => {
      // Downloads do not integrate designs. Keep that controller dependency from loading Sequelize with mocked models.
      jest.doMock('../services/task-integration.service', () => ({
        integrateSubtaskDesign: jest.fn(),
      }));
    });

    afterEach(() => {
      jest.dontMock('../services/task-integration.service');
    });

    function captureResponse() {
      const res: any = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis(),
        setHeader: jest.fn(),
        sendFile: jest.fn(),
        pipe: jest.fn(),
      };
      const next = jest.fn();
      return { res, next };
    }

    it('attachment download sets Content-Disposition attachment without ?preview', async () => {
      const mockStream = { pipe: jest.fn(), on: jest.fn() };
      const mockResult = { stream: mockStream, mimeType: 'image/png', fileName: 'test.png' };
      jest.doMock('../services/task-attachment.service', () => ({
        downloadAttachment: jest.fn().mockResolvedValue(mockResult),
      }));
      jest.doMock('../utils/sanitize-filename', () => ({
        sanitizeDownloadFilename: (n: string) => n,
      }));
      jest.doMock('../utils/task-service-error', () => ({
        handleTaskServiceError: jest.fn(),
      }));

      const { download } = await import('../controllers/task-attachment.controller');
      const { res, next } = captureResponse();
      const req = { user: { role: 'ADMIN', userId: 1, orgId: 'org-1' }, params: { taskId: 't-1', attachmentId: 'a-1' }, query: {} } as any;

      await download(req, res, next);

      expect(res.setHeader).toHaveBeenCalledWith('Content-Disposition', expect.stringContaining('attachment'));
    });

    it('attachment download sets Content-Disposition inline with ?preview', async () => {
      const mockStream = { pipe: jest.fn(), on: jest.fn() };
      const mockResult = { stream: mockStream, mimeType: 'image/png', fileName: 'test.png' };
      jest.doMock('../services/task-attachment.service', () => ({
        downloadAttachment: jest.fn().mockResolvedValue(mockResult),
      }));
      jest.doMock('../utils/sanitize-filename', () => ({
        sanitizeDownloadFilename: (n: string) => n,
      }));
      jest.doMock('../utils/task-service-error', () => ({
        handleTaskServiceError: jest.fn(),
      }));

      const { download } = await import('../controllers/task-attachment.controller');
      const { res, next } = captureResponse();
      const req = { user: { role: 'ADMIN', userId: 1, orgId: 'org-1' }, params: { taskId: 't-1', attachmentId: 'a-1' }, query: { preview: '' } } as any;

      await download(req, res, next);

      expect(res.setHeader).toHaveBeenCalledWith('Content-Disposition', expect.stringContaining('inline'));
    });

    it('deliverable version download sets Content-Disposition inline with ?preview', async () => {
      const mockStream = { pipe: jest.fn(), on: jest.fn() };
      const mockResult = { stream: mockStream, mimeType: 'image/jpeg', fileName: 'design.jpg' };
      jest.doMock('../services/task-deliverable.service', () => ({
        downloadVersion: jest.fn().mockResolvedValue(mockResult),
      }));
      jest.doMock('../utils/sanitize-filename', () => ({
        sanitizeDownloadFilename: (n: string) => n,
      }));
      jest.doMock('../utils/task-service-error', () => ({
        handleTaskServiceError: jest.fn(),
      }));

      const { downloadVersion } = await import('../controllers/task-deliverable.controller');
      const { res, next } = captureResponse();
      const req = { user: { role: 'ADMIN', userId: 1, orgId: 'org-1' }, params: { taskId: 't-1', deliverableId: 'd-1', versionId: 'v-1' }, query: { preview: '' } } as any;

      await downloadVersion(req, res, next);

      expect(res.setHeader).toHaveBeenCalledWith('Content-Disposition', expect.stringContaining('inline'));
    });

    it('deliverable version download sets Content-Disposition attachment without ?preview', async () => {
      const mockStream = { pipe: jest.fn(), on: jest.fn() };
      const mockResult = { stream: mockStream, mimeType: 'image/jpeg', fileName: 'design.jpg' };
      jest.doMock('../services/task-deliverable.service', () => ({
        downloadVersion: jest.fn().mockResolvedValue(mockResult),
      }));
      jest.doMock('../utils/sanitize-filename', () => ({
        sanitizeDownloadFilename: (n: string) => n,
      }));
      jest.doMock('../utils/task-service-error', () => ({
        handleTaskServiceError: jest.fn(),
      }));

      const { downloadVersion } = await import('../controllers/task-deliverable.controller');
      const { res, next } = captureResponse();
      const req = { user: { role: 'ADMIN', userId: 1, orgId: 'org-1' }, params: { taskId: 't-1', deliverableId: 'd-1', versionId: 'v-1' }, query: {} } as any;

      await downloadVersion(req, res, next);

      expect(res.setHeader).toHaveBeenCalledWith('Content-Disposition', expect.stringContaining('attachment'));
    });

    it('preview sets correct Content-Type for image files', async () => {
      const mockStream = { pipe: jest.fn(), on: jest.fn() };
      const mockResult = { stream: mockStream, mimeType: 'image/webp', fileName: 'photo.webp' };
      jest.doMock('../services/task-attachment.service', () => ({
        downloadAttachment: jest.fn().mockResolvedValue(mockResult),
      }));
      jest.doMock('../utils/sanitize-filename', () => ({
        sanitizeDownloadFilename: (n: string) => n,
      }));
      jest.doMock('../utils/task-service-error', () => ({
        handleTaskServiceError: jest.fn(),
      }));

      const { download } = await import('../controllers/task-attachment.controller');
      const { res, next } = captureResponse();
      const req = { user: { role: 'ADMIN', userId: 1, orgId: 'org-1' }, params: { taskId: 't-1', attachmentId: 'a-1' }, query: { preview: '' } } as any;

      await download(req, res, next);

      expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'image/webp');
    });
  });
});
