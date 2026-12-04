import 'reflect-metadata';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { Server } from 'http';
import { PassThrough, Readable } from 'stream';
import zlib from 'zlib';
import { Op, QueryTypes, Sequelize } from 'sequelize';
import { DeliverableApprovalState, ProjectStatus as ProjectStatusEnum, Role as AppRole, TaskType } from '../types';

// Opt-in: needs DESIGN_WORKFLOW_DB_TESTS=1 and a LOCAL PostgreSQL server. It creates and removes an isolated database
// and never touches an application database. Real services, routes and SQL run against it; files use local storage in
// a temporary directory. Synthetic data only.
const live = process.env.DESIGN_WORKFLOW_DB_TESTS === '1' ? describe : describe.skip;

jest.setTimeout(120_000);

type Who = 'owner' | 'manager' | 'employee' | 'colleague' | 'recipient' | 'outsider' | 'superadmin';

live('private design drafts, explicit submission and review rounds (PostgreSQL)', () => {
  const database = `design_workflow_${crypto.randomBytes(6).toString('hex')}`;
  const originalEnv = { ...process.env };
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowtrium-design-'));

  let admin: Sequelize;
  let db: Sequelize;
  /** The connection for schema changes: the same as `db`, unless the services run with the restricted role. */
  let owner: Sequelize;
  const restrictedRole = process.env.DESIGN_WORKFLOW_RESTRICTED_ROLE === '1' ? `design_workflow_app_${crypto.randomBytes(4).toString('hex')}` : null;
  let created = false;
  let server: Server;
  let base = '';

  /* eslint-disable @typescript-eslint/no-explicit-any */
  let M: any;
  let designs: any;
  let reviews: any;
  let integration: any;
  let subtasks: any;
  let taskService: any;
  let approvals: any;
  let files: any;
  let annotations: any;
  let exporter: any;

  const ids = {} as Record<Who | 'otherOwner', number>;
  const tokens = {} as Record<Who | 'otherOwner', string>;
  let orgA = '';
  let orgB = '';
  let projectId = '';
  let statusIds: Record<string, string> = {};

  const roleOf: Record<Who, AppRole> = {
    owner: AppRole.OWNER,
    manager: AppRole.MANAGER,
    employee: AppRole.EMPLOYEE,
    colleague: AppRole.EMPLOYEE,
    recipient: AppRole.EMPLOYEE,
    outsider: AppRole.EMPLOYEE,
    superadmin: AppRole.SUPER_ADMIN,
  };
  const actor = (who: Who) => [roleOf[who], ids[who], orgA] as const;

  async function newTask(
    assignee: Who | null = 'employee',
    title = 'Landing page',
    inProject = projectId,
  ): Promise<string> {
    const task = await M.Task.create({
      organizationId: orgA,
      projectId: inProject,
      title,
      statusId: statusIds[assignee ? 'Assigned' : 'Pending'],
      assigneeId: assignee ? ids[assignee] : null,
      assignedBy: assignee ? ids.manager : null,
      createdBy: ids.manager,
      taskType: TaskType.TASK,
      priority: 'MEDIUM',
      progress: 0,
    });
    return task.id;
  }

  const file = (name: string) => ({
    originalname: name,
    mimetype: 'image/png',
    size: 4,
    buffer: Buffer.from(name.slice(0, 4).padEnd(4, '.')),
  });

  async function upload(who: Who, taskId: string, deliverableId: string, name: string) {
    return designs.createVersion(...actor(who), taskId, deliverableId, { file: file(name), deliveryType: 'DESIGN' });
  }

  /** A new design with its first draft, as the upload dialog does it. */
  async function draft(who: Who, taskId: string, name: string, requiresApproval = true) {
    const deliverable = await designs.createDeliverable(...actor(who), taskId, { name, requiresApproval });
    const version = await upload(who, taskId, deliverable.id as string, `${name}.png`);
    return { id: deliverable.id as string, versionId: version.id as string };
  }

  const list = (who: Who, taskId: string) => designs.listDeliverables(...actor(who), taskId);
  const submit = (who: Who, taskId: string) => reviews.submitForReview(...actor(who), taskId);
  const approve = (who: Who, taskId: string, d: { id: string; versionId: string }) =>
    designs.approveVersion(...actor(who), taskId, d.id, d.versionId);
  const statusOf = async (taskId: string) => (await M.Task.findByPk(taskId)).statusId as string;
  const versionRow = (id: string) => M.Version.findByPk(id);

  /** Notifications are sent after the action returns, so wait briefly for them. */
  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  const noticesFor = (taskId: string, type: string) => M.Notification.findAll({ where: { taskId, type } });

  async function api(who: Who | 'otherOwner', method: string, url: string, body?: unknown) {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: { authorization: `Bearer ${tokens[who]}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  }

  beforeAll(async () => {
    process.env = {
      ...originalEnv,
      JWT_ACCESS_SECRET: 'design-db-access-secret',
      JWT_REFRESH_SECRET: 'design-db-refresh-secret',
      UPLOAD_DIR: uploadDir,
    };
    const host = process.env.DB_HOST || 'localhost';
    if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('These tests require a local PostgreSQL server');
    admin = new Sequelize({
      dialect: 'postgres',
      host,
      port: Number(process.env.DB_PORT) || 5432,
      database: 'postgres',
      username: process.env.DB_USER || 'postgres',
      password: process.env.DB_PASSWORD || 'postgres',
      logging: false,
    });
    await admin.query(`CREATE DATABASE "${database}"`);
    created = true;
    process.env.DB_NAME = database;
    db = (await import('../config/database')).default as unknown as Sequelize;
    await db.sync();
    // Opt-in: the same suite, with this backend's unchanged services, on the schema after the canonical-lineage migration.
    if (process.env.DESIGN_WORKFLOW_MIGRATED_SCHEMA === '1') {
      (await import('./helpers/canonical-lineage')).applyStructure(database);
    }
    owner = db;
    // Opt-in: every service, route and job call below connects as the restricted production role.
    if (restrictedRole) {
      const password = crypto.randomBytes(12).toString('hex');
      (await import('./helpers/canonical-lineage')).createApplicationRole(database, { user: restrictedRole, password });
      await db.close();
      owner = new Sequelize({
        dialect: 'postgres',
        host,
        port: Number(process.env.DB_PORT) || 5432,
        database,
        username: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || 'postgres',
        logging: false,
      });
      jest.resetModules();
      Object.assign(process.env, { DB_USER: restrictedRole, DB_PASSWORD: password });
      db = (await import('../config/database')).default as unknown as Sequelize;
      const [login] = await db.query<{ role: string; superuser: string }>(
        `SELECT current_user::text AS "role", current_setting('is_superuser') AS "superuser"`,
        { type: QueryTypes.SELECT },
      );
      expect(login).toEqual({ role: restrictedRole, superuser: 'off' });
    }
    await (await import('../bootstrap')).bootstrapData();

    M = {
      User: (await import('../models/user.model')).User,
      Role: (await import('../models/role.model')).Role,
      Organization: (await import('../models/organization.model')).OrganizationSetting,
      Project: (await import('../models/project.model')).Project,
      ProjectStatus: (await import('../models/project-status.model')).ProjectStatus,
      ProjectMember: (await import('../models/project-member.model')).ProjectMember,
      Task: (await import('../models/task.model')).Task,
      Deliverable: (await import('../models/task-deliverable.model')).TaskDeliverable,
      Version: (await import('../models/task-deliverable-version.model')).TaskDeliverableVersion,
      ActivityLog: (await import('../models/task-activity-log.model')).TaskActivityLog,
      Notification: (await import('../models/notification.model')).Notification,
    };
    designs = await import('../services/task-deliverable.service');
    reviews = await import('../services/task-review.service');
    integration = await import('../services/task-integration.service');
    subtasks = await import('../services/task-subtask.service');
    taskService = await import('../services/task.service');
    approvals = await import('../services/approvals.service');
    files = await import('../services/files-assets.service');
    annotations = await import('../services/task-deliverable-annotation.service');
    exporter = await import('../services/export.service');

    const roleId = async (name: string) => (await M.Role.findOne({ where: { name, isSystem: true } }))!.id;
    const roles = { owner: await roleId('Owner'), manager: await roleId('Manager'), employee: await roleId('Employee') };
    orgA = (await M.Organization.create({ companyName: 'Tenant A', businessAddress: 'Test' })).id;
    orgB = (await M.Organization.create({ companyName: 'Tenant B', businessAddress: 'Test' })).id;

    const { generateAccessToken } = await import('../utils/jwt');
    const people: Array<[Who | 'otherOwner', string, number, AppRole]> = [
      ['owner', orgA, roles.owner, AppRole.OWNER],
      ['manager', orgA, roles.manager, AppRole.MANAGER],
      ['employee', orgA, roles.employee, AppRole.EMPLOYEE],
      ['colleague', orgA, roles.employee, AppRole.EMPLOYEE],
      ['recipient', orgA, roles.employee, AppRole.EMPLOYEE],
      ['outsider', orgA, roles.employee, AppRole.EMPLOYEE],
      ['otherOwner', orgB, roles.owner, AppRole.OWNER],
      // A platform Super Admin in the same organisation, with no task assignment: the platform role bypasses route
      // permission checks, so only the assignee rule protects revision creation.
      ['superadmin', orgA, roles.employee, AppRole.SUPER_ADMIN],
    ];
    for (const [who, organizationId, role, appRole] of people) {
      const user = await M.User.create({
        firstName: who,
        lastName: 'Test',
        name: `${who} Test`,
        phoneNumber: `+${crypto.randomBytes(8).toString('hex')}`,
        email: `${who}@design.test`,
        organizationId,
        roleId: role,
        status: 'ACTIVE',
      });
      ids[who] = user.id;
      tokens[who] = generateAccessToken({ userId: user.id, email: user.email, orgId: organizationId, role: appRole });
    }

    const { createDefaultTaskStatuses } = await import('../services/task-status.service');
    const statuses = await createDefaultTaskStatuses(orgA, ids.owner);
    statusIds = Object.fromEntries(statuses.map((s) => [s.name, s.id]));

    const projectStatus = await M.ProjectStatus.create({
      organizationId: orgA,
      name: 'Active',
      color: '#000000',
      sortOrder: 1,
      isDefault: true,
      createdBy: ids.owner,
    });
    projectId = (
      await M.Project.create({
        organizationId: orgA,
        projectCode: 'PRJ-DESIGN',
        name: 'Website',
        statusId: projectStatus.id,
        status: ProjectStatusEnum.ACTIVE,
        ownerId: ids.owner,
        managerId: ids.manager,
        createdBy: ids.owner,
      })
    ).id;
    for (const [who, role] of [['manager', 'MANAGER'], ['employee', 'MEMBER'], ['colleague', 'MEMBER']] as const) {
      await M.ProjectMember.create({ organizationId: orgA, projectId, userId: ids[who], roleInProject: role });
    }

    const { draftUploadGuard } = await import('../middlewares/draft-upload-guard');
    const app = express();
    app.use(express.json());
    app.use('/uploads', draftUploadGuard, express.static(uploadDir));
    app.use('/api', (await import('../middlewares/review-cache.middleware')).clearReviewCacheAfterWrites);
    app.use('/api/projects', (await import('../routes/project.routes')).default);
    app.use('/api/approvals', (await import('../routes/approvals.routes')).default);
    app.use('/api/users', (await import('../routes/user.routes')).default);
    app.use('/api/roles', (await import('../routes/role.routes')).default);
    app.use('/api/notifications', (await import('../routes/notification.routes')).default);
    app.use('/api', (await import('../routes/task.routes')).default);
    app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ message: err.message });
    });
    server = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await db?.close().catch(() => undefined);
    if (restrictedRole) await owner?.close().catch(() => undefined);
    if (created) await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
    if (created && restrictedRole) await admin.query(`DROP ROLE IF EXISTS "${restrictedRole}"`);
    await admin?.close().catch(() => undefined);
    fs.rmSync(uploadDir, { recursive: true, force: true });
    process.env = originalEnv;
  });

  describe('a draft is private to its author', () => {
    let taskId: string;
    let d: { id: string; versionId: string };

    beforeAll(async () => {
      taskId = await newTask();
      d = await draft('employee', taskId, 'secretdraft');
    });

    it('shows the author a Draft, with no public file address', async () => {
      const [mine] = await list('employee', taskId);
      expect(mine.latestVersion.approvalStatus).toBe(DeliverableApprovalState.DRAFT);
      expect(mine.latestVersion.url).toContain(`/versions/${d.versionId}/download`);
    });

    it.each(['owner', 'manager'] as const)('hides it from the %s in every design route', async (who) => {
      expect(await list(who, taskId)).toEqual([]);
      await expect(designs.getDeliverable(...actor(who), taskId, d.id)).rejects.toThrow('Deliverable not found');
      await expect(designs.listVersions(...actor(who), taskId, d.id)).rejects.toThrow('Deliverable not found');
      await expect(designs.getVersion(...actor(who), taskId, d.id, d.versionId)).rejects.toThrow('Deliverable not found');
      await expect(designs.downloadVersion(...actor(who), taskId, d.id, d.versionId)).rejects.toThrow('Deliverable not found');
      await expect(annotations.listAnnotations(...actor(who), taskId, d.id, d.versionId)).rejects.toThrow('Deliverable not found');
      await expect(designs.removeDraft(...actor(who), taskId, d.id)).rejects.toThrow('Deliverable not found');
      await expect(designs.deleteDeliverable(...actor(who), taskId, d.id)).rejects.toThrow('Deliverable not found');
    });

    it('hides it from a project colleague', async () => {
      expect(await list('colleague', taskId)).toEqual([]);
    });

    it('refuses direct API calls for its file and for decisions', async () => {
      const url = `/api/tasks/${taskId}/deliverables/${d.id}/versions/${d.versionId}`;
      expect((await api('owner', 'GET', url)).status).toBe(404);
      expect((await api('owner', 'GET', `${url}/download`)).status).toBe(404);
      expect((await api('manager', 'POST', `${url}/approve`, {})).status).toBe(404);
      await expect(approve('owner', taskId, d)).rejects.toThrow('Version not found');
    });

    it('is not served as a static upload', async () => {
      const row = await versionRow(d.versionId);
      const res = await fetch(`${base}/uploads/${row.storageKey}`);
      expect(res.status).toBe(404);
      expect((await fetch(`${base}/uploads//${row.storageKey}`)).status).toBe(404);
    });

    it('stays out of Approvals, File & Assets, file search and counts', async () => {
      const inbox = await approvals.listApprovals(AppRole.OWNER, ids.owner, orgA, { limit: 100 });
      expect(inbox.items.filter((i: any) => i.taskId === taskId)).toEqual([]);
      expect((await files.listFilesForTask(orgA, taskId, null)).files).toEqual([]);
      expect(await files.searchFiles(orgA, 'secretdraft', null, null)).toEqual([]);
      expect((await files.listFilesAssets(orgA, { search: 'secretdraft' }, null)).data).toEqual([]);
      const { tasks } = await files.listTasksForProject(orgA, projectId, null);
      expect(tasks.find((t: any) => t.id === taskId)).toMatchObject({ fileCount: 0, imageCount: 0, documentCount: 0 });
      const { projects } = await files.listProjectsForAssets(orgA, null);
      expect(projects.find((p: any) => p.id === projectId)?.fileCount).toBe(0);
    });

    it('writes no history entry and sends no notification', async () => {
      await settle();
      const page = await reviews.getTaskReviewPage(...actor('owner'), taskId);
      expect(JSON.stringify(page.activityTimeline)).not.toContain('secretdraft');
      expect(await M.ActivityLog.count({ where: { taskId } })).toBe(0);
      expect(await M.Notification.count({ where: { taskId } })).toBe(0);
    });

    it('cannot take comments, which would reveal it', async () => {
      await expect(
        annotations.createAnnotation(...actor('employee'), taskId, d.id, d.versionId, { x: 0.5, y: 0.5, comment: 'hi' }),
      ).rejects.toThrow('Comments can be added once the design is submitted');
    });

    it('does not become visible to someone who takes the task over', async () => {
      await M.Task.update({ assigneeId: ids.manager }, { where: { id: taskId } });
      expect(await list('manager', taskId)).toEqual([]);
      await M.Task.update({ assigneeId: ids.employee }, { where: { id: taskId } });
    });

    it('can be replaced, keeping one draft, and removed by its author', async () => {
      const replacement = await upload('employee', taskId, d.id, 'replacement.png');
      expect(replacement.versionNumber).toBe(1);
      expect(await M.Version.count({ where: { deliverableId: d.id } })).toBe(1);
      await designs.removeDraft(...actor('employee'), taskId, d.id);
      expect(await M.Deliverable.count({ where: { id: d.id } })).toBe(0);
    });

    it('lets the Owner see a draft the Owner uploaded, and nobody else', async () => {
      const own = await newTask(null, 'Owner work');
      await draft('owner', own, 'ownersketch');
      expect(await list('owner', own)).toHaveLength(1);
      expect(await list('manager', own)).toEqual([]);
    });
  });

  describe('submission', () => {
    it('publishes the drafts and moves the task into review together, telling reviewers once', async () => {
      const taskId = await newTask();
      const a = await draft('employee', taskId, 'a');
      const b = await draft('employee', taskId, 'b');
      const link = await draft('employee', taskId, 'reference', false);

      await submit('employee', taskId);
      await settle();

      expect(await statusOf(taskId)).toBe(statusIds['Under Review']);
      for (const item of [a, b]) {
        const row = await versionRow(item.versionId);
        expect(row.approvalStatus).toBe(DeliverableApprovalState.PENDING_APPROVAL);
        expect(row.submittedBy).toBe(ids.employee);
      }
      expect((await versionRow(link.versionId)).approvalStatus).toBeNull();
      expect(await list('owner', taskId)).toHaveLength(3);

      const notices = await noticesFor(taskId, 'REVIEW_REQUESTED');
      const recipients = notices.map((n: any) => n.userId).sort();
      expect(recipients).toEqual([ids.owner, ids.manager].sort());

      await expect(submit('employee', taskId)).rejects.toThrow('Task is already under review');
    });

    it('freezes designs during the review', async () => {
      const taskId = await newTask();
      const a = await draft('employee', taskId, 'frozen');
      await submit('employee', taskId);
      await expect(upload('employee', taskId, a.id, 'swap.png')).rejects.toThrow('This task is under review');
      await expect(designs.createDeliverable(...actor('employee'), taskId, { name: 'late' })).rejects.toThrow(
        'This task is under review',
      );
      await expect(
        taskService.updateTask(AppRole.MANAGER, ids.manager, orgA, taskId, { statusId: statusIds['In Progress'] }),
      ).rejects.toThrow('This is under review');
    });

    it('refuses someone else while the assignee has unsubmitted designs, changing nothing', async () => {
      const taskId = await newTask();
      const a = await draft('employee', taskId, 'notyet');
      await expect(submit('manager', taskId)).rejects.toThrow('not submitted yet');
      expect(await statusOf(taskId)).toBe(statusIds.Assigned);
      expect((await versionRow(a.versionId)).approvalStatus).toBe(DeliverableApprovalState.DRAFT);
    });

    it('accepts exactly one of two simultaneous submissions', async () => {
      const taskId = await newTask();
      await draft('employee', taskId, 'double');
      const results = await Promise.allSettled([submit('employee', taskId), submit('employee', taskId)]);
      await settle();
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(await noticesFor(taskId, 'REVIEW_REQUESTED')).toHaveLength(2);
      const logs = await M.ActivityLog.findAll({ where: { taskId } });
      expect(logs.filter((l: any) => l.details?.transition === 'SUBMITTED_FOR_REVIEW')).toHaveLength(1);
    });

    it('never leaves a draft behind when an upload races the submission', async () => {
      for (let round = 0; round < 3; round++) {
        const taskId = await newTask();
        const a = await draft('employee', taskId, `race${round}`);
        const [uploaded] = await Promise.allSettled([
          upload('employee', taskId, a.id, 'racing.png'),
          submit('employee', taskId),
        ]);
        const left = await M.Version.count({
          where: { deliverableId: a.id, approvalStatus: DeliverableApprovalState.DRAFT },
        });
        // Either the upload landed first and was published, or it was refused.
        expect(left).toBe(0);
        if (uploaded.status === 'rejected') expect(String(uploaded.reason)).toContain('under review');
      }
    });
  });

  describe('decisions, revision and resubmission', () => {
    let taskId: string;
    let keep: { id: string; versionId: string };
    let redo: { id: string; versionId: string };
    let approvedAt: Date;

    beforeAll(async () => {
      taskId = await newTask();
      keep = await draft('employee', taskId, 'keep');
      redo = await draft('employee', taskId, 'redo');
      await submit('employee', taskId);
    });

    it('offers decisions to reviewers only, once submitted', async () => {
      const [mine] = await designs.listVersions(...actor('manager'), taskId, redo.id);
      expect(mine.canDecide).toBe(true);
      const [theirs] = await designs.listVersions(...actor('employee'), taskId, redo.id);
      expect(theirs.canDecide).toBe(false);
      await expect(approve('employee', taskId, redo)).rejects.toThrow('Forbidden');
    });

    it('keeps the task in review until the round is decided, then returns it', async () => {
      await designs.rejectVersion(...actor('owner'), taskId, redo.id, redo.versionId, 'Wrong colour');
      expect(await statusOf(taskId)).toBe(statusIds['Under Review']);
      await approve('manager', taskId, keep);
      expect(await statusOf(taskId)).toBe(statusIds.Assigned);
      approvedAt = (await versionRow(keep.versionId)).decidedAt;
    });

    it('keeps v2 private while reviewers still see the rejected v1 and its feedback', async () => {
      const v2 = await upload('employee', taskId, redo.id, 'redo-v2.png');
      expect(v2.versionNumber).toBe(2);

      const forOwner = (await list('owner', taskId)).find((x: any) => x.id === redo.id);
      expect(forOwner.latestVersion.versionNumber).toBe(1);
      expect(forOwner.latestVersion.approvalStatus).toBe(DeliverableApprovalState.REJECTED);
      expect(forOwner.latestVersion.decisionComment).toBe('Wrong colour');
      expect(await designs.listVersions(...actor('owner'), taskId, redo.id)).toHaveLength(1);
      await expect(designs.getVersion(...actor('owner'), taskId, redo.id, v2.id)).rejects.toThrow('Version not found');
      const inbox = await approvals.listApprovals(AppRole.OWNER, ids.owner, orgA, { limit: 100 });
      expect(inbox.items.find((i: any) => i.deliverableId === redo.id).latestVersion.versionNumber).toBe(1);

      const forAuthor = (await list('employee', taskId)).find((x: any) => x.id === redo.id);
      expect(forAuthor.latestVersion.approvalStatus).toBe(DeliverableApprovalState.DRAFT);
      expect(forAuthor.lastSubmittedVersion.decisionComment).toBe('Wrong colour');
    });

    it('refuses a decision before resubmission', async () => {
      const row = await M.Version.findOne({ where: { deliverableId: redo.id, versionNumber: 2 } });
      await expect(approve('owner', taskId, { id: redo.id, versionId: row.id })).rejects.toThrow('Version not found');
    });

    it('publishes v2 on resubmission and leaves the unchanged approval alone', async () => {
      await submit('employee', taskId);
      const forOwner = (await list('owner', taskId)).find((x: any) => x.id === redo.id);
      expect(forOwner.latestVersion.versionNumber).toBe(2);
      expect(forOwner.latestVersion.approvalStatus).toBe(DeliverableApprovalState.PENDING_APPROVAL);
      const unchanged = await versionRow(keep.versionId);
      expect(unchanged.approvalStatus).toBe(DeliverableApprovalState.APPROVED);
      expect(unchanged.decidedAt).toEqual(approvedAt);
      expect((await versionRow(redo.versionId)).approvalStatus).toBe(DeliverableApprovalState.REJECTED);
    });

    it('still needs every required design and the task approval to complete', async () => {
      await expect(reviews.approveTask(...actor('manager'), taskId)).rejects.toThrow('required deliverables');
      const row = await M.Version.findOne({ where: { deliverableId: redo.id, versionNumber: 2 } });
      const results = await Promise.allSettled([
        approve('manager', taskId, { id: redo.id, versionId: row.id }),
        designs.rejectVersion(...actor('owner'), taskId, redo.id, row.id, 'No'),
      ]);
      // Two reviewers deciding at once: one decision is recorded, the other is told it is too late.
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      if ((await versionRow(row.id)).approvalStatus === DeliverableApprovalState.APPROVED) {
        await reviews.approveTask(...actor('manager'), taskId);
        expect(await statusOf(taskId)).toBe(statusIds.Completed);
      }
    });
  });

  describe('records written before this change', () => {
    let taskId: string;
    let legacy: any;
    let rejected: any;
    let before: any[];

    async function legacyDesign(name: string, status: DeliverableApprovalState, comment: string | null) {
      const deliverable = await M.Deliverable.create({
        organizationId: orgA,
        taskId,
        name,
        requiresApproval: true,
        approvalStatus: status,
        latestVersionNumber: 1,
        sortOrder: 0,
        createdBy: ids.employee,
      });
      return M.Version.create({
        organizationId: orgA,
        deliverableId: deliverable.id,
        versionNumber: 1,
        deliveryType: 'DESIGN',
        originalName: `${name}.png`,
        storageKey: `aa/${name}.png`,
        approvalStatus: status,
        submittedBy: ids.employee,
        submittedAt: new Date('2026-10-01T10:00:00Z'),
        decidedBy: comment ? ids.manager : null,
        decisionComment: comment,
        decidedAt: comment ? new Date('2026-10-02T10:00:00Z') : null,
        uploadedBy: ids.employee,
      });
    }

    const snapshot = async () =>
      (await M.Version.findAll({ where: { id: [legacy.id, rejected.id] }, order: [['originalName', 'ASC']] })).map(
        (v: any) => v.toJSON(),
      );

    beforeAll(async () => {
      taskId = await newTask();
      legacy = await legacyDesign('legacypending', DeliverableApprovalState.PENDING_APPROVAL, null);
      rejected = await legacyDesign('legacyrejected', DeliverableApprovalState.REJECTED, 'Old feedback');
      before = await snapshot();
    });

    it('stay visible to reviewers as they were, and are not turned into drafts', async () => {
      const seen = await list('owner', taskId);
      expect(seen.map((x: any) => x.latestVersion.approvalStatus).sort()).toEqual(['PENDING_APPROVAL', 'REJECTED']);
    });

    it('cannot be decided outside a review round', async () => {
      const [v] = await designs.listVersions(...actor('owner'), taskId, legacy.deliverableId);
      expect(v.canDecide).toBe(false);
      await expect(designs.approveVersion(...actor('owner'), taskId, legacy.deliverableId, legacy.id)).rejects.toThrow(
        'not part of an active review',
      );
    });

    it('become decidable when the task is submitted, without their records changing', async () => {
      await submit('employee', taskId);
      expect(await snapshot()).toEqual(before);
      const [v] = await designs.listVersions(...actor('owner'), taskId, legacy.deliverableId);
      expect(v.canDecide).toBe(true);
    });
  });

  describe('delegated subtasks', () => {
    it('keeps the recipient draft private from the delegator, who reviews it once submitted', async () => {
      const parentId = await newTask('employee', 'Parent');
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, {
        title: 'Hero image',
        assigneeId: ids.recipient,
      });
      const d = await draft('recipient', sub.id, 'hero');
      expect(await list('employee', sub.id)).toEqual([]);
      expect(await list('owner', sub.id)).toEqual([]);

      await submit('recipient', sub.id);
      expect(await list('employee', sub.id)).toHaveLength(1);
      await approve('employee', sub.id, d);
      expect((await versionRow(d.versionId)).approvalStatus).toBe(DeliverableApprovalState.APPROVED);

      // Integrating into the parent makes a draft there; the Owner sees it only when the parent is submitted.
      const copy = await integration.integrateSubtaskDesign(...actor('employee'), sub.id, d.id, d.versionId);
      expect(await list('employee', parentId)).toHaveLength(1);
      expect((await list('owner', parentId)).map((x: any) => x.id)).not.toContain(copy.deliverableId);
      await submit('employee', parentId);
      expect((await list('owner', parentId)).map((x: any) => x.id)).toContain(copy.deliverableId);
    });

    it('does not let another project member move a delegated subtask to themselves', async () => {
      const parentId = await newTask('employee', 'Parent 2');
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, {
        title: 'Footer',
        assigneeId: ids.recipient,
      });
      await expect(
        subtasks.updateSubtask(...actor('colleague'), parentId, sub.id, { assigneeId: ids.colleague }),
      ).rejects.toThrow('Forbidden');
      await expect(
        subtasks.updateSubtask(...actor('employee'), parentId, sub.id, { statusId: statusIds['Under Review'] }),
      ).rejects.toThrow('Use "Submit for review"');
    });
  });

  describe('what an employee may do through the API', () => {
    it('cannot create or delete projects', async () => {
      expect((await api('employee', 'POST', '/api/projects', { name: 'Mine' })).status).toBe(403);
      expect((await api('employee', 'DELETE', `/api/projects/${projectId}`)).status).toBe(403);
    });

    it('cannot create, assign or reassign top-level tasks', async () => {
      const taskId = await newTask();
      const body = { title: 'Sneaky', deadline: '2030-01-01' };
      expect((await api('employee', 'POST', `/api/projects/${projectId}/tasks`, body)).status).toBe(403);
      expect((await api('employee', 'PATCH', `/api/tasks/${taskId}`, { assigneeId: ids.colleague })).status).toBe(403);
      expect((await api('employee', 'DELETE', `/api/tasks/${taskId}`)).status).toBe(403);
    });

    it('cannot create tasks even where an old record still names them as project manager', async () => {
      await M.Project.update({ managerId: ids.colleague }, { where: { id: projectId } });
      try {
        const body = { title: 'Stale manager', deadline: '2030-01-01' };
        expect((await api('colleague', 'POST', `/api/projects/${projectId}/tasks`, body)).status).toBe(403);
      } finally {
        await M.Project.update({ managerId: ids.manager }, { where: { id: projectId } });
      }
    });

    it('cannot change their own role or permissions', async () => {
      expect((await api('employee', 'PATCH', `/api/users/${ids.employee}`, { roleId: 1 })).status).toBe(403);
      expect(
        (await api('employee', 'PATCH', `/api/users/${ids.employee}/permissions`, { roleId: 1, permissions: [] })).status,
      ).toBe(403);
      expect((await api('employee', 'PATCH', '/api/roles/1/permissions', { permissions: [] })).status).toBe(403);
    });

    it('still lets the project manager create a task', async () => {
      const res = await api('manager', 'POST', `/api/projects/${projectId}/tasks`, {
        title: 'Managed',
        deadline: '2030-01-01',
        assigneeId: ids.employee,
      });
      expect(res.status).toBe(201);
    });

    it('still lets an employee delegate a subtask of their own task', async () => {
      const taskId = await newTask();
      const res = await api('employee', 'POST', `/api/tasks/${taskId}/subtasks`, {
        title: 'Delegated',
        deadline: '2030-01-01',
        assigneeId: ids.recipient,
      });
      expect(res.status).toBe(201);
    });
  });

  describe('organization isolation', () => {
    it('shows another organization nothing, even with the right ids', async () => {
      const taskId = await newTask();
      const d = await draft('employee', taskId, 'tenant');
      await submit('employee', taskId);
      const url = `/api/tasks/${taskId}/deliverables/${d.id}/versions/${d.versionId}`;
      expect((await api('otherOwner', 'GET', `/api/tasks/${taskId}/deliverables`)).status).toBe(404);
      expect((await api('otherOwner', 'GET', `${url}/download`)).status).toBe(404);
      await expect(designs.approveVersion(AppRole.OWNER, ids.otherOwner, orgB, taskId, d.id, d.versionId)).rejects.toThrow(
        'Task not found',
      );
      const inbox = await approvals.listApprovals(AppRole.OWNER, ids.otherOwner, orgB, {});
      expect(inbox.items).toEqual([]);
    });
  });

  /** The files inside a zip archive, read from its central directory. */
  function unzip(archive: Buffer): Map<string, Buffer> {
    const entries = new Map<string, Buffer>();
    let end = archive.length - 22;
    while (end >= 0 && archive.readUInt32LE(end) !== 0x06054b50) end -= 1;
    const count = archive.readUInt16LE(end + 10);
    let at = archive.readUInt32LE(end + 16);
    for (let i = 0; i < count; i++) {
      const method = archive.readUInt16LE(at + 10);
      const size = archive.readUInt32LE(at + 20);
      const nameLength = archive.readUInt16LE(at + 28);
      const local = archive.readUInt32LE(at + 42);
      const name = archive.subarray(at + 46, at + 46 + nameLength).toString('utf8');
      const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
      const raw = archive.subarray(start, start + size);
      entries.set(name, method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw));
      at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
    }
    return entries;
  }

  async function exported(run: (sink: any) => Promise<void>): Promise<Map<string, Buffer>> {
    const sink = Object.assign(new PassThrough(), { setHeader: () => undefined });
    const chunks: Buffer[] = [];
    sink.on('data', (chunk: Buffer) => chunks.push(chunk));
    const finished = new Promise<void>((resolve) => sink.on('end', () => resolve()));
    await run(sink);
    await finished;
    return unzip(Buffer.concat(chunks));
  }

  const idsIn = (zip: Map<string, Buffer>, name: string): string[] =>
    JSON.parse(zip.get(name)!.toString('utf8')).map((row: any) => row.id);
  const holdsFile = (zip: Map<string, Buffer>, versionId: string) =>
    [...zip.keys()].some((name) => name.startsWith(`files/deliverables/${versionId}-`));

  describe('what an export contains', () => {
    let sent: { id: string; versionId: string };
    let hidden: { id: string; versionId: string };
    let ownerSketch: { id: string; versionId: string };

    beforeAll(async () => {
      const submitted = await newTask();
      sent = await draft('employee', submitted, 'exportsent');
      await submit('employee', submitted);
      hidden = await draft('employee', await newTask(), 'exporthidden');
      ownerSketch = await draft('owner', await newTask(null, 'Owner export'), 'exportowner');
    });

    it('leaves every unsubmitted draft out of the organization export, records and files alike', async () => {
      const zip = await exported((sink) => exporter.streamOrganizationExport(orgA, 'Tenant A', sink));
      const versions = idsIn(zip, 'deliverable-versions.json');
      expect(versions).toContain(sent.versionId);
      expect(versions).not.toContain(hidden.versionId);
      expect(versions).not.toContain(ownerSketch.versionId);
      expect(idsIn(zip, 'deliverables.json')).toContain(sent.id);
      expect(idsIn(zip, 'deliverables.json')).not.toContain(hidden.id);
      expect(holdsFile(zip, sent.versionId)).toBe(true);
      expect(holdsFile(zip, hidden.versionId)).toBe(false);
      expect(holdsFile(zip, ownerSketch.versionId)).toBe(false);
      expect(zip.get('deliverables.json')!.toString('utf8')).not.toContain('exporthidden');
    });

    it('gives a person their own drafts in their personal export, and nobody else theirs', async () => {
      const mine = await exported((sink) => exporter.streamUserExport(ids.employee, 'employee@design.test', sink));
      expect(idsIn(mine, 'deliverable-versions.json')).toContain(hidden.versionId);
      expect(holdsFile(mine, hidden.versionId)).toBe(true);
      expect(idsIn(mine, 'deliverable-versions.json')).not.toContain(ownerSketch.versionId);

      const owners = await exported((sink) => exporter.streamUserExport(ids.owner, 'owner@design.test', sink));
      expect(idsIn(owners, 'deliverable-versions.json')).not.toContain(hidden.versionId);
      expect(holdsFile(owners, hidden.versionId)).toBe(false);
    });
  });

  describe('completing a subtask cannot skip approval', () => {
    let parentId: string;

    async function delegated(title: string): Promise<string> {
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, { title, assigneeId: ids.recipient });
      return sub.id;
    }
    const tick = (subId: string, completed: boolean) =>
      subtasks.updateSubtask(...actor('employee'), parentId, subId, { completed });

    /** Every way a plain edit could complete the subtask, each refused with the status left alone. */
    async function everyRouteRefused(subId: string) {
      const before = await statusOf(subId);
      const completed = statusIds.Completed;
      await expect(tick(subId, true)).rejects.toThrow();
      await expect(
        subtasks.updateSubtask(...actor('employee'), parentId, subId, { statusId: completed }),
      ).rejects.toThrow();
      await expect(
        subtasks.updateSubtask(...actor('employee'), parentId, subId, { progress: 100 }),
      ).rejects.toThrow();
      await expect(taskService.updateTask(...actor('owner'), subId, { statusId: completed })).rejects.toThrow();
      await expect(taskService.updateTask(...actor('owner'), subId, { progress: 100 })).rejects.toThrow();
      await expect(taskService.updateTask(...actor('recipient'), subId, { statusId: completed })).rejects.toThrow();

      const checkbox = await api('employee', 'PATCH', `/api/tasks/${parentId}/subtasks/${subId}`, { completed: true });
      expect(checkbox.status).toBe(400);
      const direct = await api('owner', 'PATCH', `/api/tasks/${subId}`, { statusId: completed });
      expect(direct.status).toBe(400);
      expect(await statusOf(subId)).toBe(before);
    }

    beforeAll(async () => {
      parentId = await newTask('employee', 'Completion parent');
    });

    it('is refused at every stage until the review approves it', async () => {
      const subId = await delegated('Needs approval');
      const design = await draft('recipient', subId, 'gate');
      await everyRouteRefused(subId); // unsubmitted

      await submit('recipient', subId);
      await everyRouteRefused(subId); // pending

      await designs.requestChangesVersion(...actor('owner'), subId, design.id, design.versionId, 'Adjust');
      await everyRouteRefused(subId); // changes requested

      const second = await upload('recipient', subId, design.id, 'gate-v2.png');
      await submit('recipient', subId);
      await designs.rejectVersion(...actor('owner'), subId, design.id, second.id, 'No');
      await everyRouteRefused(subId); // rejected

      const third = await upload('recipient', subId, design.id, 'gate-v3.png');
      await submit('recipient', subId);
      await approve('owner', subId, { id: design.id, versionId: third.id });
      await everyRouteRefused(subId); // designs approved, subtask not yet approved

      await reviews.approveTask(...actor('owner'), subId);
      expect(await statusOf(subId)).toBe(statusIds.Completed);

      // Reviewed work is reopened only through Reopen.
      await expect(tick(subId, false)).rejects.toThrow('Only the Owner can reopen it');
      await reviews.rejectTask(...actor('owner'), subId, 'One more change');
      expect(await statusOf(subId)).toBe(statusIds.Assigned);
    });

    it('still lets a subtask with no review requirement be ticked and unticked', async () => {
      const subId = await delegated('Plain work');
      await tick(subId, true);
      expect(await statusOf(subId)).toBe(statusIds.Completed);
      await tick(subId, false);
      expect(await statusOf(subId)).not.toBe(statusIds.Completed);
      await subtasks.updateSubtask(...actor('employee'), parentId, subId, { progress: 100 });
    });

    it('holds a parent task to its design approvals too, whoever completes it', async () => {
      const withDesign = await newTask('employee', 'Parent with design');
      await draft('employee', withDesign, 'parentgate');
      await expect(
        taskService.updateTask(...actor('owner'), withDesign, { statusId: statusIds.Completed }),
      ).rejects.toThrow('designs that need approval');
      expect(await statusOf(withDesign)).toBe(statusIds.Assigned);

      const plain = await newTask('employee', 'Parent without design');
      await taskService.updateTask(...actor('owner'), plain, { statusId: statusIds.Completed });
      expect(await statusOf(plain)).toBe(statusIds.Completed);
    });
  });

  describe('review status integrity', () => {
    it('does not let anyone, the Owner included, edit a task out of review', async () => {
      const taskId = await newTask();
      const design = await draft('employee', taskId, 'integrity');
      await submit('employee', taskId);
      for (const statusId of [statusIds['In Progress'], statusIds.Assigned, statusIds.Completed]) {
        await expect(taskService.updateTask(...actor('owner'), taskId, { statusId })).rejects.toThrow();
      }
      expect((await api('owner', 'PATCH', `/api/tasks/${taskId}`, { statusId: statusIds.Assigned })).status).toBe(400);
      expect(await statusOf(taskId)).toBe(statusIds['Under Review']);
      expect((await versionRow(design.versionId)).approvalStatus).toBe(DeliverableApprovalState.PENDING_APPROVAL);
    });

    it('keeps a subtask in review when a saved form or an unticked box arrives', async () => {
      const parentId = await newTask('employee', 'Stale form parent');
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, {
        title: 'Stale',
        assigneeId: ids.recipient,
      });
      await submit('recipient', sub.id);
      await subtasks.updateSubtask(...actor('employee'), parentId, sub.id, {
        title: 'Stale, renamed',
        statusId: statusIds.Assigned,
      });
      await subtasks.updateSubtask(...actor('employee'), parentId, sub.id, { completed: false });
      expect(await statusOf(sub.id)).toBe(statusIds['Under Review']);
    });

    it('can decide a task that is under review without a submission record', async () => {
      // Older data: the status was set by a direct edit. It must not be stranded now that edits cannot move it.
      const approved = await newTask();
      const returned = await newTask();
      await M.Task.update({ statusId: statusIds['Under Review'] }, { where: { id: [approved, returned] } });
      await reviews.approveTask(...actor('owner'), approved);
      expect(await statusOf(approved)).toBe(statusIds.Completed);
      await reviews.rejectTask(...actor('owner'), returned, 'Please redo');
      expect(await statusOf(returned)).toBe(statusIds.Assigned);
    });
  });

  describe('every view agrees that returned work needs revision', () => {
    it('flags it in task lists, subtask lists and the detail page, until it is resubmitted', async () => {
      const parentId = await newTask('employee', 'Revision parent');
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, {
        title: 'Revision sub',
        assigneeId: ids.recipient,
      });
      const flags = async () => {
        const global = await taskService.getGlobalTasks(...actor('owner'), { type: 'ALL', page: 1, limit: 100 });
        const byProject = await taskService.getTasksByProject(...actor('owner'), projectId, { page: 1, limit: 100 });
        const subtaskRows = await subtasks.listSubtasks(...actor('owner'), parentId);
        return [
          global.tasks.find((t: any) => t.id === parentId).needsRevision,
          global.tasks.find((t: any) => t.id === sub.id).needsRevision,
          byProject.tasks.find((t: any) => t.id === parentId).needsRevision,
          subtaskRows.find((t: any) => t.id === sub.id).needsRevision,
          (await reviews.getTaskReviewPage(...actor('owner'), parentId)).needsRevision,
        ];
      };
      expect(await flags()).toEqual([false, false, false, false, false]);

      await submit('employee', parentId);
      await submit('recipient', sub.id);
      await reviews.rejectTask(...actor('owner'), parentId, 'Redo');
      await reviews.rejectTask(...actor('owner'), sub.id, 'Redo');
      expect(await flags()).toEqual([true, true, true, true, true]);

      await submit('employee', parentId);
      await submit('recipient', sub.id);
      expect(await flags()).toEqual([false, false, false, false, false]);
    });
  });

  async function newProject(name: string, managerId = ids.manager): Promise<string> {
    const projectStatus = await M.ProjectStatus.findOne({ where: { organizationId: orgA, isDefault: true } });
    const project = await M.Project.create({
      organizationId: orgA,
      projectCode: `PRJ-${crypto.randomBytes(4).toString('hex')}`,
      name,
      statusId: projectStatus!.id,
      status: ProjectStatusEnum.ACTIVE,
      ownerId: ids.owner,
      managerId,
      createdBy: ids.owner,
    });
    return project.id;
  }

  describe('completing and reopening a project', () => {
    let id: string;
    let taskId: string;
    let subId: string;
    let design: { id: string; versionId: string };

    const setStatus = (who: Who | 'otherOwner', body: Record<string, unknown>, projectToChange = id) =>
      api(who, 'PATCH', `/api/projects/${projectToChange}`, body);
    const stored = async () => (await M.Project.findByPk(id))!;

    beforeAll(async () => {
      id = await newProject('Lifecycle');
      taskId = await newTask('employee', 'Open task', id);
      subId = (await subtasks.createSubtask(...actor('employee'), taskId, { title: 'Open subtask' })).id;
      design = await draft('employee', taskId, 'lifecycle');
      await submit('employee', taskId);
    });

    it('is refused while a task, a subtask or an approval is outstanding, and says which', async () => {
      const res = await setStatus('owner', { status: 'COMPLETED' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('PROJECT_COMPLETION_BLOCKED');
      expect(res.body.message).toContain('Complete 1 task: "Open task"');
      expect(res.body.message).toContain('Complete 1 subtask: "Open subtask"');
      expect(res.body.message).toContain('Decide 1 design awaiting approval');
      expect(res.body.blockers.tasks).toHaveLength(2);
      expect(res.body.blockers.approvals).toHaveLength(1);
      expect((await stored()).status).toBe('ACTIVE');
    });

    it('cannot be bypassed with a custom completed status or a completion date', async () => {
      const finished = await M.ProjectStatus.create({
        organizationId: orgA,
        name: 'Finished',
        color: '#000000',
        sortOrder: 9,
        isCompleted: true,
        createdBy: ids.owner,
      });
      expect((await setStatus('owner', { statusId: finished.id })).status).toBe(409);
      expect((await setStatus('owner', { actualCompletionDate: '2026-01-01' })).status).toBe(200);
      expect((await stored()).actualCompletionDate).toBeNull();
    });

    it('is refused to employees, to a manager of another project and to another organization', async () => {
      expect((await setStatus('employee', { status: 'COMPLETED' })).status).toBe(403);
      const ownersProject = await newProject('Owner run', ids.owner);
      expect((await setStatus('manager', { status: 'COMPLETED' }, ownersProject)).status).toBe(403);
      expect((await setStatus('otherOwner', { status: 'COMPLETED' })).status).toBe(404);
    });

    it('succeeds once everything is done, and the list shows it', async () => {
      await approve('owner', taskId, design);
      await reviews.approveTask(...actor('owner'), taskId);
      await subtasks.updateSubtask(...actor('owner'), taskId, subId, { completed: true });

      expect((await setStatus('manager', { status: 'COMPLETED' })).status).toBe(200);
      expect((await stored()).status).toBe('COMPLETED');
      expect((await stored()).actualCompletionDate).not.toBeNull();
      const listed = await api('owner', 'GET', '/api/projects?limit=100');
      expect(listed.body.data.projects.find((p: any) => p.id === id).status).toBe('COMPLETED');
    });

    it('says a completed project is already completed', async () => {
      const res = await setStatus('owner', { status: 'COMPLETED' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('This project is already completed.');
    });

    it('is reopened by an authorized person without touching tasks or approvals', async () => {
      const before = (await versionRow(design.versionId)).toJSON();
      expect((await setStatus('employee', { status: 'ACTIVE' })).status).toBe(403);
      expect((await setStatus('manager', { status: 'ACTIVE' })).status).toBe(200);
      expect((await stored()).status).toBe('ACTIVE');
      expect((await stored()).actualCompletionDate).toBeNull();
      expect(await statusOf(taskId)).toBe(statusIds.Completed);
      expect(await statusOf(subId)).toBe(statusIds.Completed);
      expect((await versionRow(design.versionId)).toJSON()).toEqual(before);
    });

    it('records one completion when two requests arrive together', async () => {
      const empty = await newProject('Race');
      const results = await Promise.all([
        setStatus('owner', { status: 'COMPLETED' }, empty),
        setStatus('owner', { status: 'COMPLETED' }, empty),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    });
  });

  describe('the asset library', () => {
    let id: string;
    let taskId: string;
    const made: Record<string, { id: string; versionId: string }> = {};

    async function named(key: string, fileName: string, requiresApproval = true) {
      const d = await designs.createDeliverable(...actor('employee'), taskId, { name: key, requiresApproval });
      const v = await upload('employee', taskId, d.id as string, fileName);
      made[key] = { id: d.id as string, versionId: v.id as string };
    }
    const libraryNames = async () =>
      (await files.listFilesForTask(orgA, taskId, null)).files.map((f: any) => f.originalName).sort();
    const FIRST_ROUND = ['brief.pdf', 'keep.png', 'plain.png', 'same.png', 'same.png'];

    beforeAll(async () => {
      id = await newProject('Library');
      taskId = await newTask('employee', 'Carousel', id);
      await named('keep', 'keep.png');
      await named('rejected', 'turneddown.png');
      await named('changes', 'rework.png');
      await named('pending', 'waiting.png');
      await named('sameOne', 'same.png');
      await named('sameTwo', 'same.png');
      await named('plain', 'plain.png', false);
      const { TaskAttachment } = await import('../models/task-attachment.model');
      await TaskAttachment.create({
        organizationId: orgA,
        taskId,
        originalName: 'brief.pdf',
        mimeType: 'application/pdf',
        fileSize: 10,
        storageKey: 'aa/brief.pdf',
        attachmentType: 'FILE',
        uploadedBy: ids.employee,
      } as any);
      await submit('employee', taskId);
      for (const key of ['keep', 'sameOne', 'sameTwo']) await approve('owner', taskId, made[key]);
      await designs.rejectVersion(...actor('owner'), taskId, made.rejected.id, made.rejected.versionId, 'Off brand');
      await designs.requestChangesVersion(...actor('owner'), taskId, made.changes.id, made.changes.versionId, 'Crop');
      await named('draftOnly', 'unsent.png').catch(() => undefined); // refused during the review
    });

    it('lists approved and no-approval designs and attachments, keeping same-named designs apart', async () => {
      expect(await libraryNames()).toEqual(FIRST_ROUND);
      const listed = (await files.listFilesForTask(orgA, taskId, null)).files.map((f: any) => f.id);
      expect(listed).toEqual(expect.arrayContaining([made.sameOne.versionId, made.sameTwo.versionId]));
    });

    it('counts the same files on every screen', async () => {
      const task = (await files.listTasksForProject(orgA, id, null)).tasks.find((t: any) => t.id === taskId);
      expect(task).toMatchObject({ fileCount: 5, imageCount: 4, documentCount: 1 });
      const card = (await files.listProjectsForAssets(orgA, null)).projects.find((p: any) => p.id === id);
      expect(card).toMatchObject({ fileCount: 5, imageCount: 4, documentCount: 1 });
      const projectsPage = await api('owner', 'GET', '/api/projects?limit=100');
      expect(projectsPage.body.data.projects.find((p: any) => p.id === id).fileCount).toBe(5);
      const all = await files.listFilesAssets(orgA, { projectId: id, limit: 50 }, null);
      expect(all.pagination.total).toBe(5);
      expect(all.summary.total).toBe(5);
    });

    it('keeps rejected and pending designs out of search', async () => {
      for (const hidden of ['turneddown', 'rework', 'waiting']) {
        expect(await files.searchFiles(orgA, hidden, null, null)).toEqual([]);
      }
      expect(await files.searchFiles(orgA, 'same.png', null, null)).toHaveLength(2);
    });

    it('keeps the approved version until a replacement is approved', async () => {
      await approve('owner', taskId, made.pending); // the round is decided and the task returns
      const keepV2 = await upload('employee', taskId, made.keep.id, 'keep-v2.png');
      const sameV2 = await upload('employee', taskId, made.sameOne.id, 'same-v2.png');
      expect(await libraryNames()).toEqual([...FIRST_ROUND, 'waiting.png'].sort());

      await submit('employee', taskId);
      expect(await libraryNames()).toContain('keep.png');
      expect(await libraryNames()).not.toContain('keep-v2.png');

      await designs.rejectVersion(...actor('owner'), taskId, made.sameOne.id, sameV2.id, 'Keep the first');
      await approve('owner', taskId, { id: made.keep.id, versionId: keepV2.id });
      const now = await libraryNames();
      expect(now).toContain('keep-v2.png');
      expect(now).not.toContain('keep.png');
      expect(now).not.toContain('same-v2.png');
      expect(now.filter((name: string) => name === 'same.png')).toHaveLength(2);
    });

    it('leaves the review history complete', async () => {
      const history = await designs.listVersions(...actor('owner'), taskId, made.keep.id);
      expect(history.map((v: any) => v.versionNumber)).toEqual([1, 2]);
      const [turnedDown] = await designs.listVersions(...actor('owner'), taskId, made.rejected.id);
      expect(turnedDown.decisionComment).toBe('Off brand');
    });

    it('shows another organization nothing', async () => {
      await expect(files.listFilesForTask(orgB, taskId, null)).rejects.toThrow('Task not found');
      const library = await import('../services/asset-library');
      expect((await library.countProjectFiles(orgB, [id], null)).get(id)?.fileCount).toBe(0);
    });
  });

  const longAgo = () => new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
  const age = (versionIds: string[]) =>
    M.Version.update(
      { submittedAt: longAgo(), decidedAt: longAgo() },
      { where: { id: versionIds }, silent: true },
    );

  describe('file retention', () => {
    let retention: any;
    let store: any;
    let Expiration: any;
    let taskId: string;
    let d: { id: string; versionId: string };
    let approved: string;
    let rejectedKey: string;
    let approvedKey: string;

    const eligibleIds = async (options: Record<string, unknown> = {}) =>
      (await retention.retentionReport({ organizationId: orgA, ...options })).eligible.flatMap((f: any) =>
        f.versions.map((v: any) => v.id),
      );
    const enable = () => (process.env.DESIGN_RETENTION_CLEANUP_ENABLED = 'true');

    beforeAll(async () => {
      retention = await import('../services/design-retention.service');
      store = await import('../services/design-storage');
      Expiration = (await import('../models/design-file-expiration.model')).DesignFileExpiration;
      taskId = await newTask('employee', 'Retention');
      d = await draft('employee', taskId, 'retained');
      await submit('employee', taskId);
      await annotations.createAnnotation(...actor('owner'), taskId, d.id, d.versionId, {
        x: 0.2,
        y: 0.3,
        comment: 'Move the logo',
      });
      await designs.rejectVersion(...actor('owner'), taskId, d.id, d.versionId, 'Wrong palette');
      approved = (await upload('employee', taskId, d.id, 'retained-v2.png')).id;
      await submit('employee', taskId);
      await approve('owner', taskId, { id: d.id, versionId: approved });
      rejectedKey = (await versionRow(d.versionId)).storageKey;
      approvedKey = (await versionRow(approved)).storageKey;
    });

    afterAll(() => {
      delete process.env.DESIGN_RETENTION_CLEANUP_ENABLED;
    });

    it('keeps everything on a task under review, and anything newer than the period', async () => {
      expect(await eligibleIds()).not.toContain(d.versionId);
      await age([d.versionId, approved]);
      expect(await eligibleIds()).not.toContain(d.versionId); // the task is still under review
      await reviews.approveTask(...actor('owner'), taskId);
      expect(await eligibleIds({ retentionDays: 60 })).not.toContain(d.versionId);
    });

    it('reports the superseded rejected file in a dry run that changes nothing', async () => {
      const report = await retention.retentionReport({ organizationId: orgA });
      const listed = report.eligible.flatMap((f: any) => f.versions.map((v: any) => v.id));
      expect(listed).toContain(d.versionId);
      expect(listed).not.toContain(approved);
      expect(report.retentionDays).toBe(30);
      expect(report.confirmed.files).toBe(1);
      expect(report.confirmed.bytes).toBe(fs.statSync(store.privatePathOf(rejectedKey)).size);
      expect(report.confirmed.privateBytes).toBe(report.confirmed.bytes);
      expect(report.driveUnverified).toEqual({ files: 0, estimatedBytes: 0 });
      expect(report.missingOnServer).toBe(0);
      expect(report).not.toHaveProperty('reclaimableBytes');
      expect(report.excluded.APPROVED).toBeGreaterThan(0);
      expect(await Expiration.count()).toBe(0);
      expect(fs.existsSync(store.privatePathOf(rejectedKey))).toBe(true);
    });

    it('does not call space reclaimable when the file is not on the server', async () => {
      const file = store.privatePathOf(rejectedKey);
      fs.renameSync(file, `${file}.aside`);
      try {
        const report = await retention.retentionReport({ organizationId: orgA });
        expect(report.confirmed).toEqual({ files: 0, bytes: 0, privateBytes: 0, localBytes: 0 });
        expect(report.missingOnServer).toBe(1);
      } finally {
        fs.renameSync(`${file}.aside`, file);
      }
    });

    it('does not delete anything while cleanup is disabled, which is the default', async () => {
      await expect(retention.runRetentionCleanup({ organizationId: orgA })).rejects.toThrow('cleanup is disabled');
      expect((await import('../jobs/design-retention.job')).startDesignRetentionJob()).toBe(false);
      expect(fs.existsSync(store.privatePathOf(rejectedKey))).toBe(true);
    });

    it('protects a file that another design or an attachment also uses', async () => {
      const other = await M.Deliverable.create({
        organizationId: orgA,
        taskId,
        name: 'shares the file',
        requiresApproval: true,
        approvalStatus: DeliverableApprovalState.APPROVED,
        latestVersionNumber: 1,
        createdBy: ids.employee,
      });
      const copy = await M.Version.create({
        organizationId: orgA,
        deliverableId: other.id,
        versionNumber: 1,
        deliveryType: 'DESIGN',
        originalName: 'copy.png',
        storageKey: rejectedKey,
        approvalStatus: DeliverableApprovalState.APPROVED,
        uploadedBy: ids.employee,
      });
      expect(await eligibleIds()).not.toContain(d.versionId);
      await copy.destroy();
      await other.destroy();

      const { TaskAttachment } = await import('../models/task-attachment.model');
      const attachment = await TaskAttachment.create({
        organizationId: orgA,
        taskId,
        originalName: 'shared.png',
        storageKey: rejectedKey,
        attachmentType: 'FILE',
        uploadedBy: ids.employee,
      } as any);
      expect(await eligibleIds()).not.toContain(d.versionId);
      await attachment.destroy();
      expect(await eligibleIds()).toContain(d.versionId);
    });

    it('reports nothing for another organization', async () => {
      const report = await retention.retentionReport({ organizationId: orgB });
      expect(report.eligible).toEqual([]);
      expect(report.excluded).toEqual({});
    });

    it('records a failed removal without calling the file expired, then succeeds on retry', async () => {
      enable();
      const file = store.privatePathOf(rejectedKey);
      fs.unlinkSync(file);
      fs.mkdirSync(file); // a folder cannot be removed as a file
      expect(await retention.runRetentionCleanup({ organizationId: orgA })).toMatchObject({ failed: 1, removed: 0 });
      const failed = await Expiration.findOne({ where: { versionId: d.versionId } });
      expect(failed.status).toBe('FAILED');
      const [stillThere] = await designs.listVersions(...actor('owner'), taskId, d.id);
      expect(stillThere.fileExpiredAt).toBeNull();

      fs.rmdirSync(file);
      fs.writeFileSync(file, 'old');
      expect(await retention.runRetentionCleanup({ organizationId: orgA })).toMatchObject({ failed: 0, removed: 1 });
      const record = await Expiration.findOne({ where: { versionId: d.versionId } });
      expect(record.status).toBe('DELETED');
      expect(record.attempts).toBe(2);
      expect(fs.existsSync(file)).toBe(false);
      expect(fs.existsSync(store.privatePathOf(approvedKey))).toBe(true);
    });

    it('keeps the version, feedback, comments and history, and says the file expired', async () => {
      const row = await versionRow(d.versionId);
      expect(row.decisionComment).toBe('Wrong palette');
      expect(row.storageKey).toBe(rejectedKey);
      expect(await annotations.listAnnotations(...actor('owner'), taskId, d.id, d.versionId)).toHaveLength(1);
      const history = await designs.listVersions(...actor('owner'), taskId, d.id);
      expect(history).toHaveLength(2);
      expect(history[0].fileExpiredAt).not.toBeNull();
      expect(history[0].url).toBeNull();
      expect(history[1].fileExpiredAt).toBeNull();

      const url = `/api/tasks/${taskId}/deliverables/${d.id}/versions/${d.versionId}/download`;
      const res = await api('owner', 'GET', url);
      expect(res.status).toBe(410);
      expect(res.body.message).toContain('retention policy');
      await expect(designs.downloadVersion(...actor('owner'), taskId, d.id, approved)).resolves.toHaveProperty(
        'filePath',
      );
      expect(await retention.runRetentionCleanup({ organizationId: orgA })).toMatchObject({ removed: 0, failed: 0 });
    });

    it('removes a legacy local upload only inside the uploads folder', async () => {
      const legacy = await M.Deliverable.create({
        organizationId: orgA,
        taskId,
        name: 'legacy local',
        requiresApproval: true,
        approvalStatus: DeliverableApprovalState.APPROVED,
        latestVersionNumber: 2,
        createdBy: ids.employee,
      });
      const make = (versionNumber: number, status: DeliverableApprovalState, storageKey: string) =>
        M.Version.create({
          organizationId: orgA,
          deliverableId: legacy.id,
          versionNumber,
          deliveryType: 'DESIGN',
          originalName: 'legacy.png',
          storageKey,
          approvalStatus: status,
          uploadedBy: ids.employee,
        });
      fs.mkdirSync(path.join(uploadDir, 'zz'), { recursive: true });
      for (const name of ['old.png', 'current.png']) fs.writeFileSync(path.join(uploadDir, 'zz', name), name);
      const old = await make(1, DeliverableApprovalState.REJECTED, 'zz/old.png');
      const current = await make(2, DeliverableApprovalState.APPROVED, 'zz/current.png');
      await age([old.id, current.id]);

      expect(await retention.runRetentionCleanup({ organizationId: orgA })).toMatchObject({ removed: 1 });
      expect(fs.existsSync(path.join(uploadDir, 'zz', 'old.png'))).toBe(false);
      expect(fs.existsSync(path.join(uploadDir, 'zz', 'current.png'))).toBe(true);
    });
  });

  describe('a completed project takes no new or reopened work', () => {
    const complete = (projectToComplete: string) =>
      api('owner', 'PATCH', `/api/projects/${projectToComplete}`, { status: 'COMPLETED' });
    const createTask = (inProject: string) =>
      api('manager', 'POST', `/api/projects/${inProject}/tasks`, { title: 'Late arrival', deadline: '2030-01-01' });
    const openTasks = (inProject: string) =>
      M.Task.count({ where: { projectId: inProject, statusId: Object.values(statusIds).filter((s) => s !== statusIds.Completed) } });

    /**
     * Holds the lock a completion holds, starts an operation, and completes the project only once that operation is
     * waiting. This is the exact interleaving that used to let work slip in.
     */
    async function duringCompletion(projectToComplete: string, operation: () => Promise<unknown>) {
      const tx = await db.transaction();
      await M.Project.findOne({ where: { id: projectToComplete }, transaction: tx, lock: tx.LOCK.UPDATE });
      let finished = false;
      const outcome = operation().then(
        () => 'saved',
        (err: Error) => err.message,
      );
      void outcome.then(() => (finished = true));
      await settle();
      const waited = !finished;
      await M.Project.update({ status: 'COMPLETED' }, { where: { id: projectToComplete }, transaction: tx });
      await tx.commit();
      return { waited, outcome: await outcome };
    }

    async function projectWithFinishedWork() {
      const id = await newProject('Finished work');
      const parentId = await newTask('employee', 'Done parent', id);
      const subId = (await subtasks.createSubtask(...actor('employee'), parentId, { title: 'Done sub' })).id;
      await subtasks.updateSubtask(...actor('employee'), parentId, subId, { completed: true });
      await taskService.updateTask(...actor('owner'), parentId, { statusId: statusIds.Completed });
      return { id, parentId, subId };
    }

    const REFUSED = 'This project is completed. Reopen the project before adding or reopening its tasks.';

    it('makes a task creation wait for the completion, then refuses it', async () => {
      const id = await newProject('Task race');
      const result = await duringCompletion(id, () =>
        taskService.createTask(...actor('manager'), id, { title: 'Slipping in', deadline: '2030-01-01' }),
      );
      expect(result).toEqual({ waited: true, outcome: REFUSED });
      expect(await M.Task.count({ where: { projectId: id } })).toBe(0);
    });

    it('does the same for a new subtask', async () => {
      const { id, parentId } = await projectWithFinishedWork();
      const result = await duringCompletion(id, () =>
        subtasks.createSubtask(...actor('employee'), parentId, { title: 'Slipping in' }),
      );
      expect(result).toEqual({ waited: true, outcome: REFUSED });
      expect(await M.Task.count({ where: { parentTaskId: parentId } })).toBe(1);
    });

    it('does the same for work being reopened, keeping its completed history', async () => {
      const first = await projectWithFinishedWork();
      const reopened = await duringCompletion(first.id, () =>
        reviews.rejectTask(...actor('owner'), first.parentId, 'Reopen'),
      );
      expect(reopened).toEqual({ waited: true, outcome: REFUSED });
      expect(await statusOf(first.parentId)).toBe(statusIds.Completed);

      const second = await projectWithFinishedWork();
      const unticked = await duringCompletion(second.id, () =>
        subtasks.updateSubtask(...actor('owner'), second.parentId, second.subId, { completed: false }),
      );
      expect(unticked).toEqual({ waited: true, outcome: REFUSED });
      expect(await statusOf(second.subId)).toBe(statusIds.Completed);

      const third = await projectWithFinishedWork();
      const edited = await duringCompletion(third.id, () =>
        taskService.updateTask(...actor('owner'), third.parentId, { statusId: statusIds['In Progress'] }),
      );
      expect(edited).toEqual({ waited: true, outcome: REFUSED });
      expect(await statusOf(third.parentId)).toBe(statusIds.Completed);
    });

    it('never ends with a completed project holding open work, however the two requests race', async () => {
      for (let round = 0; round < 8; round++) {
        const id = await newProject(`Free race ${round}`);
        const [completion, creation] = await Promise.all([complete(id), createTask(id)]);
        const done = (await M.Project.findByPk(id))!.status === 'COMPLETED';
        if (done) {
          expect(await openTasks(id)).toBe(0);
          expect(creation.status).not.toBe(201);
        } else {
          expect(creation.status).toBe(201);
          expect(completion.status).toBe(409);
        }
      }
    });

    it('accepts new work again only after an explicit reopen, and never by moving a task in', async () => {
      const id = await newProject('Closed');
      expect((await complete(id)).status).toBe(200);
      const refused = await createTask(id);
      expect(refused.status).toBe(400);
      expect(refused.body.message).toBe(REFUSED);

      const elsewhere = await newTask('employee', 'Elsewhere');
      const moved = await api('owner', 'PATCH', `/api/tasks/${elsewhere}`, { projectId: id });
      expect(moved.status).toBeGreaterThanOrEqual(400);
      expect((await M.Task.findByPk(elsewhere))!.projectId).toBe(projectId);

      expect((await api('owner', 'PATCH', `/api/projects/${id}`, { status: 'ACTIVE' })).status).toBe(200);
      expect((await createTask(id)).status).toBe(201);
    });
  });

  describe('project summary cards', () => {
    const summaryOf = async (who: Who | 'otherOwner') => {
      const res = await api(who, 'GET', '/api/projects/summary');
      expect(res.status).toBe(200);
      return res.body.data;
    };
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

    it('counts every project the viewer may open, not one page, and only that organization', async () => {
      const ownerBefore = await summaryOf('owner');
      const { createDefaultTaskStatuses } = await import('../services/task-status.service');
      const theirs = Object.fromEntries(
        (await createDefaultTaskStatuses(orgB, ids.otherOwner)).map((s) => [s.name, s.id]),
      );
      const projectStatus = await M.ProjectStatus.create({
        organizationId: orgB,
        name: 'Active',
        color: '#000000',
        sortOrder: 1,
        isDefault: true,
        createdBy: ids.otherOwner,
      });
      const make = async (extra: Record<string, unknown> = {}) =>
        (
          await M.Project.create({
            organizationId: orgB,
            projectCode: `PRJ-${crypto.randomBytes(4).toString('hex')}`,
            name: 'B project',
            statusId: projectStatus.id,
            status: 'ACTIVE',
            ownerId: ids.otherOwner,
            managerId: ids.otherOwner,
            createdBy: ids.otherOwner,
            ...extra,
          })
        ).id as string;

      for (let i = 0; i < 10; i++) await make(); // more than one page of the list
      const open = await make({ deadline: day(-3) });
      await make({ status: 'DELAYED' });
      await make({ status: 'ON_HOLD', deadline: day(3) });
      await make({ endDate: day(5) });
      const completed = await make({ status: 'COMPLETED', deadline: day(-3) });
      await make({ deadline: day(-3), archivedAt: new Date() });

      const work = async (inProject: string, statusName: string) =>
        (
          await M.Task.create({
            organizationId: orgB,
            projectId: inProject,
            title: 'B task',
            statusId: theirs[statusName],
            createdBy: ids.otherOwner,
            taskType: TaskType.TASK,
            priority: 'MEDIUM',
            progress: 0,
          })
        ).id as string;
      const design = (taskId: string, approvalStatus: DeliverableApprovalState | null) =>
        M.Deliverable.create({
          organizationId: orgB,
          taskId,
          name: 'B design',
          requiresApproval: true,
          approvalStatus,
          latestVersionNumber: approvalStatus ? 1 : null,
          createdBy: ids.otherOwner,
        });

      await work(open, 'Under Review');
      // A pending design on a task under review is part of that one review.
      await design(await work(open, 'Under Review'), DeliverableApprovalState.PENDING_APPROVAL);
      await design(await work(open, 'Assigned'), DeliverableApprovalState.PENDING_APPROVAL);
      await design(await work(open, 'Assigned'), null); // only a draft: nothing was submitted
      await work(completed, 'Under Review'); // nobody can decide it there

      expect(await summaryOf('otherOwner')).toEqual({
        activeProjects: 12,
        delayedProjects: 2,
        upcomingDeadlines: 2,
        // The two tasks under review in open projects. The pending design on a task that is not under review can be
        // decided by nobody, so it is in neither number.
        pendingApprovals: 2,
        designsAwaitingMyReview: 0,
        tabs: { ongoing: 14, completed: 1, archived: 1 },
      });
      expect(await summaryOf('owner')).toEqual(ownerBefore);
    });

    it('follows role permissions', async () => {
      expect(await summaryOf('outsider')).toEqual({
        tabs: { ongoing: 0, completed: 0, archived: 0 },
        activeProjects: 0,
        delayedProjects: 0,
        upcomingDeadlines: 0,
        pendingApprovals: 0,
        designsAwaitingMyReview: 0,
      });

      const managerBefore = await summaryOf('manager');
      const ownerBefore = await summaryOf('owner');
      const ownerRun = await newProject('Owner only', ids.owner);
      await M.Project.update({ deadline: day(-2) }, { where: { id: ownerRun } });
      expect((await summaryOf('manager')).delayedProjects).toBe(managerBefore.delayedProjects);
      expect((await summaryOf('owner')).delayedProjects).toBe(ownerBefore.delayedProjects + 1);

      // The Projects count is the reviews the viewer may decide, the same obligations the sidebar counts. A project member
      // who can open a review but has no decision right is not counted: visibility alone is not an obligation.
      const shared = await newProject('Shared');
      await M.ProjectMember.create({ organizationId: orgA, projectId: shared, userId: ids.colleague, roleInProject: 'MEMBER' });
      const colleagueBefore = (await summaryOf('colleague')).pendingApprovals;
      const ownerSharedBefore = (await summaryOf('owner')).pendingApprovals;
      const parentId = await newTask('employee', 'Shared parent', shared);
      const subId = (
        await subtasks.createSubtask(...actor('employee'), parentId, { title: 'Private sub', assigneeId: ids.recipient })
      ).id;
      await submit('recipient', subId);
      expect((await summaryOf('colleague')).pendingApprovals).toBe(colleagueBefore);
      expect((await summaryOf('owner')).pendingApprovals).toBe(ownerSharedBefore + 1);
      await submit('employee', parentId);
      expect((await summaryOf('colleague')).pendingApprovals).toBe(colleagueBefore);
      expect((await summaryOf('owner')).pendingApprovals).toBe(ownerSharedBefore + 2);
    });

    it('changes with project, task and approval actions', async () => {
      const before = await summaryOf('owner');
      const id = await newProject('Counted');
      await M.Project.update({ deadline: day(-1) }, { where: { id } });
      const taskId = await newTask('employee', 'Counted task', id);
      expect(await summaryOf('owner')).toMatchObject({
        activeProjects: before.activeProjects + 1,
        delayedProjects: before.delayedProjects + 1,
        pendingApprovals: before.pendingApprovals,
      });

      await submit('employee', taskId);
      expect((await summaryOf('owner')).pendingApprovals).toBe(before.pendingApprovals + 1);
      await reviews.approveTask(...actor('owner'), taskId);
      expect((await summaryOf('owner')).pendingApprovals).toBe(before.pendingApprovals);

      expect((await api('owner', 'PATCH', `/api/projects/${id}`, { status: 'COMPLETED' })).status).toBe(200);
      expect(await summaryOf('owner')).toMatchObject({
        activeProjects: before.activeProjects,
        delayedProjects: before.delayedProjects,
      });
    });
  });

  describe('project tabs, task creation choices and closed projects', () => {
    const COMPLETED_MESSAGE =
      'This project is completed. Reopen the project before adding or reopening its tasks.';
    const ARCHIVED_MESSAGE = 'This project is archived. Restore the project before adding tasks.';
    const createIn = (who: Who, inProject: string) =>
      api(who, 'POST', `/api/projects/${inProject}/tasks`, { title: 'New work', deadline: '2030-01-01' });
    const listed = async (who: Who | 'otherOwner', query: string) => {
      const res = await api(who, 'GET', `/api/projects?${query}`);
      expect(res.status).toBe(200);
      return res.body.data as { projects: any[]; pagination: { total: number } };
    };
    const idsIn = async (query: string) => (await listed('owner', `${query}&limit=500`)).projects.map((p) => p.id);
    const choicesFor = async (who: Who) => {
      const res = await api(who, 'GET', '/api/projects/task-creation-options');
      expect(res.status).toBe(200);
      return res.body.data as { projects: Array<{ id: string }>; emptyReason: string | null };
    };

    let deliveredStatusId = '';
    beforeAll(async () => {
      deliveredStatusId = (
        await M.ProjectStatus.create({
          organizationId: orgA,
          name: 'Delivered',
          color: '#000000',
          sortOrder: 10,
          isCompleted: true,
          createdBy: ids.owner,
        })
      ).id;
    });

    /** A project closed only through a custom status: its own status still says Active. */
    async function deliveredProject(name: string) {
      const id = await newProject(name);
      const taskId = await newTask('employee', `${name} task`, id);
      await M.Task.update({ statusId: statusIds.Completed }, { where: { id: taskId } });
      await M.Project.update({ statusId: deliveredStatusId }, { where: { id } });
      return { id, taskId };
    }

    it('closes the custom completed status loophole for tasks, subtasks and the lock', async () => {
      const { id, taskId } = await deliveredProject('Delivered work');

      const refused = await createIn('manager', id);
      expect(refused.status).toBe(400);
      expect(refused.body.message).toBe(COMPLETED_MESSAGE);
      await expect(
        subtasks.createSubtask(...actor('employee'), taskId, { title: 'Late' }),
      ).rejects.toThrow(COMPLETED_MESSAGE);
      const { lockOpenProject } = await import('../services/project-lock');
      await expect(db.transaction((tx) => lockOpenProject(orgA, id, tx))).rejects.toThrow(COMPLETED_MESSAGE);
      expect(await M.Task.count({ where: { projectId: id } })).toBe(1);

      expect(await idsIn('lifecycle=completed')).toContain(id);
      expect(await idsIn('lifecycle=ongoing')).not.toContain(id);
      expect((await api('owner', 'GET', `/api/projects/${id}`)).body.data.lifecycle).toBe('completed');
      expect((await api('owner', 'PATCH', `/api/projects/${id}`, { status: 'COMPLETED' })).status).toBe(409);
    });

    it('reopens such a project into an open status, keeping its work', async () => {
      const { id, taskId } = await deliveredProject('Delivered, reopened');
      const before = (await M.Task.findByPk(taskId))!.toJSON();

      expect((await api('employee', 'PATCH', `/api/projects/${id}`, { status: 'ACTIVE' })).status).toBe(403);
      expect((await api('manager', 'PATCH', `/api/projects/${id}`, { status: 'ACTIVE' })).status).toBe(200);

      expect((await M.Project.findByPk(id))!.statusId).not.toBe(deliveredStatusId);
      expect((await M.Task.findByPk(taskId))!.toJSON()).toEqual(before);
      expect(await idsIn('lifecycle=ongoing')).toContain(id);
      expect((await createIn('manager', id)).status).toBe(201);
    });

    it('takes no new tasks or subtasks while archived, and says so', async () => {
      const id = await newProject('Shelved');
      const taskId = await newTask('employee', 'Shelved task', id);
      expect((await api('owner', 'PATCH', `/api/projects/${id}`, { status: 'ARCHIVED' })).status).toBe(200);

      const refused = await createIn('manager', id);
      expect(refused.status).toBe(400);
      expect(refused.body.message).toBe(ARCHIVED_MESSAGE);
      await expect(
        subtasks.createSubtask(...actor('employee'), taskId, { title: 'Late' }),
      ).rejects.toThrow(ARCHIVED_MESSAGE);
    });

    it('still answers Forbidden to anyone without the right, whether the project is open or closed', async () => {
      const open = await newProject('Not theirs', ids.owner);
      const closed = await newProject('Not theirs, closed', ids.owner);
      await M.Project.update({ status: 'COMPLETED' }, { where: { id: closed } });
      for (const id of [open, closed]) {
        for (const who of ['manager', 'employee', 'outsider'] as const) {
          const res = await createIn(who, id);
          expect(res.status).toBe(403);
          expect(res.body.message).not.toContain('completed');
        }
      }

      const { id, taskId } = await deliveredProject('Colleague');
      expect(id).toBeTruthy();
      await expect(
        subtasks.createSubtask(...actor('colleague'), taskId, { title: 'Not mine' }),
      ).rejects.toThrow('Forbidden');
    });

    it('offers only open projects the person may create tasks in', async () => {
      const { ProjectCoManager } = await import('../models/project-co-manager.model');
      const mine = await newProject('Offered');
      const completed = await newProject('Offered: completed');
      await M.Project.update({ status: 'COMPLETED' }, { where: { id: completed } });
      const delivered = (await deliveredProject('Offered: delivered')).id;
      const archived = await newProject('Offered: archived');
      await M.Project.update({ archivedAt: new Date() }, { where: { id: archived } });
      const owners = await newProject('Offered: owner run', ids.owner);
      const coWith = await newProject('Offered: co-managed', ids.owner);
      const coWithout = await newProject('Offered: co-managed, no creation', ids.owner);
      for (const [id, canCreateTasks] of [[coWith, true], [coWithout, false]] as const) {
        await ProjectCoManager.create({ organizationId: orgA, projectId: id, userId: ids.manager, canCreateTasks });
      }

      const manager = (await choicesFor('manager')).projects.map((p) => p.id);
      expect(manager).toEqual(expect.arrayContaining([mine, coWith]));
      for (const id of [completed, delivered, archived, owners, coWithout]) expect(manager).not.toContain(id);

      const owner = (await choicesFor('owner')).projects.map((p) => p.id);
      expect(owner).toEqual(expect.arrayContaining([mine, owners, coWith, coWithout]));
      for (const id of [completed, delivered, archived]) expect(owner).not.toContain(id);

      // Every offered project accepts a task.
      expect((await createIn('manager', coWith)).status).toBe(201);
      expect((await createIn('manager', coWithout)).status).toBe(403);

      expect(await choicesFor('employee')).toEqual({ projects: [], emptyReason: 'NOT_ALLOWED' });
    });

    it('says why there is nothing to offer', async () => {
      const { listTaskCreationProjects } = await import('../services/task-creation-options.service');
      const role = (await M.Role.findOne({ where: { name: 'Manager', isSystem: true } }))!.id;
      const fresh = await M.User.create({
        firstName: 'new',
        lastName: 'Manager',
        name: 'New Manager',
        phoneNumber: `+${crypto.randomBytes(8).toString('hex')}`,
        email: `fresh-${crypto.randomBytes(4).toString('hex')}@design.test`,
        organizationId: orgA,
        roleId: role,
        status: 'ACTIVE',
      });
      const choices = () => listTaskCreationProjects(AppRole.MANAGER, fresh.id, orgA);
      expect(await choices()).toEqual({ projects: [], emptyReason: 'NONE_ASSIGNED' });

      const only = await newProject('Their only project', fresh.id);
      await M.Project.update({ status: 'COMPLETED' }, { where: { id: only } });
      expect(await choices()).toEqual({ projects: [], emptyReason: 'ALL_CLOSED' });
    });

    it('splits the list into tabs whose totals match the counts, across pages and roles', async () => {
      await deliveredProject('Tabbed zebra');
      const held = await newProject('Tabbed zebra on hold');
      await M.Project.update({ status: 'ON_HOLD' }, { where: { id: held } });

      for (const who of ['owner', 'manager', 'employee', 'otherOwner'] as const) {
        const { tabs } = (await api(who, 'GET', '/api/projects/summary')).body.data;
        for (const lifecycle of ['ongoing', 'completed', 'archived'] as const) {
          // One per page: the total still covers every project in the tab.
          expect((await listed(who, `lifecycle=${lifecycle}&limit=1`)).pagination.total).toBe(tabs[lifecycle]);
        }
      }

      const ongoing = await idsIn('lifecycle=ongoing');
      const done = await idsIn('lifecycle=completed');
      const archived = await idsIn('lifecycle=archived');
      const all = [...ongoing, ...done, ...archived];
      expect(new Set(all).size).toBe(all.length);
      expect(all.length).toBe(await M.Project.count({ where: { organizationId: orgA } }));

      // Search and the status filters work inside a tab.
      expect((await listed('owner', 'lifecycle=ongoing&search=zebra')).projects.map((p) => p.id)).toEqual([held]);
      expect((await listed('owner', 'lifecycle=completed&search=zebra')).pagination.total).toBe(1);
      expect((await listed('owner', 'lifecycle=ongoing&status=ON_HOLD&search=zebra')).pagination.total).toBe(1);
      expect((await listed('owner', 'lifecycle=ongoing&status=DELAYED&search=zebra')).pagination.total).toBe(0);
    });
  });

  describe('workflow notifications', () => {
    /** One person's notifications, after the sends that follow each action have run. */
    async function inbox(who: Who | 'otherOwner', where: Record<string, unknown> = {}) {
      await settle();
      const rows = await M.Notification.findAll({ where: { userId: ids[who], ...where }, order: [['createdAt', 'ASC']] });
      return rows.map((row: any) => row.toJSON());
    }
    const types = async (who: Who, taskId: string) => (await inbox(who, { taskId })).map((n: any) => n.type);
    const everyone: Who[] = ['owner', 'manager', 'employee', 'colleague', 'recipient', 'outsider'];

    async function assignedByManager(title: string, inProject: string = projectId): Promise<string> {
      return (
        await taskService.createTask(...actor('manager'), inProject, {
          title,
          assigneeId: ids.employee,
          deadline: '2030-01-01',
        })
      ).id;
    }

    it('tells only the new assignee about an assignment, once', async () => {
      const id = await newProject('Notify assignment');
      const taskId = await assignedByManager('Assigned once', id);
      expect(await types('employee', taskId)).toEqual(['TASK_ASSIGNED']);
      for (const who of everyone.filter((w) => w !== 'employee')) expect(await types(who, taskId)).toEqual([]);
      // Joining the team through the assignment is not announced separately.
      expect(await inbox('employee', { projectId: id, type: 'ADDED_TO_PROJECT' })).toEqual([]);
    });

    it('tells both sides of a reassignment, and combines other changes into one notice', async () => {
      const taskId = await assignedByManager('Handed over');
      await settle();
      await taskService.updateTask(...actor('owner'), taskId, { assigneeId: ids.colleague });
      expect(await types('colleague', taskId)).toEqual(['TASK_ASSIGNED']);
      const removed = (await inbox('employee', { type: 'TASK_UPDATED' })).filter((n: any) =>
        n.message.includes('Handed over'),
      );
      expect(removed.map((n: any) => n.title)).toEqual(['Assignment Removed']);
      expect(removed[0].message).toContain('owner Test removed your assignment to the task "Handed over"');

      await taskService.updateTask(...actor('owner'), taskId, { deadline: '2030-02-02', priority: 'HIGH' });
      const changed = await inbox('colleague', { taskId, type: 'TASK_UPDATED' });
      expect(changed).toHaveLength(1);
      expect(changed[0].title).toBe('Task Updated');
      expect(changed[0].message).toBe(
        'owner Test changed the deadline for "Handed over" from 1 January 2030 to 2 February 2030. The priority changed from Medium to High.',
      );
      expect(await inbox('owner', { taskId })).toEqual([]);
    });

    it('sends one notice for two identical comments arriving together, and another for a different one', async () => {
      const taskId = await newTask();
      const comments = await import('../services/task-comment.service');
      await Promise.all([
        comments.addComment(...actor('owner'), taskId, 'Please check'),
        comments.addComment(...actor('owner'), taskId, 'Please check'),
      ]);
      expect(await types('employee', taskId)).toEqual(['COMMENT_ADDED']);
      await comments.addComment(...actor('owner'), taskId, 'And this');
      expect(await types('employee', taskId)).toEqual(['COMMENT_ADDED', 'COMMENT_ADDED']);
    });

    it('sends a reply to the people who already commented', async () => {
      const taskId = await newTask();
      const comments = await import('../services/task-comment.service');
      await comments.addComment(...actor('colleague'), taskId, 'A question');
      await comments.addComment(...actor('employee'), taskId, 'An answer');
      expect(await types('colleague', taskId)).toEqual(['COMMENT_ADDED']);
    });

    it('never reaches someone who cannot open the subtask, even when they are mentioned', async () => {
      const parentId = await newTask('employee', 'Mention parent');
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, {
        title: 'Restricted sub',
        assigneeId: ids.recipient,
      });
      const comments = await import('../services/task-comment.service');
      await comments.addComment(...actor('owner'), sub.id, '@colleague Test and @recipient Test please look');
      expect(await types('colleague', sub.id)).toEqual([]);
      expect(await types('recipient', sub.id)).toContain('MENTION');
    });

    it('stays inside the organization whatever a caller asks for', async () => {
      const { notify } = await import('../services/notification.service');
      const taskId = await newTask();
      await notify({
        organizationId: orgA,
        recipients: [ids.otherOwner, ids.outsider],
        type: 'TASK_UPDATED',
        title: 'Cross boundary',
        message: 'Must not arrive.',
        taskId,
      });
      await notify({
        organizationId: orgB,
        recipients: [ids.employee],
        type: 'TASK_UPDATED',
        title: 'Wrong org',
        message: 'Must not arrive.',
      });
      await settle();
      expect(await M.Notification.count({ where: { title: ['Cross boundary', 'Wrong org'] } })).toBe(0);
    });

    it('sends nothing when the change is rolled back', async () => {
      const taskId = await assignedByManager('Rolled back');
      await settle();
      const before = await M.Notification.count();

      const update = jest.spyOn(M.Task.prototype, 'update').mockRejectedValueOnce(new Error('disk full'));
      await expect(
        taskService.updateTask(...actor('owner'), taskId, { assigneeId: ids.colleague }),
      ).rejects.toThrow('disk full');
      update.mockRestore();

      const log = jest.spyOn(M.ActivityLog, 'create').mockRejectedValueOnce(new Error('log failed'));
      const comments = await import('../services/task-comment.service');
      await expect(comments.addComment(...actor('owner'), taskId, 'Never saved')).rejects.toThrow('log failed');
      log.mockRestore();

      await settle();
      expect(await M.Notification.count()).toBe(before);
    });

    it('sends each reviewer one notice per round, naming no files, and says when it is a resubmission', async () => {
      const { ProjectCoManager } = await import('../models/project-co-manager.model');
      const id = await newProject('Rounds');
      // May create tasks, but may not approve: not a reviewer.
      const role = (await M.Role.findOne({ where: { name: 'Manager', isSystem: true } }))!.id;
      const helper = await M.User.create({
        firstName: 'co',
        lastName: 'Helper',
        name: 'Co Helper',
        phoneNumber: `+${crypto.randomBytes(8).toString('hex')}`,
        email: `helper-${crypto.randomBytes(4).toString('hex')}@design.test`,
        organizationId: orgA,
        roleId: role,
        status: 'ACTIVE',
      });
      await ProjectCoManager.create({ organizationId: orgA, projectId: id, userId: helper.id, canCreateTasks: true });

      const taskId = await newTask('employee', 'Two designs', id);
      const first = await draft('employee', taskId, 'secret-alpha');
      await draft('employee', taskId, 'secret-beta');
      await settle();
      expect(await M.Notification.count({ where: { taskId } })).toBe(0);

      await submit('employee', taskId);
      for (const who of ['owner', 'manager'] as const) {
        const rows = await inbox(who, { taskId, type: 'REVIEW_REQUESTED' });
        expect(rows).toHaveLength(1);
        expect(rows[0].message).toContain('2 designs submitted');
      }
      expect(await M.Notification.count({ where: { taskId, userId: helper.id } })).toBe(0);

      await designs.rejectVersion(...actor('owner'), taskId, first.id, first.versionId, 'Redo');
      const second = (await list('owner', taskId)).find((d: any) => d.id !== first.id);
      await approve('owner', taskId, { id: second.id, versionId: second.latestVersion.id });
      expect((await inbox('employee', { taskId, type: 'DESIGN_DECISION' })).length).toBeGreaterThan(0);

      await upload('employee', taskId, first.id, 'secret-gamma.png');
      await submit('employee', taskId);
      const again = await inbox('owner', { taskId, type: 'REVIEW_REQUESTED' });
      expect(again.map((n: any) => n.title)).toContain('Resubmitted for Review');
      expect(again.map((n: any) => n.message).join(' ')).toContain('employee Test resubmitted "Two designs"');

      const all = await M.Notification.findAll({ where: { taskId } });
      // No notice names a file. Only a decision names its design, which by then has been submitted.
      for (const notice of all) {
        const wording = `${notice.title} ${notice.message}`;
        expect(wording).not.toContain('.png');
        if (notice.type !== 'DESIGN_DECISION') expect(wording).not.toContain('secret-');
      }

      // A design notification opens that design's review page.
      const { listNotifications } = await import('../services/notification.service');
      const page = await listNotifications(ids.employee, 1, 50, false, { organizationId: orgA, role: 'EMPLOYEE' });
      const decisions = page.notifications.filter((n) => n.taskId === taskId && n.type === 'DESIGN_DECISION');
      expect(decisions.length).toBeGreaterThan(0);
      expect(decisions.map((n) => n.deliverableId)).toEqual(decisions.map(() => null));
    });

    it('tells the right people about a project being created, changed, completed, reopened and deleted', async () => {
      const projects = await import('../services/project.service');
      const { OrganizationProjectDefault } = await import('../models/organization-project-default.model');
      await OrganizationProjectDefault.findOrCreate({
        where: { organizationId: orgA },
        defaults: { organizationId: orgA, defaultProjectManagerId: ids.owner, createdBy: ids.owner },
      });
      const created = await projects.createProject(AppRole.OWNER, ids.owner, orgA, {
        name: 'Announced',
        managerId: ids.manager,
      });
      const about = async (who: Who) => (await inbox(who, { projectId: created.id })).map((n: any) => n.title);
      expect(await about('manager')).toEqual(['Project Assigned']);
      expect(await about('owner')).toEqual([]);
      await M.ProjectMember.create({ organizationId: orgA, projectId: created.id, userId: ids.colleague, roleInProject: 'MEMBER' });

      const change = (body: Record<string, unknown>) =>
        projects.updateProject(AppRole.OWNER, ids.owner, orgA, created.id, body);
      await change({ deadline: '2030-03-03', priority: 'HIGH' });
      const changed = await inbox('colleague', { projectId: created.id });
      expect(changed.map((n: any) => n.title)).toEqual(['Project Updated']);
      expect(changed[0].message).toContain('owner Test set the deadline of the "Announced" project to 3 March 2030.');
      expect(changed[0].message).toContain('The priority changed from Medium to High.');

      for (const status of ['COMPLETED', 'ACTIVE', 'ARCHIVED', 'ACTIVE'] as const) {
        await change({ status });
        await settle();
      }
      expect((await about('colleague')).slice(1)).toEqual(
        ['Completed', 'Reopened', 'Archived', 'Restored'].map((event) => `Project ${event}`),
      );
      expect(await about('outsider')).toEqual([]);

      await projects.deleteProject(AppRole.OWNER, ids.owner, orgA, created.id);
      const gone = await inbox('colleague', { title: 'Project Deleted' });
      expect(gone).toHaveLength(1);
      expect(gone[0]).toMatchObject({ projectId: null, message: 'A project you were part of was deleted.' });
    });

    it('tells the people on a deleted task, without linking to it', async () => {
      const taskId = await assignedByManager('Short lived');
      await settle();
      await taskService.deleteTask(...actor('owner'), taskId);
      const rows = await inbox('employee', { title: 'Task Deleted' });
      const about = rows.filter((n: any) => n.message.includes('"Short lived"'));
      expect(about).toHaveLength(1);
      expect(about[0].taskId).toBeNull();
    });

    it('reminds once per stage, even when two runs overlap, and not about ineligible work', async () => {
      const { sendDeadlineReminders } = await import('../services/task-notifications.service');
      const { dateIn } = await import('../services/deadline-reminder-rules');
      const timezone = (await M.Organization.findByPk(orgA))!.timezone || 'Asia/Kolkata';
      const now = new Date();
      const tomorrow = dateIn(timezone, now, 1);
      const closed = await newProject('Closed for reminders');
      const due = await newTask('employee', 'Due soon');
      const done = await newTask('employee', 'Done already');
      const waiting = await newTask('employee', 'In review');
      const inClosed = await newTask('employee', 'In a closed project', closed);
      await M.Task.update({ deadline: tomorrow }, { where: { id: [due, done, waiting, inClosed] } });
      await M.Task.update({ statusId: statusIds.Completed }, { where: { id: done } });
      await M.Task.update({ statusId: statusIds['Under Review'] }, { where: { id: waiting } });
      await M.Project.update({ status: 'COMPLETED' }, { where: { id: closed } });

      await Promise.all([sendDeadlineReminders(now), sendDeadlineReminders(now)]);
      await sendDeadlineReminders(now);
      const count = (taskId: string) => M.Notification.count({ where: { taskId, type: 'DEADLINE_REMINDER' } });
      expect(await count(due)).toBe(1);
      for (const id of [done, waiting, inClosed]) expect(await count(id)).toBe(0);

      // The next day is a new stage; running again that day adds nothing.
      const nextDay = new Date(now.getTime() + 86_400_000);
      await sendDeadlineReminders(nextDay);
      await sendDeadlineReminders(nextDay);
      expect(await count(due)).toBe(2);
    });

    it('keeps unread counts and read state per person, and drops links to what can no longer be opened', async () => {
      const service = await import('../services/notification.service');
      const parentId = await newTask('employee', 'Read state parent');
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, {
        title: 'Moves away',
        assigneeId: ids.recipient,
      });
      await settle();
      await service.markAllRead(ids.recipient);
      const comments = await import('../services/task-comment.service');
      await comments.addComment(...actor('owner'), sub.id, 'Only while it is yours');
      await settle();
      expect(await service.countUnread(ids.recipient)).toBe(1);

      const viewer = { organizationId: orgA, role: 'EMPLOYEE' };
      const read = async () =>
        (await service.listNotifications(ids.recipient, 1, 20, true, viewer)).notifications[0];
      const open = await read();
      expect(open).toMatchObject({ available: true, taskId: sub.id, parentTaskId: parentId });

      // Not theirs to mark.
      expect(await service.markRead(ids.employee, open.id)).toBe(false);
      expect(await service.countUnread(ids.recipient)).toBe(1);

      await M.Task.update({ assigneeId: null, assignedBy: null }, { where: { id: sub.id } });
      await (await import('../models/task-member.model')).TaskMember.destroy({
        where: { taskId: sub.id, userId: ids.recipient },
      });
      expect(await read()).toMatchObject({
        type: 'UNAVAILABLE',
        title: 'This item is no longer available',
        available: false,
        taskId: null,
        parentTaskId: null,
        projectId: null,
        message: null,
        actorName: null,
      });

      expect(await service.markRead(ids.recipient, open.id)).toBe(true);
      expect(await service.markRead(ids.recipient, open.id)).toBe(true);
      expect(await service.countUnread(ids.recipient)).toBe(0);
    });
  });

  describe('notification confidentiality, permissions and later events', () => {
    const GENERIC = 'This item is no longer available';
    async function sent(who: Who, where: Record<string, unknown> = {}) {
      await settle();
      const rows = await M.Notification.findAll({ where: { userId: ids[who], ...where }, order: [['createdAt', 'ASC']] });
      return rows.map((row: any) => row.toJSON());
    }
    /** What the bell, the page and the pop-up receive. */
    async function shown(who: Who, query = 'limit=50') {
      const res = await api(who, 'GET', `/api/notifications?${query}`);
      expect(res.status).toBe(200);
      return res.body.data.notifications as any[];
    }
    const byId = async (who: Who, id: string) => (await shown(who)).find((n) => n.id === id);
    const actorOwner = () => ({ userId: ids.owner, role: AppRole.OWNER });

    async function restrict(who: Who, key: string, accessLevel = 'NONE') {
      const { UserPermissionOverride } = await import('../models/permission-override.model');
      const { Permission } = await import('../models/permission.model');
      const permission = (await Permission.findOne({ where: { key } }))!;
      const where = { organizationId: orgA, userId: ids[who], permissionId: permission.id };
      await UserPermissionOverride.destroy({ where });
      await UserPermissionOverride.create({ ...where, accessLevel });
      return () => UserPermissionOverride.destroy({ where });
    }

    async function projectWith(name: string, members: Array<[Who, string]>, managerId = ids.manager) {
      const id = await newProject(name, managerId);
      for (const [who, role] of members) {
        await M.ProjectMember.create({ organizationId: orgA, projectId: id, userId: ids[who], roleInProject: role });
      }
      return id;
    }

    it('redacts everything on the responses once a person is removed from the project', async () => {
      const members = await import('../services/project-member.service');
      const comments = await import('../services/task-comment.service');
      const id = await projectWith('Falcon programme', [['colleague', 'MEMBER']]);
      const taskId = await newTask('employee', 'Falcon brief', id);
      await comments.addComment(...actor('owner'), taskId, '@colleague Test the codename is Falcon');
      const [mention] = await sent('colleague', { taskId, type: 'MENTION' });
      expect((await byId('colleague', mention.id))!.message).toBe(
        'owner Test mentioned you in a comment on "Falcon brief": "@colleague Test the codename is Falcon"',
      );

      await members.removeProjectMember(orgA, id, ids.colleague, actorOwner());
      await settle();

      for (const query of ['limit=50', 'limit=50&unread=true']) {
        const item = (await shown('colleague', query)).find((n) => n.id === mention.id)!;
        expect(item).toEqual({
          id: mention.id,
          type: 'UNAVAILABLE',
          title: GENERIC,
          message: null,
          taskId: null,
          parentTaskId: null,
          projectId: null,
          deliverableId: null,
          actorName: null,
          read: false,
          createdAt: item.createdAt,
          available: false,
        });
      }
      const everything = JSON.stringify(await shown('colleague'));
      for (const secret of ['Falcon', id, taskId]) expect(everything).not.toContain(secret);

      // They are told, in words that name nothing, because nothing of the project is theirs any more.
      const removal = (await shown('colleague')).find((n) => n.title === 'Removed from Project');
      expect(removal).toMatchObject({
        projectId: null,
        taskId: null,
        actorName: null,
        message: 'You were removed from a project.',
        available: true,
      });
    });

    it('names the project to someone removed who still holds work in it', async () => {
      const members = await import('../services/project-member.service');
      const id = await projectWith('Kept involvement', [['colleague', 'MEMBER']]);
      await newTask('colleague', 'Still theirs', id);
      await members.removeProjectMember(orgA, id, ids.colleague, actorOwner());
      const [notice] = await sent('colleague', { projectId: id });
      expect(notice.title).toBe('Removed from Project');
      expect(notice.message).toBe('owner Test removed you from the "Kept involvement" project.');
      expect(await byId('colleague', notice.id)).toMatchObject({ projectId: id, available: true });
    });

    it('withholds an older notice that names something and has no reference', async () => {
      const row = await M.Notification.create({
        organizationId: orgA,
        userId: ids.colleague,
        actorId: ids.owner,
        type: 'PROJECT_UPDATED',
        title: 'The project "Old secret" was deleted',
      });
      expect(await byId('colleague', row.id)).toMatchObject({ title: GENERIC, actorName: null, available: false });
      // Written by hand without a message, which the service no longer does.
      await row.destroy();
    });

    it('applies a removed View Tasks permission when sending and when reading', async () => {
      const comments = await import('../services/task-comment.service');
      const taskId = await newTask('employee', 'Permission task');
      await comments.addComment(...actor('owner'), taskId, 'Before');
      const [before] = await sent('employee', { taskId });

      const restore = await restrict('employee', 'VIEW_TASKS');
      try {
        expect(await byId('employee', before.id)).toMatchObject({ title: GENERIC, taskId: null, message: null });
        await comments.addComment(...actor('owner'), taskId, 'After');
        expect(await sent('employee', { taskId })).toHaveLength(1);
      } finally {
        await restore();
      }
      expect(await byId('employee', before.id)).toMatchObject({ taskId, available: true });
    });

    it('names a shared file only to people who may view it', async () => {
      const { notifyFileShared } = await import('../services/task-notifications.service');
      // The manager here is a member who does not run the project, so its files are not open to them.
      const id = await projectWith('Filed', [['employee', 'MEMBER'], ['colleague', 'MEMBER'], ['manager', 'MEMBER']], ids.owner);
      const restore = await restrict('colleague', 'VIEW_FILES');
      try {
        await notifyFileShared(orgA, ids.owner, 'budget-secret.pdf', { projectId: id });
        expect(await sent('employee', { projectId: id, type: 'FILE_SHARED' })).toHaveLength(1);
        expect(await sent('colleague', { projectId: id, type: 'FILE_SHARED' })).toEqual([]);
        expect(await sent('manager', { projectId: id, type: 'FILE_SHARED' })).toEqual([]);

        const taskId = await newTask('colleague', 'File task', id);
        await notifyFileShared(orgA, ids.owner, 'task-secret.pdf', { taskId });
        expect(await sent('colleague', { taskId, type: 'FILE_SHARED' })).toEqual([]);
      } finally {
        await restore();
      }

      // Losing the permission later hides the file's name in what was already received.
      const [earlier] = await sent('employee', { projectId: id, type: 'FILE_SHARED' });
      const again = await restrict('employee', 'VIEW_FILES');
      try {
        const item = await byId('employee', earlier.id);
        expect(item).toMatchObject({ title: GENERIC, projectId: null, actorName: null });
        expect(JSON.stringify(item)).not.toContain('budget-secret');
      } finally {
        await again();
      }
    });

    it('tells the uploader and the assignee about an approval, once when they are one person', async () => {
      const own = await newTask('employee', 'Own design');
      const d = await draft('employee', own, 'own-design');
      await submit('employee', own);
      await approve('owner', own, d);
      expect(await sent('employee', { taskId: own, type: 'DESIGN_DECISION' })).toHaveLength(1);
      // Whoever decides is not told of their own decision.
      expect(await sent('owner', { taskId: own, type: 'DESIGN_DECISION' })).toEqual([]);
    });

    it("links a design's review page only to someone permitted to review it", async () => {
      const taskId = await newTask('employee', 'Reviewed design');
      const d = await draft('manager', taskId, 'manager-made');
      await submit('manager', taskId);
      await approve('owner', taskId, d);

      const [forManager] = await sent('manager', { taskId, type: 'DESIGN_DECISION' });
      const [forAssignee] = await sent('employee', { taskId, type: 'DESIGN_DECISION' });
      expect(forAssignee.title).toBe('Design Approved');
      expect(forAssignee.message).toBe('owner Test approved the design "manager-made" on "Reviewed design".');
      expect(await byId('manager', forManager.id)).toMatchObject({ taskId, deliverableId: d.id });
      expect(await byId('employee', forAssignee.id)).toMatchObject({ taskId, deliverableId: null });

      for (const [key, level] of [['VIEW_APPROVALS', 'NONE'], ['EDIT_APPROVALS', 'VIEW']] as const) {
        const restore = await restrict('manager', key, level);
        try {
          // The task itself is still theirs to open.
          expect(await byId('manager', forManager.id)).toMatchObject({ taskId, deliverableId: null, available: true });
        } finally {
          await restore();
        }
      }
    });

    it('tells only those who may see the copied draft that a subtask design reached its parent', async () => {
      async function approvedSubtaskDesign(title: string) {
        const parentId = await newTask('employee', `${title} parent`);
        const sub = await subtasks.createSubtask(...actor('employee'), parentId, {
          title: `${title} sub`,
          assigneeId: ids.recipient,
        });
        const d = await draft('recipient', sub.id, `${title}-hidden`);
        await submit('recipient', sub.id);
        await approve('employee', sub.id, d);
        await settle();
        // Assigning the subtask put the designer on the project team. Without that they cannot open the parent.
        await M.ProjectMember.destroy({ where: { projectId, userId: ids.recipient } });
        return { parentId, subId: sub.id as string, d };
      }
      const copies = (who: Who, taskId: string) =>
        sent(who, { taskId, type: 'TASK_UPDATED' }).then((rows) => rows.filter((n: any) => /copied/i.test(n.title)));

      // Copied by the parent's assignee: only the designer is left to tell, and cannot open the parent.
      const first = await approvedSubtaskDesign('Copy');
      await integration.integrateSubtaskDesign(...actor('employee'), first.subId, first.d.id, first.d.versionId);
      expect(await copies('recipient', first.subId)).toHaveLength(1);
      expect(await copies('recipient', first.parentId)).toEqual([]);
      for (const who of ['owner', 'manager', 'employee', 'colleague'] as const) {
        expect(await copies(who, first.parentId)).toEqual([]);
        expect(await copies(who, first.subId)).toEqual([]);
      }

      // Copied by the Owner: the parent's assignee hears as well, linked to the parent.
      const second = await approvedSubtaskDesign('Second');
      await integration.integrateSubtaskDesign(...actor('owner'), second.subId, second.d.id, second.d.versionId);
      expect(await copies('employee', second.parentId)).toHaveLength(1);
      expect(await copies('recipient', second.subId)).toHaveLength(1);
      const all = await M.Notification.findAll({ where: { taskId: [second.parentId, second.subId] } });
      for (const notice of all.filter((n: any) => /copied/i.test(n.title))) {
        expect(`${notice.title} ${notice.message}`).not.toContain('-hidden');
      }
      expect(await copies('manager', second.parentId)).toEqual([]);
    });
  });

  describe('notification messages', () => {
    const rowsFor = async (who: Who, where: Record<string, unknown>) => {
      await settle();
      const rows = await M.Notification.findAll({ where: { userId: ids[who], ...where } });
      return rows.map((row: any) => row.toJSON());
    };
    const listFor = async (who: Who) => {
      const res = await api(who, 'GET', '/api/notifications?limit=50');
      expect(res.status).toBe(200);
      return res.body.data.notifications as any[];
    };

    it('stores every notification with a message that reads as one', async () => {
      await settle();
      // Everything the earlier scenarios produced.
      const rows = (await M.Notification.findAll({ where: { organizationId: orgA } })).map((row: any) => row.toJSON());
      expect(await M.Notification.count({ where: { organizationId: orgA, message: { [Op.is]: null } } })).toBe(0);
      expect(rows.length).toBeGreaterThan(20);
      for (const row of rows) {
        expect(row.title.trim()).not.toBe('');
        expect((row.message ?? '').trim()).not.toBe('');
        expect(row.message).not.toBe(row.title);
        expect(row.message).not.toMatch(/undefined|\bnull\b|NaN|\[object/);
        expect(row.message).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
      }
    });

    it("names a subtask's parent only while the reader may open it", async () => {
      const parentId = await newTask('employee', 'Guarded parent');
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, {
        title: 'Open sub',
        assigneeId: ids.recipient,
      });
      const [assigned] = await rowsFor('recipient', { taskId: sub.id, type: 'TASK_ASSIGNED' });
      expect(assigned.title).toBe('Subtask Assigned');
      expect(assigned.message).toContain('employee Test assigned you the subtask "Open sub" under "Guarded parent"');
      const shownNow = (await listFor('recipient')).find((n) => n.id === assigned.id);
      expect(shownNow.message).toBe(assigned.message);

      // Words a person typed that resemble the parent wording.
      const comments = await import('../services/task-comment.service');
      await comments.addComment(...actor('owner'), sub.id, 'Saved under "Archive". Task: tidy up');
      // As the first release of this notification stored it.
      const earlier = await M.Notification.create({
        organizationId: orgA,
        userId: ids.recipient,
        actorId: ids.employee,
        type: 'TASK_ASSIGNED',
        title: 'You were assigned subtask "Open sub"',
        message: 'Task: Guarded parent · Project: Anything',
        taskId: sub.id,
        projectId,
      });
      const [comment] = await rowsFor('recipient', { taskId: sub.id, type: 'COMMENT_ADDED' });

      // Off the project team they keep the subtask but lose the parent.
      await M.ProjectMember.destroy({ where: { projectId, userId: ids.recipient } });
      const later = await listFor('recipient');
      for (const id of [assigned.id, earlier.id]) {
        const item = later.find((n) => n.id === id);
        expect(item).toMatchObject({ available: true, taskId: sub.id });
        expect(item.message).toContain('employee Test assigned you the subtask "Open sub"');
        expect(item.message).not.toContain('Guarded parent');
      }
      expect(later.find((n) => n.id === comment.id).message).toBe(comment.message);
      expect(comment.message).toContain('under "Archive"');
      // Nothing stored is rewritten.
      expect((await M.Notification.findByPk(earlier.id))!.message).toContain('Guarded parent');
      await earlier.destroy();
    });

    it('withholds design names, comments and feedback once the task is closed to the reader', async () => {
      const comments = await import('../services/task-comment.service');
      const taskId = await newTask('employee', 'Excerpt task');
      await comments.addComment(...actor('owner'), taskId, 'comment-excerpt-zulu');
      const d = await draft('employee', taskId, 'design-name-yankee');
      await settle();
      // Nothing is said about a design while it is a private draft.
      expect(JSON.stringify(await rowsFor('owner', { taskId }))).not.toContain('design-name-yankee');
      await submit('employee', taskId);
      await designs.rejectVersion(...actor('owner'), taskId, d.id, d.versionId, 'feedback-excerpt-xray');

      const mine = await rowsFor('employee', { taskId });
      const stored = JSON.stringify(mine);
      const secrets = ['comment-excerpt-zulu', 'design-name-yankee', 'feedback-excerpt-xray'];
      for (const secret of secrets) expect(stored).toContain(secret);

      const { UserPermissionOverride } = await import('../models/permission-override.model');
      const { Permission } = await import('../models/permission.model');
      const permission = (await Permission.findOne({ where: { key: 'VIEW_TASKS' } }))!;
      const where = { organizationId: orgA, userId: ids.employee, permissionId: permission.id };
      await UserPermissionOverride.create({ ...where, accessLevel: 'NONE' });
      try {
        const items = (await listFor('employee')).filter((n) => mine.some((row: any) => row.id === n.id));
        expect(items.length).toBe(mine.length);
        for (const item of items) expect(item).toMatchObject({ available: false, message: null, taskId: null });
        const sent = JSON.stringify(items);
        for (const secret of secrets) expect(sent).not.toContain(secret);
      } finally {
        await UserPermissionOverride.destroy({ where });
      }
    });

    it('adds the assignee to the team and tells them only once the assignment is saved', async () => {
      const id = await newProject('Join on assignment');
      const parentId = await newTask('employee', 'Join parent', id);
      const membership = () => M.ProjectMember.findAll({ where: { projectId: id, userId: ids.recipient } });
      const told = () => M.Notification.count({ where: { projectId: id, userId: ids.recipient } });
      const create = () =>
        subtasks.createSubtask(...actor('owner'), parentId, { title: 'Join sub', assigneeId: ids.recipient });

      const log = jest.spyOn(M.ActivityLog, 'create').mockRejectedValueOnce(new Error('log failed'));
      await expect(create()).rejects.toThrow('log failed');
      log.mockRestore();
      await settle();
      expect(await membership()).toHaveLength(0);
      expect(await told()).toBe(0);

      await create();
      await settle();
      const joined = await membership();
      expect(joined.map((m: any) => m.roleInProject)).toEqual(['MEMBER']);
      expect(await told()).toBe(1);
    });

    it('gives an older record without a message a fallback, without rewriting it', async () => {
      const taskId = await newTask('employee', 'Older record');
      const row = await M.Notification.create({
        organizationId: orgA,
        userId: ids.employee,
        actorId: ids.owner,
        type: 'COMMENT_ADDED',
        title: 'owner Test commented on "Older record"',
        message: '   ',
        taskId,
        projectId,
      });
      const item = (await listFor('employee')).find((n) => n.id === row.id);
      expect(item).toMatchObject({ title: row.title, message: 'There is a new comment on a task you follow.' });
      expect((await M.Notification.findByPk(row.id))!.message).toBe('   ');
      await row.destroy();
    });
  });

  describe('the hierarchical task list', () => {
    let inProject = '';
    let alpha = '';
    let beta = '';
    const sub: Record<'one' | 'two' | 'three', string> = { one: '', two: '', three: '' };

    beforeAll(async () => {
      inProject = await newProject('Hierarchy');
      for (const who of ['employee', 'colleague'] as const) {
        await M.ProjectMember.create({ organizationId: orgA, projectId: inProject, userId: ids[who], roleInProject: 'MEMBER' });
      }
      alpha = await newTask('employee', 'Parent alpha secretive', inProject);
      beta = await newTask('employee', 'Parent beta', inProject);
      await M.Task.update({ deadline: '2030-01-05' }, { where: { id: alpha } });
      await M.Task.update({ deadline: '2030-01-06' }, { where: { id: beta } });
      const people = [['one', 'recipient'], ['two', 'colleague'], ['three', 'employee']] as const;
      for (const [index, [key, who]] of people.entries()) {
        sub[key] = (
          await M.Task.create({
            organizationId: orgA,
            projectId: inProject,
            parentTaskId: alpha,
            taskType: TaskType.SUBTASK,
            title: `Hierarchy subtask ${key}`,
            statusId: statusIds.Assigned,
            assigneeId: ids[who],
            assignedBy: ids.manager,
            createdBy: ids.manager,
            deadline: `2030-01-0${index + 1}`,
            priority: 'MEDIUM',
            progress: 0,
          })
        ).id;
      }
    });

    const listAs = (who: Who, query: Record<string, unknown> = {}) =>
      taskService.getGlobalTasks(...actor(who), { projectId: inProject, type: 'ALL', view: 'hierarchy', ...query });
    const shape = (result: any) => result.tasks.map((t: any) => [t.id, (t.children ?? []).map((c: any) => c.id)]);

    it('lists parents with every subtask under them, each once, with its own details', async () => {
      const result = await listAs('owner');
      expect(shape(result)).toEqual([
        [alpha, [sub.one, sub.two, sub.three]],
        [beta, []],
      ]);
      expect(result.pagination.total).toBe(2);
      expect(result.counts.total).toBe(5);
      expect(result.tasks[0]).toMatchObject({ subtaskCount: 3, isContext: false });
      const [first, second] = result.tasks[0].children;
      expect([first.deadline, second.deadline]).toEqual(['2030-01-01', '2030-01-02']);
      expect([first.assignee.id, second.assignee.id]).toEqual([ids.recipient, ids.colleague]);
      expect(first.permissions).toBeDefined();
      expect(shape(await listAs('manager'))).toEqual(shape(result));
    });

    it('shows a project member only the subtasks they could open, and counts only those', async () => {
      for (const [who, own] of [['employee', sub.three], ['colleague', sub.two]] as const) {
        const result = await listAs(who);
        expect(shape(result)).toEqual([
          [alpha, [own]],
          [beta, []],
        ]);
        expect(result.tasks[0].subtaskCount).toBe(1);
        expect(result.counts.total).toBe(3);
        const text = JSON.stringify(result);
        for (const hidden of Object.values(sub).filter((id) => id !== own)) expect(text).not.toContain(hidden);
        // The flat views follow the same rule.
        const flat = await listAs(who, { type: 'SUBTASK', view: undefined });
        expect(flat.tasks.map((t: any) => t.id)).toEqual([own]);
        expect((await listAs(who, { view: undefined })).pagination.total).toBe(3);
      }
      // The list agrees with what opening would allow.
      await expect(reviews.getTaskReviewPage(...actor('employee'), sub.one)).rejects.toThrow('Forbidden');
    });

    it('lists a subtask alone, with nothing of its parent, for someone who cannot open the parent', async () => {
      const result = await listAs('recipient');
      expect(shape(result)).toEqual([[sub.one, []]]);
      expect(result.counts.total).toBe(1);
      const text = JSON.stringify(result);
      for (const hidden of ['Parent alpha secretive', 'Parent beta', beta, sub.two, sub.three]) {
        expect(text).not.toContain(hidden);
      }
      expect((await listAs('outsider')).tasks).toEqual([]);
      const foreign = await taskService.getGlobalTasks(AppRole.OWNER, ids.otherOwner, orgB, {
        projectId: inProject,
        type: 'ALL',
        view: 'hierarchy',
      });
      expect(foreign.tasks).toEqual([]);
    });

    it('shows the parent for context when only a subtask matches, without counting it', async () => {
      for (const query of [{ search: 'Hierarchy subtask two' }, { assigneeId: ids.colleague }]) {
        const result = await listAs('owner', query);
        expect(shape(result)).toEqual([[alpha, [sub.two]]]);
        expect(result.tasks[0]).toMatchObject({ isContext: true, subtaskCount: 3 });
        expect(result.counts.total).toBe(1);
        expect(result.pagination.total).toBe(1);
      }
      // A parent that matches while no subtask does is listed without them.
      expect(shape(await listAs('owner', { search: 'Parent alpha' }))).toEqual([[alpha, []]]);
    });

    it('pages by family and never splits one', async () => {
      const first = await listAs('owner', { limit: 1 });
      expect(shape(first)).toEqual([[alpha, [sub.one, sub.two, sub.three]]]);
      expect(first.pagination).toMatchObject({ total: 2, totalPages: 2 });
      expect(shape(await listAs('owner', { limit: 1, page: 2 }))).toEqual([[beta, []]]);
    });

    it('shows all of an ongoing parent in Ongoing, and its completed work in Completed too', async () => {
      await M.Task.update({ statusId: statusIds.Completed }, { where: { id: sub.one } });
      try {
        const ongoing = await listAs('owner', { completion: 'ongoing' });
        expect(shape(ongoing)).toEqual([
          [alpha, [sub.one, sub.two, sub.three]],
          [beta, []],
        ]);
        expect(ongoing.tasks[0]).toMatchObject({ subtaskCount: 3, completedSubtasks: 1, isContext: false });
        const [finished, open] = ongoing.tasks[0].children;
        expect(finished).toMatchObject({ outsideTab: true, progress: 100, status: { isCompleted: true } });
        expect(open.outsideTab).toBeUndefined();
        // Shown in Ongoing, counted only as completed.
        expect(ongoing.counts).toMatchObject({ total: 5, ongoing: 4, completed: 1 });

        const completed = await listAs('owner', { completion: 'completed' });
        expect(shape(completed)).toEqual([[alpha, [sub.one]]]);
        expect(completed.tasks[0].isContext).toBe(true);
        expect(completed.counts).toEqual(ongoing.counts);
      } finally {
        await M.Task.update({ statusId: statusIds.Assigned }, { where: { id: sub.one } });
      }
    });

    it('finds a completed subtask from Ongoing without counting it or its parent as ongoing', async () => {
      await M.Task.update({ statusId: statusIds.Completed }, { where: { id: sub.one } });
      try {
        const found = await listAs('owner', { completion: 'ongoing', search: 'Hierarchy subtask one' });
        expect(shape(found)).toEqual([[alpha, [sub.one]]]);
        expect(found.tasks[0].isContext).toBe(true);
        expect(found.counts).toMatchObject({ total: 1, ongoing: 0, completed: 1 });
        // A status filter asks for that status only.
        const assigned = await listAs('owner', { completion: 'ongoing', statusId: statusIds.Assigned });
        expect(shape(assigned)).toEqual([
          [alpha, [sub.two, sub.three]],
          [beta, []],
        ]);
        // Someone who may not open it does not get it this way either.
        expect(shape(await listAs('colleague', { completion: 'ongoing' }))).toEqual([
          [alpha, [sub.two]],
          [beta, []],
        ]);
      } finally {
        await M.Task.update({ statusId: statusIds.Assigned }, { where: { id: sub.one } });
      }
    });

    it('keeps Tasks as parents only', async () => {
      const result = await listAs('owner', { type: 'TASK', view: undefined });
      expect(result.tasks.map((t: any) => t.id)).toEqual([alpha, beta]);
      expect(result.tasks[0].children).toBeUndefined();
    });
  });

  describe('a parent task does not open every subtask of it', () => {
    let inProject = '';
    let parent = '';
    let secret = '';
    let theirs = '';
    const SECRET = 'Quarterly redundancy plan';
    const everyday = 'Colleague errand';

    beforeAll(async () => {
      inProject = await newProject('Restricted');
      for (const who of ['employee', 'colleague'] as const) {
        await M.ProjectMember.create({ organizationId: orgA, projectId: inProject, userId: ids[who], roleInProject: 'MEMBER' });
      }
      parent = await newTask('employee', 'Restricted parent', inProject);
      await M.Task.update({ progress: 35 }, { where: { id: parent } });
      // Delegated by the Owner: the parent's assignee has no part in either.
      secret = (
        await subtasks.createSubtask(...actor('owner'), parent, {
          title: SECRET,
          assigneeId: ids.recipient,
          deadline: '2030-01-09',
        })
      ).id;
      theirs = (
        await subtasks.createSubtask(...actor('owner'), parent, {
          title: everyday,
          assigneeId: ids.colleague,
          deadline: '2030-01-10',
        })
      ).id;
      const { TaskAttachment } = await import('../models/task-attachment.model');
      await TaskAttachment.create({
        organizationId: orgA,
        taskId: secret,
        originalName: 'redundancy-list',
        url: 'https://example.test/list',
        attachmentType: 'LINK',
        uploadedBy: ids.owner,
      });
      await settle();
    });

    const titles = (rows: any[]) => rows.map((r) => r.title).sort();
    const expectNothingSecret = (value: unknown) => {
      const text = JSON.stringify(value);
      for (const hidden of [SECRET, secret, 'redundancy-list']) expect(text).not.toContain(hidden);
    };

    it('lists on the parent page only what each person may open, with matching counts', async () => {
      for (const who of ['owner', 'manager'] as const) {
        expect(titles(await subtasks.listSubtasks(...actor(who), parent))).toEqual([everyday, SECRET].sort());
      }
      expect(titles(await subtasks.listSubtasks(...actor('colleague'), parent))).toEqual([everyday]);
      expect(await subtasks.listSubtasks(...actor('employee'), parent)).toEqual([]);

      const owner = await reviews.getTaskReviewPage(...actor('owner'), parent);
      const assignee = await reviews.getTaskReviewPage(...actor('employee'), parent);
      expect(assignee.subtasks).toEqual([]);
      expect(assignee.summary).toMatchObject({ subtaskCount: 0, completedSubtasks: 0 });
      expect(assignee.summary.activityCount).toBe(assignee.activityTimeline.length);
      expectNothingSecret(assignee);
      expect(JSON.stringify(owner)).toContain(SECRET);
      // The parent's own progress is worked out as before.
      expect(assignee.progress).toBe(owner.progress);
      expectNothingSecret(await reviews.getTaskActivity(...actor('employee'), parent));
      expect(JSON.stringify(await reviews.getTaskActivity(...actor('owner'), parent))).toContain(SECRET);
    });

    it('refuses the other ways of reading or changing a closed subtask', async () => {
      const base = `/api/tasks/${parent}/subtasks`;
      for (const who of ['employee', 'colleague', 'outsider'] as const) {
        expect((await api(who, 'GET', `${base}/${secret}`)).status).toBe(403);
        const changed = await api(who, 'PATCH', `${base}/${secret}`, { priority: 'LOW' });
        expect(changed.status).toBe(403);
        expectNothingSecret(changed.body);
        expect((await api(who, 'GET', `/api/tasks/${secret}`)).status).toBe(403);
      }
      expect((await M.Task.findByPk(secret))!.priority).toBe('MEDIUM');
      const listed = await api('employee', 'GET', base);
      expect(listed.status).toBe(200);
      expect(listed.body.data).toEqual([]);

      const projectList = await api('colleague', 'GET', `/api/projects/${inProject}/tasks?type=ALL&limit=100`);
      expectNothingSecret(projectList.body);
      expect(titles(projectList.body.data.tasks)).toEqual([everyday, 'Restricted parent'].sort());
      expect(projectList.body.data.pagination.total).toBe(2);
      const parents = await api('colleague', 'GET', `/api/projects/${inProject}/tasks?type=TASK`);
      expect(parents.body.data.tasks[0].subtaskCount).toBe(1);
      const global = await taskService.getGlobalTasks(...actor('employee'), { projectId: inProject, type: 'TASK' });
      expect(global.tasks[0].subtaskCount).toBe(0);
    });

    it('keeps it out of search, the calendar, activity logs and the dashboard', async () => {
      const { globalSearch } = await import('../services/search.service');
      const { getCalendarItems } = await import('../services/calendar.service');
      const { listActivityLogs } = await import('../services/activity-log.service');
      const { getDashboard } = await import('../services/dashboard.service');
      const found = await globalSearch(...actor('employee'), 'redundancy');
      expect(found.tasks).toEqual([]);
      expect(found.files).toEqual([]);
      expect((await globalSearch(...actor('owner'), 'redundancy')).tasks).toHaveLength(1);

      expectNothingSecret(await getCalendarItems(...actor('employee'), '2030-01-01', '2030-01-31'));
      expectNothingSecret(await listActivityLogs(...actor('employee'), { projectId: inProject, limit: 100 }));
      expectNothingSecret(await getDashboard(...actor('employee')));
      // The person doing the work still finds it.
      expect((await globalSearch(...actor('recipient'), 'redundancy')).tasks).toHaveLength(1);
    });

    it('keeps its files and their counts out of Files and Assets', async () => {
      const { subtaskScope } = await import('../services/task-visibility');
      const { countProjectFiles } = await import('../services/asset-library');
      const scope = {
        projectIds: [inProject],
        userId: ids.employee,
        subtasks: await subtaskScope(AppRole.EMPLOYEE, ids.employee, orgA),
      };
      expectNothingSecret(await files.listFilesAssets(orgA, { projectId: inProject }, scope));
      expectNothingSecret(await files.searchFiles(orgA, 'redundancy', scope, [inProject]));
      const picker = await files.listTasksForProject(orgA, inProject, scope);
      expectNothingSecret(picker);
      expect(picker.tasks.find((t: any) => t.id === parent).subtaskCount).toBe(0);
      await expect(files.listFilesForTask(orgA, secret, scope)).rejects.toThrow('Task not found');
      expect((await countProjectFiles(orgA, [inProject], scope)).get(inProject)!.fileCount).toBe(0);
      expect((await countProjectFiles(orgA, [inProject], null)).get(inProject)!.fileCount).toBe(1);
      const projects = await files.listProjectsForAssets(orgA, scope);
      expect(projects.projects.find((x: any) => x.id === inProject).taskCount).toBe(1);
    });

    it('leaves a subtask open to whoever created it while nobody is assigned to it', async () => {
      const mine = (await subtasks.createSubtask(...actor('employee'), parent, { title: 'My own step' })).id;
      expect(titles(await subtasks.listSubtasks(...actor('employee'), parent))).toEqual(['My own step']);
      await expect(reviews.getTaskReviewPage(...actor('employee'), mine)).resolves.toBeDefined();
      await subtasks.updateSubtask(...actor('employee'), parent, mine, { priority: 'HIGH' });
      expect(titles(await subtasks.listSubtasks(...actor('colleague'), parent))).toEqual([everyday]);

      // Once someone else hands it out, the creator's part ends.
      await subtasks.updateSubtask(...actor('owner'), parent, mine, { assigneeId: ids.recipient });
      expect(await subtasks.listSubtasks(...actor('employee'), parent)).toEqual([]);
      await expect(reviews.getTaskReviewPage(...actor('employee'), mine)).rejects.toThrow('Forbidden');
      expect(theirs).toBeTruthy();
    });

    it("hides a subtask's title in the description of a design copied from it", async () => {
      const top = await newTask('employee', 'Copy parent', inProject);
      const source = await subtasks.createSubtask(...actor('employee'), top, {
        title: 'Unannounced mascot',
        assigneeId: ids.recipient,
      });
      const d = await draft('recipient', source.id, 'mascot');
      await submit('recipient', source.id);
      await approve('employee', source.id, d);
      await integration.integrateSubtaskDesign(...actor('employee'), source.id, d.id, d.versionId);
      await submit('employee', top);

      const forColleague = await list('colleague', top);
      expect(forColleague.map((x: any) => x.description)).toEqual(['Integrated from a subtask']);
      for (const who of ['owner', 'employee'] as const) {
        expect((await list(who, top))[0].description).toContain('Unannounced mascot');
      }
    });
  });

  describe('the task list tabs', () => {
    it('counts every matching task, keeps completed ones out of overdue, and filters returned work', async () => {
      const id = await newProject('Tabbed tasks');
      const finished = await newTask('employee', 'Finished late', id);
      const late = await newTask('employee', 'Still late', id);
      const returned = await newTask('employee', 'Sent back', id);
      await M.Task.update({ deadline: '2020-01-01' }, { where: { id: [finished, late] } });
      await M.Task.update({ statusId: statusIds.Completed }, { where: { id: finished } });
      await submit('employee', returned);
      await reviews.rejectTask(...actor('owner'), returned, 'Again');

      const listTasks = (query: Record<string, unknown> = {}) =>
        taskService.getGlobalTasks(...actor('owner'), { projectId: id, type: 'TASK', ...query });
      const ongoing = await listTasks({ completion: 'ongoing', limit: 1 });
      // One row on the page; the counts still cover all three.
      expect(ongoing.tasks).toHaveLength(1);
      expect(ongoing.pagination.total).toBe(2);
      expect(ongoing.counts).toMatchObject({ total: 3, ongoing: 2, completed: 1, overdue: 1 });

      const completed = await listTasks({ completion: 'completed' });
      expect(completed.tasks.map((t: any) => t.id)).toEqual([finished]);
      expect(completed.counts).toEqual(ongoing.counts);

      const revision = await listTasks({ completion: 'ongoing', workflow: 'revision' });
      expect(revision.tasks.map((t: any) => t.id)).toEqual([returned]);
      const assignedOnly = await listTasks({ completion: 'ongoing', statusId: statusIds.Assigned });
      expect(assignedOnly.tasks.map((t: any) => t.id)).toEqual([late]);
      expect((await listTasks({ overdue: true })).tasks.map((t: any) => t.id)).toEqual([late]);

      const stranger = await taskService.getGlobalTasks(...actor('outsider'), { projectId: id, type: 'TASK' });
      expect(stranger.counts.total).toBe(0);
    });
  });

  // Last: it removes the earlier designs so that only its own are waiting for Drive.
  describe('with Google Drive connected', () => {
    const drive = {
      files: [] as Array<{ id: string; name: string; key: string | null; body: Buffer; trashed?: boolean }>,
      uploads: 0,
      mode: 'ok' as 'ok' | 'down' | 'lose-answer',
    };
    let sync: any;
    let storage: any;
    let privateStore: any;

    const unavailable = () => Object.assign(new Error('Drive is unavailable'), { status: 503 });
    /** Stands in for Google's Drive client; the real storage provider runs against it. */
    const client = {
      files: {
        list: async ({ q }: { q: string }) => {
          if (drive.mode === 'down') throw unavailable();
          const key = /value='([0-9a-f]+)'/.exec(q)?.[1];
          return {
            data: { files: drive.files.filter((f) => f.key === key && !f.trashed).map((f) => ({ id: f.id })) },
          };
        },
        create: async ({ requestBody, media }: any) => {
          if (drive.mode === 'down') throw unavailable();
          const parts: Buffer[] = [];
          for await (const part of media.body) parts.push(Buffer.from(part));
          const id = `drive${crypto.randomBytes(8).toString('hex')}`;
          drive.uploads += 1;
          drive.files.push({
            id,
            name: requestBody.name,
            key: requestBody.appProperties?.flowtriumUpload ?? null,
            body: Buffer.concat(parts),
          });
          if (drive.mode === 'lose-answer') {
            drive.mode = 'ok';
            throw unavailable();
          }
          return { data: { id } };
        },
        delete: async ({ fileId }: { fileId: string }) => {
          drive.files = drive.files.filter((f) => f.id !== fileId);
          return { data: {} };
        },
        get: async ({ fileId, alt }: { fileId: string; alt?: string }) => {
          if (drive.mode === 'down') throw unavailable();
          const found = drive.files.find((f) => f.id === fileId);
          if (!found) throw Object.assign(new Error('File not found'), { status: 404 });
          return alt === 'media'
            ? { data: Readable.from([found.body]) }
            : {
                data: {
                  id: found.id,
                  mimeType: 'image/png',
                  name: found.name,
                  trashed: found.trashed === true,
                  appProperties: found.key ? { flowtriumUpload: found.key } : undefined,
                },
              };
        },
        update: async ({ fileId, requestBody }: { fileId: string; requestBody: { trashed?: boolean } }) => {
          const found = drive.files.find((f) => f.id === fileId)!;
          found.trashed = requestBody.trashed === true;
          return { data: { id: fileId } };
        },
      },
    };

    const inDrive = (name: string) => drive.files.filter((f) => f.name === name);
    const onDisk = (storageKey: string) => fs.existsSync(privateStore.privatePathOf(storageKey));

    beforeAll(async () => {
      sync = await import('../services/design-drive-sync.service');
      storage = await import('../services/storage.service');
      privateStore = await import('../services/design-storage');
      const googleDrive = await import('../services/google-drive.service');
      jest.spyOn(googleDrive, 'getAuthenticatedDriveClient').mockResolvedValue(client as any);
      jest.spyOn(googleDrive, 'resolveTaskUploadFolder').mockResolvedValue('task-folder');
      jest.spyOn(googleDrive, 'ensureFlowtriumRootFolder').mockResolvedValue('root-folder');

      // Review comments point at versions, so they go first.
      const { DeliverableVersionAnnotation } = await import('../models/task-deliverable-annotation.model');
      await DeliverableVersionAnnotation.destroy({ where: { organizationId: orgA } });
      await M.Version.destroy({ where: { organizationId: orgA } });
      await M.Deliverable.destroy({ where: { organizationId: orgA } });
      const { OrganizationIntegration } = await import('../models/organization-integration.model');
      await OrganizationIntegration.create({
        organizationId: orgA,
        provider: 'GOOGLE_DRIVE',
        status: 'CONNECTED',
        connectedByUserId: ids.owner,
      } as any);
      storage.invalidateOrganizationProvider(orgA);
    });

    afterAll(async () => {
      const { OrganizationIntegration } = await import('../models/organization-integration.model');
      await OrganizationIntegration.destroy({ where: { organizationId: orgA } });
      storage.invalidateOrganizationProvider(orgA);
      jest.restoreAllMocks();
    });

    it('sends nothing to Drive while a design is a draft', async () => {
      const taskId = await newTask();
      const d = await draft('employee', taskId, 'drivedraft');
      await settle();
      expect(await sync.syncPendingDesigns(orgA)).toEqual({ synced: 0, failed: 0 });
      expect(drive.uploads).toBe(0);

      const row = await versionRow(d.versionId);
      expect(row.storageKey.startsWith('private/')).toBe(true);
      expect(row.driveFileId).toBeNull();
      expect(onDisk(row.storageKey)).toBe(true);

      const download = `/api/tasks/${taskId}/deliverables/${d.id}/versions/${d.versionId}/download`;
      expect((await api('owner', 'GET', download)).status).toBe(404);
      const mine = await fetch(`${base}${download}`, { headers: { authorization: `Bearer ${tokens.employee}` } });
      expect(mine.status).toBe(200);
      const name = row.storageKey.slice('private/'.length);
      for (const url of [`/uploads/.private/${name}`, `/uploads/${row.storageKey}`, `/uploads/%2Eprivate/${name}`]) {
        expect((await fetch(`${base}${url}`)).status).toBe(404);
      }
    });

    it('keeps the submission and the file when Drive fails, then copies it once on retry', async () => {
      const taskId = await newTask();
      const d = await draft('employee', taskId, 'driveretry');
      const key = (await versionRow(d.versionId)).storageKey;
      drive.mode = 'down';
      await submit('employee', taskId);
      await settle();
      expect(await sync.syncDesignFile(orgA, key)).toBe('failed');
      expect(await statusOf(taskId)).toBe(statusIds['Under Review']);
      expect(inDrive('driveretry.png')).toHaveLength(0);
      expect(await designs.downloadVersion(...actor('owner'), taskId, d.id, d.versionId)).toHaveProperty('filePath');

      const before = await versionRow(d.versionId);
      drive.mode = 'ok';
      expect(await sync.syncDesignFile(orgA, key)).toBe('synced');
      const after = await versionRow(d.versionId);
      expect(inDrive('driveretry.png')).toHaveLength(1);
      expect(after.driveFileId).toBe(inDrive('driveretry.png')[0].id);
      expect(after.updatedAt).toEqual(before.updatedAt);
      expect(after.submittedAt).toEqual(before.submittedAt);
      expect(onDisk(key)).toBe(false);
      expect(await designs.downloadVersion(...actor('owner'), taskId, d.id, d.versionId)).toHaveProperty('stream');

      expect(await sync.syncDesignFile(orgA, key)).toBe('skipped');
      expect(inDrive('driveretry.png')).toHaveLength(1);
      const logs = await M.ActivityLog.findAll({ where: { taskId } });
      expect(logs.filter((l: any) => l.details?.transition === 'SUBMITTED_FOR_REVIEW')).toHaveLength(1);
    });

    it('reuses an upload whose answer was lost instead of copying it again', async () => {
      const taskId = await newTask();
      const d = await draft('employee', taskId, 'drivelost');
      const key = (await versionRow(d.versionId)).storageKey;
      drive.mode = 'lose-answer';
      await submit('employee', taskId);
      await settle();
      expect((await versionRow(d.versionId)).driveFileId).toBeNull();
      await sync.syncDesignFile(orgA, key);
      expect(inDrive('drivelost.png')).toHaveLength(1);
      expect((await versionRow(d.versionId)).driveFileId).toBe(inDrive('drivelost.png')[0].id);
    });

    it('copies a file once when two retries run together', async () => {
      const taskId = await newTask();
      const d = await draft('employee', taskId, 'drivepair');
      const key = (await versionRow(d.versionId)).storageKey;
      drive.mode = 'down';
      await submit('employee', taskId);
      await settle();
      drive.mode = 'ok';
      await Promise.all([sync.syncDesignFile(orgA, key), sync.syncDesignFile(orgA, key)]);
      expect(inDrive('drivepair.png')).toHaveLength(1);
    });

    it('keeps a revised version out of Drive until it is resubmitted', async () => {
      const taskId = await newTask();
      const d = await draft('employee', taskId, 'driverevise');
      await submit('employee', taskId);
      await settle();
      await sync.syncPendingDesigns(orgA);
      await designs.rejectVersion(...actor('owner'), taskId, d.id, d.versionId, 'Again');
      const uploadsBefore = drive.uploads;

      const second = await upload('employee', taskId, d.id, 'driverevise-v2.png');
      await settle();
      await sync.syncPendingDesigns(orgA);
      expect(drive.uploads).toBe(uploadsBefore);
      await expect(designs.getVersion(...actor('owner'), taskId, d.id, second.id)).rejects.toThrow('Version not found');

      await submit('employee', taskId);
      await settle();
      await sync.syncPendingDesigns(orgA);
      expect(inDrive('driverevise-v2.png')).toHaveLength(1);
      expect(inDrive('driverevise.png')).toHaveLength(1);
    });

    it('trashes only Drive files Flowtrium can prove it uploaded, and retries a failure', async () => {
      const retention = await import('../services/design-retention.service');
      const { DesignFileExpiration } = await import('../models/design-file-expiration.model');
      const taskId = await newTask();

      // A rejected version Flowtrium uploaded itself, then replaced and approved.
      const d = await draft('employee', taskId, 'driveold');
      await submit('employee', taskId);
      await settle();
      await sync.syncPendingDesigns(orgA);
      await designs.rejectVersion(...actor('owner'), taskId, d.id, d.versionId, 'Old');
      const second = await upload('employee', taskId, d.id, 'driveold-v2.png');
      await submit('employee', taskId);
      await settle();
      await sync.syncPendingDesigns(orgA);
      await approve('owner', taskId, { id: d.id, versionId: second.id });
      await reviews.approveTask(...actor('owner'), taskId);

      // Two older Drive records: one without Flowtrium's tag, one Drive no longer shows to this app.
      const legacy = async (name: string, driveFileId: string) => {
        const design = await M.Deliverable.create({
          organizationId: orgA,
          taskId,
          name,
          requiresApproval: true,
          approvalStatus: DeliverableApprovalState.APPROVED,
          latestVersionNumber: 2,
          createdBy: ids.employee,
        });
        const row = (versionNumber: number, status: DeliverableApprovalState, fileId: string) =>
          M.Version.create({
            organizationId: orgA,
            deliverableId: design.id,
            versionNumber,
            deliveryType: 'DESIGN',
            originalName: `${name}.png`,
            storageKey: fileId,
            driveFileId: fileId,
            approvalStatus: status,
            uploadedBy: ids.employee,
          });
        const old = await row(1, DeliverableApprovalState.REJECTED, driveFileId);
        const current = await row(2, DeliverableApprovalState.APPROVED, `${driveFileId}current`);
        await age([old.id, current.id]);
        return old.id as string;
      };
      drive.files.push({ id: 'untaggedfile', name: 'theirs.png', key: null, body: Buffer.from('x') });
      const untagged = await legacy('untagged', 'untaggedfile');
      const invisible = await legacy('invisible', 'invisiblefile');
      await age([d.versionId, second.id]);

      // The dry run does not contact Drive, so even with Drive unreachable it reports, and confirms nothing there.
      drive.mode = 'down';
      const dryRun = await retention.retentionReport({ organizationId: orgA });
      expect(dryRun.eligible).toHaveLength(3);
      expect(dryRun.driveUnverified.files).toBe(3);
      expect(dryRun.confirmed).toEqual({ files: 0, bytes: 0, privateBytes: 0, localBytes: 0 });
      expect(drive.files.some((f) => f.trashed)).toBe(false);
      drive.mode = 'ok';

      process.env.DESIGN_RETENTION_CLEANUP_ENABLED = 'true';
      try {
        drive.mode = 'down';
        const failed = await retention.runRetentionCleanup({ organizationId: orgA });
        expect(failed.removed).toBe(0);
        expect(failed.failed).toBeGreaterThan(0);
        expect(drive.files.some((f) => f.trashed)).toBe(false);

        drive.mode = 'ok';
        const result = await retention.runRetentionCleanup({ organizationId: orgA });
        expect(result).toMatchObject({ removed: 1, notManaged: 2, failed: 0 });
      } finally {
        delete process.env.DESIGN_RETENTION_CLEANUP_ENABLED;
      }

      expect(inDrive('driveold.png')[0].trashed).toBe(true);
      expect(inDrive('driveold-v2.png')[0].trashed).toBeFalsy();
      expect(inDrive('theirs.png')[0].trashed).toBeFalsy();
      expect((await DesignFileExpiration.findOne({ where: { versionId: d.versionId } }))?.status).toBe('DELETED');
      for (const versionId of [untagged, invisible]) {
        const record = await DesignFileExpiration.findOne({ where: { versionId } });
        expect(record?.status).not.toBe('DELETED');
      }
    });

    it('deletes the private file of a replaced or removed draft, and of a deleted task', async () => {
      const taskId = await newTask();
      const d = await draft('employee', taskId, 'driveclean');
      const first = (await versionRow(d.versionId)).storageKey;
      const second = await upload('employee', taskId, d.id, 'driveclean-v2.png');
      const secondKey = (await versionRow(second.id)).storageKey;
      expect(onDisk(first)).toBe(false);
      await designs.removeDraft(...actor('employee'), taskId, d.id);
      expect(onDisk(secondKey)).toBe(false);

      const other = await draft('employee', taskId, 'drivedeleted');
      const otherKey = (await versionRow(other.versionId)).storageKey;
      await taskService.deleteTask(...actor('owner'), taskId);
      expect(onDisk(otherKey)).toBe(false);
      expect(inDrive('drivedeleted.png')).toHaveLength(0);
    });
  });

  describe('the design approvals list', () => {
    let rules: typeof import('../services/approval-list-rules');
    let CoManager: any;
    let Override: any;
    let Permission: any;
    let today = '';
    let matrix = '';
    const rows: Record<string, { taskId: string; id: string; versionId: string }> = {};

    interface Fabricated {
      project: string;
      name: string;
      status?: DeliverableApprovalState;
      taskStatus?: string;
      assignee?: Who;
      assignedBy?: Who | null;
      uploadedBy?: Who;
      submittedBy?: Who;
      submittedAt?: Date;
      decidedBy?: Who;
      decidedAt?: Date;
      deadline?: string | null;
      parentTaskId?: string | null;
      taskTitle?: string;
    }

    /** A submitted design as the database holds it, without a file: what the list and the decision rules read. */
    async function fabricate(f: Fabricated) {
      const status = f.status ?? DeliverableApprovalState.PENDING_APPROVAL;
      const assignee = f.assignee ?? 'employee';
      const task = await M.Task.create({
        organizationId: orgA,
        projectId: f.project,
        parentTaskId: f.parentTaskId ?? null,
        taskType: f.parentTaskId ? TaskType.SUBTASK : TaskType.TASK,
        title: f.taskTitle ?? `Task for ${f.name}`,
        statusId: statusIds[f.taskStatus ?? 'Under Review'],
        assigneeId: ids[assignee],
        assignedBy: f.assignedBy === null ? null : ids[f.assignedBy ?? 'manager'],
        createdBy: ids.manager,
        priority: 'MEDIUM',
        progress: 0,
        deadline: f.deadline ?? null,
      });
      const design = await M.Deliverable.create({
        organizationId: orgA,
        taskId: task.id,
        name: f.name,
        requiresApproval: true,
        approvalStatus: status,
        latestVersionNumber: 1,
        createdBy: ids[assignee],
      });
      const version = await M.Version.create({
        organizationId: orgA,
        deliverableId: design.id,
        versionNumber: 1,
        deliveryType: 'DESIGN',
        originalName: `${f.name}.png`,
        approvalStatus: status,
        uploadedBy: ids[f.uploadedBy ?? assignee],
        submittedBy: ids[f.submittedBy ?? assignee],
        submittedAt: f.submittedAt ?? new Date(),
        decidedBy: f.decidedBy ? ids[f.decidedBy] : null,
        decidedAt: f.decidedAt ?? null,
      });
      return { taskId: task.id as string, id: design.id as string, versionId: version.id as string };
    }

    const listAs = (who: Who, query: Record<string, unknown> = {}, role: AppRole = roleOf[who]) =>
      approvals.listApprovals(role, ids[who], orgA, { limit: 100, ...query });

    /** Every page of one list. */
    async function everyPage(who: Who, query: Record<string, unknown>) {
      const first = await listAs(who, { ...query, page: 1 });
      const items = [...first.items];
      for (let page = 2; page <= first.pagination.totalPages; page++) {
        const next = await listAs(who, { ...query, page });
        expect(next.pagination.total).toBe(first.pagination.total);
        items.push(...next.items);
      }
      return { items, total: first.pagination.total as number, pages: first.pagination.totalPages as number };
    }

    const namesIn = (result: { items: any[] }) => result.items.map((i: any) => i.name).sort();
    const decidableIn = (result: { items: any[] }) =>
      result.items.filter((i: any) => i.canDecide).map((i: any) => i.name).sort();
    const shiftedDay = (offset: number) => {
      const day = new Date(`${today}T00:00:00Z`);
      day.setUTCDate(day.getUTCDate() + offset);
      return day.toISOString().slice(0, 10);
    };

    beforeAll(async () => {
      rules = await import('../services/approval-list-rules');
      CoManager = (await import('../models/project-co-manager.model')).ProjectCoManager;
      Override = (await import('../models/permission-override.model')).UserPermissionOverride;
      Permission = (await import('../models/permission.model')).Permission;
      today = rules.dateIn('Asia/Kolkata', new Date());

      matrix = await newProject('Approval matrix');
      await M.ProjectMember.create({ organizationId: orgA, projectId: matrix, userId: ids.manager, roleInProject: 'MANAGER' });
      await M.ProjectMember.create({ organizationId: orgA, projectId: matrix, userId: ids.colleague, roleInProject: 'MEMBER' });
      await CoManager.create({ organizationId: orgA, projectId: matrix, userId: ids.recipient, canApproveWork: true });
      const make = async (name: string, extra: Partial<Fabricated>) => {
        rows[name] = await fabricate({ project: matrix, name, taskTitle: name, ...extra });
      };
      await make('by-manager', { deadline: today });
      await make('by-owner', { assignedBy: 'owner', deadline: shiftedDay(1) });
      await make('by-colleague', { assignedBy: 'colleague', deadline: shiftedDay(-1) });
      await make('manager-own', { assignee: 'manager', assignedBy: 'colleague' });
      await make('manager-upload', { uploadedBy: 'manager' });
      await make('owner-own', { assignee: 'owner' });
    });

    async function restricted(who: Who, key: string, accessLevel: string, run: () => Promise<void>) {
      const permission = await Permission.findOne({ where: { key } });
      const where = { organizationId: orgA, userId: ids[who], permissionId: permission.id };
      await Override.create({ ...where, accessLevel });
      try {
        await run();
      } finally {
        await Override.destroy({ where });
      }
    }

    const ALL_SIX = ['by-colleague', 'by-manager', 'by-owner', 'manager-own', 'manager-upload', 'owner-own'];
    const expected: Array<[string, Who, AppRole, string[]]> = [
      ['the Owner, their own work included', 'owner', AppRole.OWNER, ALL_SIX],
      ['an Admin', 'outsider', AppRole.ADMIN, ALL_SIX],
      ['the project manager, never their own work or upload, nor what the Owner assigned', 'manager', AppRole.MANAGER,
        ['by-colleague', 'by-manager', 'owner-own']],
      ['whoever assigned the task', 'colleague', AppRole.EMPLOYEE, ['by-colleague', 'manager-own']],
      ['a co-manager who may approve', 'recipient', AppRole.EMPLOYEE,
        ['by-colleague', 'by-manager', 'manager-own', 'manager-upload', 'owner-own']],
      ['the employee doing the work', 'employee', AppRole.EMPLOYEE, []],
    ];

    it.each(expected)('offers Review to %s', async (_label, who, role, decidable) => {
      const result = await listAs(who, { projectId: matrix }, role);
      expect(decidableIn(result)).toEqual(decidable);
      // The list, built in bulk, says what the single-design endpoint says.
      for (const item of result.items as any[]) {
        const versions = await designs.listVersions(role, ids[who], orgA, item.taskId, item.id);
        expect({ name: item.name, canDecide: versions[versions.length - 1].canDecide }).toEqual({
          name: item.name,
          canDecide: item.canDecide,
        });
      }
      const mine = await listAs(who, { projectId: matrix, card: 'AWAITING_MY_REVIEW' }, role);
      expect(namesIn(mine)).toEqual(decidable);
    });

    it('lists only what is theirs to approve or to follow', async () => {
      expect(namesIn(await listAs('employee', { projectId: matrix }))).toEqual(
        ['by-colleague', 'by-manager', 'by-owner', 'manager-upload'],
      );
      expect(namesIn(await listAs('colleague', { projectId: matrix }))).toEqual(['by-colleague', 'manager-own']);
    });

    it('presents what a record stands for now, not only what it was once decided: an open revision round or an undecided higher level overrides an approved record here too', async () => {
      const { TaskIntegration } = await import('../models/task-integration.model');

      // Its own project: the fixed six-item lists above and below belong to the shared `matrix` project and must
      // not gain these extra tasks.
      const effective = await newProject('Effective status matrix');

      const red = await fabricate({ project: effective, name: 'effective-red', taskTitle: 'effective-red', status: DeliverableApprovalState.APPROVED });
      await M.ActivityLog.create({
        organizationId: orgA,
        taskId: red.taskId,
        userId: ids.owner,
        action: 'UPDATED',
        details: { type: 'REVISION_REQUESTED', deliverableId: red.id, versionNumber: 1, decision: 'REJECTED' },
      });

      const amber = await fabricate({ project: effective, name: 'effective-amber', taskTitle: 'effective-amber', status: DeliverableApprovalState.APPROVED });
      await M.ActivityLog.create({
        organizationId: orgA,
        taskId: amber.taskId,
        userId: ids.owner,
        action: 'UPDATED',
        details: { type: 'REVISION_REQUESTED', deliverableId: amber.id, versionNumber: 1, decision: 'CHANGES_REQUESTED' },
      });

      const pending = await fabricate({ project: effective, name: 'effective-pending', taskTitle: 'effective-pending', status: DeliverableApprovalState.APPROVED });
      const pendingCopy = await M.Deliverable.create({
        organizationId: orgA, taskId: pending.taskId, name: 'effective-pending copy', requiresApproval: true, latestVersionNumber: 1, createdBy: ids.owner,
      });
      const pendingCopyVersion = await M.Version.create({
        organizationId: orgA, deliverableId: pendingCopy.id, versionNumber: 1, deliveryType: 'DESIGN', originalName: 'copy.png',
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL, uploadedBy: ids.employee,
      });
      await TaskIntegration.create({
        id: pendingCopyVersion.id, organizationId: orgA, parentTaskId: pending.taskId, subtaskId: pending.taskId,
        sourceVersionId: pending.versionId, deliverableId: pendingCopy.id, integratedBy: ids.employee,
      });

      const green = await fabricate({ project: effective, name: 'effective-green', taskTitle: 'effective-green', status: DeliverableApprovalState.APPROVED });
      const greenCopy = await M.Deliverable.create({
        organizationId: orgA, taskId: green.taskId, name: 'effective-green copy', requiresApproval: true, latestVersionNumber: 1, createdBy: ids.owner,
      });
      const greenCopyVersion = await M.Version.create({
        organizationId: orgA, deliverableId: greenCopy.id, versionNumber: 1, deliveryType: 'DESIGN', originalName: 'copy.png',
        approvalStatus: DeliverableApprovalState.APPROVED, uploadedBy: ids.employee,
      });
      await TaskIntegration.create({
        id: greenCopyVersion.id, organizationId: orgA, parentTaskId: green.taskId, subtaskId: green.taskId,
        sourceVersionId: green.versionId, deliverableId: greenCopy.id, integratedBy: ids.employee,
      });

      const byName = (result: { items: any[] }) => new Map(result.items.map((i: any) => [i.name, i]));
      const all = byName(await listAs('owner', { projectId: effective }));
      expect(all.get('effective-red')).toMatchObject({ approvalStatus: 'APPROVED', effectiveApprovalStatus: 'REJECTED' });
      expect(all.get('effective-amber')).toMatchObject({ approvalStatus: 'APPROVED', effectiveApprovalStatus: 'CHANGES_REQUESTED' });
      expect(all.get('effective-pending')).toMatchObject({ approvalStatus: 'APPROVED', effectiveApprovalStatus: 'PENDING_APPROVAL' });
      expect(all.get('effective-green')).toMatchObject({ approvalStatus: 'APPROVED', effectiveApprovalStatus: 'APPROVED' });

      // The counts and the status tabs follow what is presented, not the preserved record: nothing here lets an
      // owner-rejected or still-pending-above design hide in "Approved", or keeps a fully satisfied one out of it.
      const approvedOnly = await listAs('owner', { projectId: effective, status: DeliverableApprovalState.APPROVED });
      expect(namesIn(approvedOnly)).not.toContain('effective-red');
      expect(namesIn(approvedOnly)).not.toContain('effective-amber');
      expect(namesIn(approvedOnly)).not.toContain('effective-pending');
      expect(namesIn(approvedOnly)).toContain('effective-green');
      expect(namesIn(await listAs('owner', { projectId: effective, status: DeliverableApprovalState.REJECTED }))).toContain('effective-red');
      expect(namesIn(await listAs('owner', { projectId: effective, status: DeliverableApprovalState.CHANGES_REQUESTED }))).toContain('effective-amber');
      expect(namesIn(await listAs('owner', { projectId: effective, status: DeliverableApprovalState.PENDING_APPROVAL }))).toContain('effective-pending');
      expect(all.get('effective-red').approvalStatus).toBe('APPROVED');
    });

    it('offers nothing to someone whose Edit Approvals permission was reduced', async () => {
      await restricted('manager', 'EDIT_APPROVALS', 'VIEW', async () => {
        const result = await listAs('manager', { projectId: matrix });
        expect(decidableIn(result)).toEqual([]);
        expect(result.summary.awaitingMyReview).toBe(0);
        const one = rows['by-manager'];
        const versions = await designs.listVersions(...actor('manager'), one.taskId, one.id);
        expect(versions[versions.length - 1].canDecide).toBe(false);
      });
    });

    it('needs both View Approvals and View Tasks', async () => {
      expect((await api('manager', 'GET', '/api/approvals')).status).toBe(200);
      for (const key of ['VIEW_TASKS', 'VIEW_APPROVALS']) {
        await restricted('manager', key, 'NONE', async () => {
          const refused = await api('manager', 'GET', '/api/approvals');
          expect(refused.status).toBe(403);
          expect(JSON.stringify(refused.body)).not.toContain('by-manager');
          expect(await approvals.designsAwaitingReview(...actor('manager'))).toEqual({ total: 0, items: [] });
        });
      }
    });

    it('refuses filters it does not know', async () => {
      for (const query of ['card=EVERYTHING', 'view=OTHERS', 'sort=name', 'submittedFrom=2026-02-30', 'projectId=1']) {
        expect((await api('owner', 'GET', `/api/approvals?${query}`)).status).toBe(422);
      }
    });

    it('shows another organization none of it: records, counts or project choices', async () => {
      const theirs = await approvals.listApprovals(AppRole.OWNER, ids.otherOwner, orgB, { projectId: matrix });
      expect(theirs.items).toEqual([]);
      expect(theirs.pagination.total).toBe(0);
      expect(JSON.stringify(theirs)).not.toContain('Approval matrix');
    });

    it('gives each card the number its list holds, for every viewer', async () => {
      const cards = {
        AWAITING_MY_REVIEW: 'awaitingMyReview',
        DUE_TODAY: 'dueToday',
        OVERDUE: 'overdue',
        RECENTLY_APPROVED: 'recentlyApproved',
      } as const;
      for (const who of ['owner', 'manager', 'colleague', 'recipient', 'employee'] as const) {
        const { summary } = await listAs(who, {});
        for (const [card, key] of Object.entries(cards)) {
          const filtered = await everyPage(who, { card, limit: 3 });
          expect({ who, card, total: filtered.total, listed: filtered.items.length }).toEqual({
            who,
            card,
            total: summary[key],
            listed: summary[key],
          });
        }
        // Filtering the list never changes the cards.
        expect((await listAs(who, { projectId: matrix, search: 'nothing-matches' })).summary).toEqual(summary);
      }
      expect(namesIn(await listAs('owner', { projectId: matrix, card: 'DUE_TODAY' }))).toEqual(['by-manager']);
      expect(namesIn(await listAs('owner', { projectId: matrix, card: 'OVERDUE' }))).toEqual(['by-colleague']);
      // Urgency counts only what waits on the viewer.
      expect(namesIn(await listAs('employee', { projectId: matrix, card: 'OVERDUE' }))).toEqual([]);
    });

    it('calls the last seven calendar days in the organization timezone recent', async () => {
      const project = await newProject('Recently approved');
      const since = rules.recentSince(today);
      const firstMoment = new Date(`${since}T00:00:30+05:30`);
      const approved = { status: DeliverableApprovalState.APPROVED, decidedBy: 'manager' as Who, taskStatus: 'Completed' };
      await fabricate({ project, name: 'first-moment', ...approved, decidedAt: firstMoment });
      await fabricate({ project, name: 'a-minute-early', ...approved, decidedAt: new Date(firstMoment.getTime() - 60_000) });
      await fabricate({ project, name: 'just-now', ...approved, decidedAt: new Date() });
      const superseded = await fabricate({ project, name: 'resubmitted', ...approved, decidedAt: new Date() });
      await M.Version.create({
        organizationId: orgA,
        deliverableId: superseded.id,
        versionNumber: 2,
        deliveryType: 'DESIGN',
        originalName: 'resubmitted-2.png',
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        uploadedBy: ids.employee,
        submittedBy: ids.employee,
        submittedAt: new Date(),
      });
      await M.Deliverable.update(
        { latestVersionNumber: 2, approvalStatus: DeliverableApprovalState.PENDING_APPROVAL },
        { where: { id: superseded.id } },
      );
      expect(namesIn(await listAs('owner', { projectId: project, card: 'RECENTLY_APPROVED' }))).toEqual(
        ['first-moment', 'just-now'],
      );
    });

    it('combines search, project, status and submission dates, in the organization timezone', async () => {
      const project = await newProject('Combined filters');
      // 23:50 on 10 March in Kolkata is still 10 March there.
      const late = new Date('2026-03-10T23:50:00+05:30');
      await fabricate({ project, name: '100%_done', submittedAt: late });
      await fabricate({ project, name: '100XXdone', submittedAt: late });
      await fabricate({ project, name: '100%_done later', submittedAt: new Date('2026-03-11T00:10:00+05:30') });
      await fabricate({
        project,
        name: '100%_done approved',
        submittedAt: late,
        status: DeliverableApprovalState.APPROVED,
      });
      const filters = {
        projectId: project,
        search: '100%_',
        submittedFrom: '2026-03-10',
        submittedTo: '2026-03-10',
      };
      const all = await listAs('owner', filters);
      expect(namesIn(all)).toEqual(['100%_done', '100%_done approved']);
      expect(all.statusCounts).toMatchObject({ ALL: 2, PENDING_APPROVAL: 1, APPROVED: 1 });
      const pending = await listAs('owner', { ...filters, status: DeliverableApprovalState.PENDING_APPROVAL });
      expect(namesIn(pending)).toEqual(['100%_done']);
      expect(pending.pagination.total).toBe(1);
      // The tabs keep their numbers while one of them is selected.
      expect(pending.statusCounts).toEqual(all.statusCounts);
      // The search also matches the project's name, which every design in it carries. On that day three designs were
      // submitted (the one at 00:10 the next day is not), and their names are not searched for here.
      expect((await listAs('owner', { ...filters, search: 'combined FILTERS' })).pagination.total).toBe(3);
    });

    it('reaches every one of more than a hundred records, once, in a stable order', async () => {
      const project = await newProject('Paged approvals');
      const submittedAt = new Date('2026-04-01T10:00:00Z');
      const made: string[] = [];
      // The same submission time throughout, so only the tie-breaker orders them.
      for (let i = 0; i < 105; i++) {
        made.push((await fabricate({ project, name: `paged-${i}`, submittedAt })).id);
      }
      for (const sort of ['NEWEST', 'OLDEST', 'URGENCY']) {
        const walked = await everyPage('owner', { projectId: project, deliveryType: 'DESIGN', sort, limit: 10 });
        expect(walked.total).toBe(105);
        expect(walked.pages).toBe(11);
        expect(walked.items.map((i: any) => i.id)).toEqual([...made].sort());
      }
      const beyond = await listAs('owner', { projectId: project, page: 99, limit: 10 });
      expect(beyond.items).toEqual([]);
      expect(beyond.pagination.total).toBe(105);

      // The dashboard's number is not limited to the designs it lists.
      const { getDashboard } = await import('../services/dashboard.service');
      const dashboard: any = await getDashboard(...actor('owner'));
      const { summary } = await listAs('owner', { deliveryType: 'DESIGN' });
      expect(summary.awaitingMyReview).toBeGreaterThanOrEqual(105);
      expect(dashboard.summary.designsAwaitingMyReview).toBe(summary.awaitingMyReview);
      expect(dashboard.pendingApprovals.length).toBeLessThanOrEqual(5);
      const cards = await api('owner', 'GET', '/api/projects/summary');
      expect(cards.body.data.designsAwaitingMyReview).toBe(summary.awaitingMyReview);
    });

    it('keeps a hidden subtask out of records, search and project choices, and never names its parent', async () => {
      const project = await newProject('Hidden subtask project');
      const parent = await M.Task.create({
        organizationId: orgA,
        projectId: project,
        title: 'Zeta parent',
        statusId: statusIds.Assigned,
        createdBy: ids.manager,
        taskType: TaskType.TASK,
        priority: 'MEDIUM',
        progress: 0,
      });
      // The employee submitted it once; it has since been given to someone else.
      await fabricate({
        project,
        name: 'zeta-design',
        taskTitle: 'Zeta subtask',
        parentTaskId: parent.id,
        assignee: 'outsider',
        submittedBy: 'employee',
        uploadedBy: 'employee',
      });

      const former = await listAs('employee', { search: 'zeta' });
      expect(former.items).toEqual([]);
      expect(former.pagination.total).toBe(0);
      expect(former.projects.map((p: any) => p.id)).not.toContain(project);
      expect((await listAs('employee', { view: 'MY_SUBMISSIONS', projectId: project })).items).toEqual([]);

      const current = await listAs('outsider', { search: 'zeta' });
      expect(namesIn(current)).toEqual(['zeta-design']);
      expect(current.projects.map((p: any) => p.id)).toContain(project);
      expect(JSON.stringify(current)).not.toContain('Zeta parent');
    });

    it('counts assigned work and past submissions as mine, and names the submitter rather than the uploader', async () => {
      // The manager is given a task in a project they have no part in running.
      const project = await newProject('Not run by the manager', ids.owner);
      await fabricate({ project, name: 'managers-assignment', assignee: 'manager', assignedBy: 'owner' });
      const sent = await fabricate({
        project: matrix,
        name: 'sent-by-colleague',
        uploadedBy: 'employee',
        submittedBy: 'colleague',
      });
      try {
        expect(namesIn(await listAs('manager', { view: 'MY_SUBMISSIONS', projectId: project }))).toEqual(
          ['managers-assignment'],
        );
        const [item] = (await listAs('colleague', { view: 'MY_SUBMISSIONS', projectId: matrix })).items as any[];
        expect(item.name).toBe('sent-by-colleague');
        expect(item.submitter.name).toBe('colleague Test');
        expect(item.latestVersion.uploader.name).toBe('employee Test');
        expect(item.latestVersion.submittedAt).toBeTruthy();
      } finally {
        // Versions first: the design refers to them, and the task must not outlive its design in the shared project.
        await M.Version.destroy({ where: { deliverableId: sent.id } });
        await M.Deliverable.destroy({ where: { id: sent.id } });
        await M.Task.destroy({ where: { id: sent.taskId } });
      }
    });

    it('keeps closed projects in the history and lets nothing be decided in them', async () => {
      const project = await newProject('Closing approvals');
      const one = await fabricate({ project, name: 'closing-design', deadline: shiftedDay(-3) });
      const before = (await listAs('owner', {})).summary;

      for (const closed of [{ archivedAt: new Date() }, { archivedAt: null, status: ProjectStatusEnum.COMPLETED }]) {
        await M.Project.update(closed, { where: { id: project } });
        const result = await listAs('owner', { projectId: project });
        expect(result.items).toHaveLength(1);
        expect(result.items[0]).toMatchObject({ canDecide: false, inActiveReview: false });
        expect(result.items[0].task.projectState).toBe(closed.archivedAt ? 'archived' : 'completed');
        expect(result.summary.awaitingMyReview).toBe(before.awaitingMyReview - 1);
        expect(result.summary.overdue).toBe(before.overdue - 1);
        await expect(approve('owner', one.taskId, one)).rejects.toThrow('Forbidden');
        await expect(reviews.approveTask(...actor('owner'), one.taskId)).rejects.toThrow('Forbidden');
        await expect(reviews.rejectTask(...actor('owner'), one.taskId, 'No')).rejects.toThrow('Forbidden');
        expect((await versionRow(one.versionId)).approvalStatus).toBe(DeliverableApprovalState.PENDING_APPROVAL);
      }

      await M.Project.update({ status: ProjectStatusEnum.ACTIVE, archivedAt: null }, { where: { id: project } });
      expect((await listAs('owner', { projectId: project })).items[0].canDecide).toBe(true);
    });

    it('refuses to save a decision in a project archived while it was being made', async () => {
      const { lockOpenProject } = await import('../services/project-lock');
      const project = await newProject('Archived mid-decision');
      await M.Project.update({ archivedAt: new Date() }, { where: { id: project } });
      await expect(db.transaction((tx) => lockOpenProject(orgA, project, tx, { decision: true }))).rejects.toThrow(
        'This project is archived. Restore the project before approving or rejecting work.',
      );
    });

    it('follows a design out of review, through resubmission and past a newer private draft', async () => {
      const project = await newProject('Review rounds');
      const taskId = await newTask('employee', 'Rounds task', project);
      const d = await draft('employee', taskId, 'rounds-design');
      const row = async () => (await listAs('manager', { projectId: project })).items[0] as any;

      expect((await listAs('manager', { projectId: project })).items).toEqual([]);
      await submit('employee', taskId);
      expect(await row()).toMatchObject({ canDecide: true, inActiveReview: true, latestVersionNumber: 1 });

      // Sending the task back is refused while its required design awaits a decision: the task stays in review.
      await expect(reviews.rejectTask(...actor('manager'), taskId, 'Not yet')).rejects.toThrow(
        'Designs must be approved before the task can be approved or sent back for changes.',
      );
      expect(await row()).toMatchObject({
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        canDecide: true,
        inActiveReview: true,
      });

      await designs.requestChangesVersion(...actor('manager'), taskId, d.id, d.versionId, 'Tighter');
      expect(await row()).toMatchObject({ approvalStatus: DeliverableApprovalState.CHANGES_REQUESTED, canDecide: false });
      expect(namesIn(await listAs('manager', { projectId: project, view: 'MY_REVIEWS' }))).toEqual(['rounds-design']);

      await upload('employee', taskId, d.id, 'rounds-secret.png');
      const withDraft = await row();
      expect(withDraft.latestVersionNumber).toBe(1);
      expect(JSON.stringify(withDraft)).not.toContain('rounds-secret');

      await submit('employee', taskId);
      expect(await row()).toMatchObject({
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        latestVersionNumber: 2,
        canDecide: true,
      });
    });

    it('gives every timezone name the same answers, and each card the number its filter lists', async () => {
      // The organization's timezone is read by the database only as a set of instants, so an alias the database does
      // not know (Asia/Calcutta on some servers) must not break the list.
      const project = await newProject('Timezone consistency');
      const now = new Date();
      const fortyDaysAgo = new Date(now.getTime() - 40 * 86_400_000);
      const approved = { status: DeliverableApprovalState.APPROVED, decidedBy: 'manager' as Who, taskStatus: 'Completed' };
      await fabricate({ project, name: 'tz-approved-now', ...approved, decidedAt: now });
      await fabricate({ project, name: 'tz-approved-old', ...approved, decidedAt: fortyDaysAgo });
      const original = (await M.Organization.findByPk(orgA))!.timezone;
      try {
        for (const zone of ['Asia/Calcutta', 'Asia/Kolkata', 'UTC', 'America/New_York']) {
          await M.Organization.update({ timezone: zone }, { where: { id: orgA } });
          const { summary } = await listAs('owner', {});
          const recent = await everyPage('owner', { card: 'RECENTLY_APPROVED', limit: 50 });
          expect({ zone, listed: recent.total }).toEqual({ zone, listed: summary.recentlyApproved });
          expect(namesIn(recent)).toContain('tz-approved-now');
          expect(namesIn(recent)).not.toContain('tz-approved-old');

          const today = rules.dateIn(zone, now);
          const sameDay = await everyPage('owner', { projectId: project, submittedFrom: today, submittedTo: today, limit: 5 });
          expect(namesIn(sameDay)).toContain('tz-approved-now');
          const later = await listAs('owner', { projectId: project, submittedFrom: shiftedDay(3) });
          expect(later.items).toEqual([]);
        }
      } finally {
        await M.Organization.update({ timezone: original }, { where: { id: orgA } });
      }
    });

    it('tells the project page which task reviews wait on each viewer', async () => {
      const waiting = async (who: Who) => {
        const { tasks } = await taskService.getTasksByProject(...actor(who), matrix, { limit: 100 });
        return tasks.filter((t: any) => t.canDecideReview).map((t: any) => t.title).sort();
      };
      expect(await waiting('owner')).toEqual(ALL_SIX);
      // Their own task is excluded; uploading a design does not exclude a task review.
      expect(await waiting('manager')).toEqual(['by-colleague', 'by-manager', 'manager-upload', 'owner-own']);
      expect(await waiting('colleague')).toEqual(['by-colleague', 'manager-own']);
      expect(await waiting('recipient')).toEqual(
        ['by-colleague', 'by-manager', 'manager-own', 'manager-upload', 'owner-own'],
      );
      // Not a member of this project, so the project's tasks are not listed to them at all.
      await expect(waiting('employee')).rejects.toThrow('Forbidden');
      await expect(reviews.approveTask(...actor('manager'), rows['by-owner'].taskId)).rejects.toThrow('Forbidden');
      await restricted('manager', 'EDIT_APPROVALS', 'NONE', async () => {
        expect(await waiting('manager')).toEqual([]);
      });
    });
  });
  describe('review obligations: what each person must decide now', () => {
    let obligations: typeof import('../services/approval-obligations');
    let rules: typeof import('../services/approval-list-rules');
    let CoManager: any;
    let Override: any;
    let Permission: any;
    let today = '';
    let yesterday = '';
    const obl: Record<string, string> = {};
    let designD1 = { id: '', versionId: '' };
    let obligationsProject = '';
    const baseline: Record<string, { total: number; overdue: number; dueToday: number }> = {};

    const WHO = ['owner', 'manager', 'recipient', 'employee', 'colleague', 'outsider'] as const;

    /** One viewer's obligations: totals, and the ids of this fixture's records among them. */
    async function obligationsOf(who: Who | 'otherOwner') {
      const role = who === 'otherOwner' ? AppRole.OWNER : roleOf[who as Who];
      const orgId = who === 'otherOwner' ? orgB : orgA;
      const result = await obligations.reviewObligations(role, ids[who], orgId);
      return {
        total: result.total,
        overdue: result.taskReviews.overdue + result.designApprovals.overdue,
        dueToday: result.taskReviews.dueToday + result.designApprovals.dueToday,
        taskIds: result.taskReviewItems.map((i) => i.id),
        designIds: result.designApprovalItems.map((i) => i.id),
      };
    }
    const ours = (list: string[]) => list.filter((id) => Object.values(obl).includes(id)).sort();
    const expectedOurs = (names: string[]) => names.map((n) => obl[n]).sort();

    beforeAll(async () => {
      obligations = await import('../services/approval-obligations');
      rules = await import('../services/approval-list-rules');
      CoManager = (await import('../models/project-co-manager.model')).ProjectCoManager;
      Override = (await import('../models/permission-override.model')).UserPermissionOverride;
      Permission = (await import('../models/permission.model')).Permission;
      today = rules.dateIn('Asia/Kolkata', new Date());
      yesterday = rules.shiftDay(today, -1);

      // Baselines first: other fixtures in the organization may already have obligations for these people.
      for (const who of WHO) baseline[who] = await obligationsOf(who);
      baseline.otherOwner = await obligationsOf('otherOwner');

      const project = await newProject('Obligations');
      obligationsProject = project;
      await M.ProjectMember.create({ organizationId: orgA, projectId: project, userId: ids.colleague, roleInProject: 'MEMBER' });
      await M.ProjectMember.create({ organizationId: orgA, projectId: project, userId: ids.employee, roleInProject: 'MEMBER' });
      await CoManager.create({ organizationId: orgA, projectId: project, userId: ids.recipient, canApproveWork: true });
      const task = async (key: string, extra: Record<string, unknown>) => {
        const row = await M.Task.create({
          organizationId: orgA,
          projectId: project,
          title: `Obligation ${key}`,
          taskType: TaskType.TASK,
          statusId: statusIds['Under Review'],
          assigneeId: ids.employee,
          assignedBy: ids.manager,
          createdBy: ids.manager,
          priority: 'MEDIUM',
          progress: 0,
          ...extra,
        });
        obl[key] = row.id;
        return row;
      };
      // Assigned by the manager, due today: the manager, the co-manager and the Owner decide it; the assignee does not.
      await task('T1', { deadline: today });
      // Assigned by the Owner, overdue: only the Owner decides it.
      await task('T2', { assignedBy: ids.owner, deadline: yesterday });
      // A subtask of T1 given to someone outside the project: the manager (who runs it) and the co-manager decide it.
      await task('T3', { parentTaskId: obl.T1, taskType: TaskType.SUBTASK, assigneeId: ids.outsider });
      // Assigned to the colleague: the manager decides it; the colleague does not.
      await task('T4', { assigneeId: ids.colleague });
      // Not under review: nothing to decide.
      await task('T5', { statusId: statusIds.Assigned });

      // A design submitted on T4, awaiting a decision: one more obligation, distinct from T4's own review.
      const deliverable = await M.Deliverable.create({
        organizationId: orgA,
        taskId: obl.T4,
        name: 'Obligation design',
        requiresApproval: true,
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        latestVersionNumber: 1,
        createdBy: ids.colleague,
      });
      const version = await M.Version.create({
        organizationId: orgA,
        deliverableId: deliverable.id,
        versionNumber: 1,
        deliveryType: 'DESIGN',
        originalName: 'obligation.png',
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        uploadedBy: ids.employee,
        submittedBy: ids.colleague,
        submittedAt: new Date(),
      });
      designD1 = { id: deliverable.id, versionId: version.id };
      obl.D1 = deliverable.id;
      // A design on T5, which is not under review: nobody can decide it, so it is not an obligation.
      const notInReview = await M.Deliverable.create({
        organizationId: orgA,
        taskId: obl.T5,
        name: 'Not in review',
        requiresApproval: true,
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        latestVersionNumber: 1,
        createdBy: ids.employee,
      });
      await M.Version.create({
        organizationId: orgA,
        deliverableId: notInReview.id,
        versionNumber: 1,
        deliveryType: 'DESIGN',
        originalName: 'not-in-review.png',
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        uploadedBy: ids.employee,
        submittedBy: ids.employee,
        submittedAt: new Date(),
      });
    });

    it('gives the Owner every review and design they may decide, and no one else the Owner-assigned one', async () => {
      const owner = await obligationsOf('owner');
      expect(ours(owner.taskIds)).toEqual(expectedOurs(['T1', 'T2', 'T3', 'T4']));
      expect(ours(owner.designIds)).toEqual(expectedOurs(['D1']));
      expect(owner.total - baseline.owner.total).toBe(5);
      expect(owner.overdue - baseline.owner.overdue).toBe(1); // T2
      expect(owner.dueToday - baseline.owner.dueToday).toBe(1); // T1

      const manager = await obligationsOf('manager');
      expect(ours(manager.taskIds)).toEqual(expectedOurs(['T1', 'T3', 'T4']));
      expect(ours(manager.designIds)).toEqual(expectedOurs(['D1']));
      expect(manager.total - baseline.manager.total).toBe(4);
    });

    it('gives a co-manager with approval rights what the manager gets, and only that', async () => {
      const recipient = await obligationsOf('recipient');
      expect(ours(recipient.taskIds)).toEqual(expectedOurs(['T1', 'T3', 'T4']));
      expect(ours(recipient.designIds)).toEqual(expectedOurs(['D1']));
    });

    it('gives nothing to an assignee, a submitter or someone with no review to make', async () => {
      for (const who of ['employee', 'colleague', 'outsider'] as const) {
        const result = await obligationsOf(who);
        expect(ours(result.taskIds)).toEqual([]);
        expect(ours(result.designIds)).toEqual([]);
        expect(result.total).toBe(baseline[who].total);
      }
    });

    it('shows another organization none of these records', async () => {
      const theirs = await obligationsOf('otherOwner');
      expect(ours(theirs.taskIds)).toEqual([]);
      expect(ours(theirs.designIds)).toEqual([]);
      expect(theirs.total).toBe(baseline.otherOwner.total);
    });

    it('follows review decisions, resubmission and approval; reading does not clear an obligation', async () => {
      const before = await obligationsOf('owner');
      await reviews.getTaskReviewPage(...actor('owner'), obl.T4);
      await designs.listVersions(...actor('manager'), obl.T4, designD1.id);
      await api('owner', 'GET', '/api/approvals/obligations');
      expect(await obligationsOf('owner')).toEqual(before);

      // Rejecting T1 sends it back: it is no longer awaiting review, so nobody decides it.
      await reviews.rejectTask(...actor('manager'), obl.T1, 'Please revise');
      expect(ours((await obligationsOf('owner')).taskIds)).not.toContain(obl.T1);
      expect(ours((await obligationsOf('manager')).taskIds)).not.toContain(obl.T1);

      // Resubmitted: it waits for a decision again.
      await reviews.submitForReview(...actor('employee'), obl.T1);
      expect(ours((await obligationsOf('owner')).taskIds)).toContain(obl.T1);

      // Approving the design removes that obligation alone; the task review it belongs to stays.
      await designs.approveVersion(...actor('manager'), obl.T4, designD1.id, designD1.versionId);
      const after = await obligationsOf('manager');
      expect(ours(after.designIds)).not.toContain(designD1.id);
      expect(ours(after.taskIds)).toContain(obl.T4);
    });

    it('lets nobody decide when their Edit Approvals permission is restricted', async () => {
      const permission = await Permission.findOne({ where: { key: 'EDIT_APPROVALS' } });
      const where = { organizationId: orgA, userId: ids.manager, permissionId: permission.id };
      await Override.create({ ...where, accessLevel: 'NONE' });
      try {
        const result = await obligationsOf('manager');
        expect(ours(result.taskIds)).toEqual([]);
        expect(ours(result.designIds)).toEqual([]);
        expect(result.total).toBe(0); // nothing at all while the permission is restricted
      } finally {
        await Override.destroy({ where });
      }
    });

    it('marks and filters the global task list by the same obligations, and flags a parent with its waiting subtasks', async () => {
      // After the lifecycle above: T1 is back under review, T4 still is, and the design on T4 is approved.
      // Scoped to this fixture's project: the organization holds more reviews for the manager than one page lists.
      // The list must ask for subtasks (type ALL): without it the list shows top-level tasks only, as it always has.
      const managerList = await taskService.getGlobalTasks(...actor('manager'), {
        needsMyReview: true,
        projectId: obligationsProject,
        type: 'ALL',
        limit: 100,
      });
      const topLevelOnly = await taskService.getGlobalTasks(...actor('manager'), {
        needsMyReview: true,
        projectId: obligationsProject,
        limit: 100,
      });
      expect(topLevelOnly.tasks.map((t: any) => t.id)).toEqual(expect.arrayContaining([obl.T1, obl.T4]));
      expect(topLevelOnly.tasks.map((t: any) => t.id)).not.toContain(obl.T3);
      const listedForManager = managerList.tasks.map((t: any) => t.id);
      expect(listedForManager).toEqual(expect.arrayContaining([obl.T1, obl.T3, obl.T4]));
      expect(listedForManager).not.toContain(obl.T2);
      expect(managerList.tasks.filter((t: any) => t.id === obl.T1)[0]).toMatchObject({ canDecideReview: true });
      expect(managerList.tasks.filter((t: any) => t.id === obl.T4)[0]).toMatchObject({ canDecideReview: true });

      // The parent of a waiting subtask says so, without the subtask being opened by the viewer.
      const ownerList = await taskService.getGlobalTasks(...actor('owner'), { projectId: obligationsProject, limit: 100 });
      const parent = ownerList.tasks.find((t: any) => t.id === obl.T1);
      expect(parent.subtasksAwaitingReview).toBeGreaterThanOrEqual(1);

      // Nobody sees a filter of other people's work: the employee has nothing to review in this fixture.
      const employeeList = await taskService.getGlobalTasks(...actor('employee'), {
        needsMyReview: true,
        projectId: obligationsProject,
        limit: 100,
      });
      expect(employeeList.tasks.map((t: any) => t.id).filter((id: string) => Object.values(obl).includes(id))).toEqual([]);
    });

    it('keeps the parent of a waiting subtask in the Needs my review view, with the count beside it', async () => {
      // A parent the manager may not decide (the Owner assigned it), with one subtask the manager may decide.
      const parent = await M.Task.create({
        organizationId: orgA,
        projectId: obligationsProject,
        title: 'Obligation parent P',
        taskType: TaskType.TASK,
        statusId: statusIds['Under Review'],
        assigneeId: ids.employee,
        assignedBy: ids.owner,
        createdBy: ids.manager,
        priority: 'MEDIUM',
        progress: 0,
      });
      const child = await M.Task.create({
        organizationId: orgA,
        projectId: obligationsProject,
        parentTaskId: parent.id,
        title: 'Obligation child S',
        taskType: TaskType.SUBTASK,
        statusId: statusIds['Under Review'],
        assigneeId: ids.outsider,
        assignedBy: ids.manager,
        createdBy: ids.manager,
        priority: 'MEDIUM',
        progress: 0,
      });
      // New work is not yet announced to the cache: clear it, as a review action would.
      (await import('../services/approval-obligations')).invalidateReviewObligations(orgA);

      const view = await taskService.getGlobalTasks(...actor('manager'), {
        needsMyReview: true,
        projectId: obligationsProject,
        type: 'ALL',
        view: 'hierarchy',
        limit: 100,
      });
      const rows: any[] = view.tasks.flatMap((t: any) => [t, ...(t.children ?? [])]);
      const shown = rows.map((t) => t.id);
      expect(shown).toContain(child.id);
      expect(shown).toContain(parent.id); // context: the parent is listed although the manager may not decide it
      expect(shown).not.toContain(obl.T2);
      expect(rows.find((t) => t.id === child.id)).toMatchObject({ canDecideReview: true });
      expect(rows.find((t) => t.id === parent.id)).toMatchObject({ canDecideReview: false, subtasksAwaitingReview: 1 });
    });

    it('serves a cached answer that a review decision clears at once', async () => {
      const { cachedReviewObligations } = await import('../services/approval-obligations');
      const cachedIds = async () =>
        (await cachedReviewObligations(AppRole.OWNER, ids.owner, orgA)).taskReviewItems.map((i) => i.id);
      expect(await cachedIds()).toContain(obl.T1);
      await reviews.rejectTask(...actor('manager'), obl.T1, 'Once more');
      expect(await cachedIds()).not.toContain(obl.T1);
      await reviews.submitForReview(...actor('employee'), obl.T1);
      expect(await cachedIds()).toContain(obl.T1);
    });

    it('pages the task reviews most urgent first, with no page missing a review', async () => {
      const first = await api('owner', 'GET', '/api/approvals/task-reviews?limit=2');
      expect(first.status).toBe(200);
      const rank: Record<string, number> = { OVERDUE: 0, DUE_TODAY: 1, LATER: 2, NONE: 3 };
      const timings: number[] = first.body.data.items.map((i: any) => rank[i.timing]);
      expect(timings).toEqual([...timings].sort((a, b) => a - b));
      const total = first.body.data.pagination.total;
      expect(total).toBe((await obligationsOf('owner')).total - (await obligationsOf('owner')).designIds.length);

      const seen: string[] = [];
      for (let page = 1; page <= first.body.data.pagination.totalPages; page++) {
        const res = await api('owner', 'GET', `/api/approvals/task-reviews?limit=2&page=${page}`);
        seen.push(...res.body.data.items.map((i: any) => i.taskId));
      }
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toEqual(expect.arrayContaining([obl.T1, obl.T2, obl.T3, obl.T4]));
    });

    it('is served on the approvals route, with the same total', async () => {
      const owner = await api('owner', 'GET', '/api/approvals/obligations');
      expect(owner.status).toBe(200);
      expect(owner.body.data.total).toBe((await obligationsOf('owner')).total);
      expect(owner.body.data.taskReviews).toHaveProperty('overdue');
      const outsider = await api('outsider', 'GET', '/api/approvals/obligations');
      expect(outsider.body.data.total).toBe(baseline.outsider.total);
    });
  });

  describe('review obligations beyond one page, subtasks, and the cache', () => {
    const roleFor = (who: Who) => roleOf[who];
    const sharedRule = async (who: Who) => {
      const { reviewObligations } = await import('../services/approval-obligations');
      return reviewObligations(roleFor(who), ids[who], orgA);
    };
    let bulkProject = '';
    const bulk: string[] = [];

    beforeAll(async () => {
      bulkProject = await newProject('Bulk reviews');
      // More than two pages of work for the manager, all assigned by the manager and due on various days.
      const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      for (let i = 0; i < 105; i++) {
        const row = await M.Task.create({
          organizationId: orgA,
          projectId: bulkProject,
          title: `Bulk ${i}`,
          taskType: TaskType.TASK,
          statusId: statusIds['Under Review'],
          assigneeId: ids.employee,
          assignedBy: ids.manager,
          createdBy: ids.manager,
          priority: 'MEDIUM',
          progress: 0,
          deadline: i % 3 === 0 ? yesterday : null,
        });
        bulk.push(row.id);
      }
      // The fixture writes directly, bypassing the write paths that clear the review cache. Clear it as those paths do.
      const { invalidateReviewObligations } = await import('../services/approval-obligations');
      invalidateReviewObligations(orgA);
      // Rows written directly do not pass through the API, so earlier answers are cleared here.
      (await import('../services/approval-obligations')).invalidateReviewObligations(orgA);
    });

    it('counts and pages every review beyond the first hundred, with the same answer everywhere', async () => {
      const owner = await api('owner', 'GET', '/api/approvals/obligations');
      expect(owner.body.data.byProject[bulkProject]).toBe(105);

      // The task reviews list, page by page: every one of the 105 appears exactly once.
      const seen: string[] = [];
      const first = await api('owner', 'GET', '/api/approvals/task-reviews?limit=50&page=1');
      const totalPages = first.body.data.pagination.totalPages;
      for (let page = 1; page <= totalPages; page++) {
        const res = await api('owner', 'GET', `/api/approvals/task-reviews?limit=50&page=${page}`);
        seen.push(...res.body.data.items.filter((i: any) => i.projectId === bulkProject).map((i: any) => i.taskId));
      }
      expect(seen.length).toBe(105);
      expect(new Set(seen)).toEqual(new Set(bulk));

      // The Tasks list, flat and by type ALL, pages through the same 105 for the manager.
      const listed: string[] = [];
      let pages = 1;
      for (let page = 1; page <= pages; page++) {
        const res = await taskService.getGlobalTasks(...actor('manager'), {
          needsMyReview: true,
          projectId: bulkProject,
          type: 'ALL',
          page,
          limit: 40,
        });
        pages = res.pagination.totalPages;
        listed.push(...res.tasks.map((t: any) => t.id));
      }
      expect(listed.length).toBe(105);
      expect(new Set(listed)).toEqual(new Set(bulk));
    });

    it('answers the same obligation the same way for the list, the count and the decision rule', async () => {
      const result = await sharedRule('manager');
      const inBulk = result.taskReviewItems.filter((i) => bulk.includes(i.id)).length;
      expect(inBulk).toBe(105);
      expect(result.byProject[bulkProject]).toBe(105);
    });

    it('lets a subtask go to review, show on its parent, be approved, and come back after a return', async () => {
      const project = await newProject('Subtask lifecycle');
      const parent = await M.Task.create({
        organizationId: orgA,
        projectId: project,
        title: 'Lifecycle parent',
        taskType: TaskType.TASK,
        statusId: statusIds['Under Review'],
        assigneeId: ids.employee,
        assignedBy: ids.manager,
        createdBy: ids.manager,
        priority: 'MEDIUM',
        progress: 0,
      });
      const sub = await M.Task.create({
        organizationId: orgA,
        projectId: project,
        parentTaskId: parent.id,
        title: 'Lifecycle subtask',
        taskType: TaskType.SUBTASK,
        statusId: statusIds.Assigned,
        assigneeId: ids.employee,
        assignedBy: ids.manager,
        createdBy: ids.manager,
        priority: 'MEDIUM',
        progress: 0,
      });
      const waiting = async () => (await sharedRule('manager')).taskReviewItems.map((i) => i.id);
      const parentRow = async () => {
        const view = await taskService.getGlobalTasks(...actor('manager'), {
          projectId: project,
          type: 'ALL',
          view: 'hierarchy',
          limit: 100,
        });
        const rows: any[] = view.tasks.flatMap((t: any) => [t, ...(t.children ?? [])]);
        return { parent: rows.find((t) => t.id === parent.id), child: rows.find((t) => t.id === sub.id) };
      };

      (await import('../services/approval-obligations')).invalidateReviewObligations(orgA);
      expect(await waiting()).not.toContain(sub.id);

      // The employee submits the subtask: the manager now has one review to decide.
      await reviews.submitForReview(...actor('employee'), sub.id);
      expect(await waiting()).toContain(sub.id);
      const shown = await parentRow();
      // The parent is itself a review the manager decides (the manager assigned it and does not do it): a separate
      // obligation from the subtask's, so it is marked too, and the count beside it covers the subtask only.
      expect(shown.parent).toMatchObject({ subtasksAwaitingReview: 1, canDecideReview: true });
      expect(shown.child).toMatchObject({ canDecideReview: true });

      // Sent back: it leaves the manager's list and the parent's count, and the employee can resubmit it.
      await reviews.rejectTask(...actor('manager'), sub.id, 'Revise the copy');
      expect(await waiting()).not.toContain(sub.id);
      expect((await parentRow()).parent).toMatchObject({ subtasksAwaitingReview: 0 });
      await reviews.submitForReview(...actor('employee'), sub.id);
      expect(await waiting()).toContain(sub.id);

      // Approved: the review is gone for good, the subtask is completed, and it cannot be submitted again.
      await reviews.approveTask(...actor('manager'), sub.id);
      expect(await waiting()).not.toContain(sub.id);
      expect((await parentRow()).parent).toMatchObject({ subtasksAwaitingReview: 0 });
      await expect(reviews.submitForReview(...actor('employee'), sub.id)).rejects.toThrow();
    });

    it('serves a count a stale store still holds until a write goes through the API, and then clears it', async () => {
      const { cachedReviewObligations } = await import('../services/approval-obligations');
      const cachedHas = async (id: string) =>
        (await cachedReviewObligations(AppRole.OWNER, ids.owner, orgA)).taskReviewItems.some((i) => i.id === id);
      const target = bulk[1];
      expect(await cachedHas(target)).toBe(true);

      // A change made directly in the database, outside the API, is not seen until a write clears the store.
      await M.Task.update({ statusId: statusIds.Assigned }, { where: { id: target } });
      expect(await cachedHas(target)).toBe(true);

      // Any successful write in the organization clears it: here, renaming another task.
      const renamed = await api('owner', 'PATCH', `/api/tasks/${bulk[0]}`, { title: 'Bulk renamed' });
      expect(renamed.status).toBe(200);
      expect(await cachedHas(target)).toBe(false);

      await M.Task.update({ statusId: statusIds['Under Review'] }, { where: { id: target } });
      (await import('../services/approval-obligations')).invalidateReviewObligations(orgA);
    });

    it('refuses a decision by permission even while a stale count still lists it', async () => {
      const { cachedReviewObligations } = await import('../services/approval-obligations');
      const target = bulk[2];
      const design = await M.Deliverable.create({
        organizationId: orgA,
        taskId: target,
        name: 'Stale count design',
        requiresApproval: true,
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        latestVersionNumber: 1,
        createdBy: ids.employee,
      });
      const version = await M.Version.create({
        organizationId: orgA,
        deliverableId: design.id,
        versionNumber: 1,
        deliveryType: 'DESIGN',
        originalName: 'stale.png',
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        uploadedBy: ids.employee,
        submittedBy: ids.employee,
        submittedAt: new Date(),
      });
      (await import('../services/approval-obligations')).invalidateReviewObligations(orgA);
      const cachedDesigns = async () =>
        (await cachedReviewObligations(AppRole.MANAGER, ids.manager, orgA)).designApprovalItems.map((i) => i.id);
      expect(await cachedDesigns()).toContain(design.id);

      const permission = await (await import('../models/permission.model')).Permission.findOne({
        where: { key: 'EDIT_APPROVALS' },
      });
      const { UserPermissionOverride } = await import('../models/permission-override.model');
      const where = { organizationId: orgA, userId: ids.manager, permissionId: permission!.id };
      // Set directly, so the store is not cleared: the count still lists the design.
      await UserPermissionOverride.create({ ...where, accessLevel: 'NONE' });
      try {
        // The stored count still lists the design, but what is shown is checked now: nothing is offered for decision,
        // and the review list shows nothing for this project.
        const freshRows = await taskService.getGlobalTasks(...actor('manager'), {
          projectId: bulkProject,
          type: 'ALL',
          limit: 100,
        });
        expect(freshRows.tasks.length).toBeGreaterThan(0);
        expect(freshRows.tasks.every((t: any) => t.canDecideReview === false)).toBe(true);
        const freshList = await api('manager', 'GET', '/api/approvals/task-reviews?limit=100');
        expect(freshList.body.data.items.filter((i: any) => i.projectId === bulkProject)).toEqual([]);
        expect(await cachedDesigns()).toContain(design.id);
        const refused = await api(
          'manager',
          'POST',
          `/api/tasks/${target}/deliverables/${design.id}/versions/${version.id}/approve`,
          {},
        );
        expect(refused.status).toBe(403);
        expect((await M.Version.findByPk(version.id))!.approvalStatus).toBe(DeliverableApprovalState.PENDING_APPROVAL);
      } finally {
        await UserPermissionOverride.destroy({ where });
      }
    });
  });

  describe('the dashboard approval queue: the sidebar\'s answer, navigation, order and lifecycle', () => {
    let dash: typeof import('../services/dashboard.service');
    let obligationsModule: typeof import('../services/approval-obligations');
    let rules: typeof import('../services/approval-list-rules');
    // Its own organization: the five items the dashboard shows, and the counts, belong to this fixture alone.
    let orgD = '';
    let today = '';
    const queue: Record<'owner' | 'employee', number> = { owner: 0, employee: 0 };
    const tasks: Record<string, string> = {};
    let design = { id: '', versionId: '' };

    const view = async (role: AppRole, userId: number, organizationId: string): Promise<any> =>
      dash.getDashboard(role, userId, organizationId);
    const oursOf = (list: string[]) => list.filter((id) => Object.values(tasks).includes(id) || id === design.id);

    beforeAll(async () => {
      dash = await import('../services/dashboard.service');
      obligationsModule = await import('../services/approval-obligations');
      rules = await import('../services/approval-list-rules');
      const { createDefaultTaskStatuses } = await import('../services/task-status.service');
      today = rules.dateIn('Asia/Kolkata', new Date());

      orgD = (await M.Organization.create({ companyName: 'Tenant Queue', businessAddress: 'Test', timezone: 'Asia/Kolkata' })).id;
      const ownerRole = (await M.Role.findOne({ where: { name: 'Owner', isSystem: true } }))!.id;
      const employeeRole = (await M.Role.findOne({ where: { name: 'Employee', isSystem: true } }))!.id;
      const person = (name: string, roleId: string) =>
        M.User.create({
          firstName: name,
          lastName: 'Queue',
          name: `${name} Queue`,
          phoneNumber: `+${crypto.randomBytes(8).toString('hex')}`,
          email: `${name}@queue.test`,
          organizationId: orgD,
          roleId,
          status: 'ACTIVE',
        });
      const owner = await person('queue-owner', ownerRole);
      const employee = await person('queue-employee', employeeRole);
      queue.owner = owner.id;
      queue.employee = employee.id;

      const statuses = await createDefaultTaskStatuses(orgD, owner.id);
      const statusD = Object.fromEntries(statuses.map((s) => [s.name, s.id])) as Record<string, string>;
      const projectStatus = await M.ProjectStatus.create({
        organizationId: orgD,
        name: 'Active',
        color: '#000000',
        sortOrder: 1,
        isDefault: true,
        createdBy: owner.id,
      });
      const project = await M.Project.create({
        organizationId: orgD,
        projectCode: `PRJ-Q-${crypto.randomBytes(4).toString('hex')}`,
        name: 'Queue project',
        statusId: projectStatus.id,
        status: ProjectStatusEnum.ACTIVE,
        ownerId: owner.id,
        managerId: owner.id,
        createdBy: owner.id,
      });
      const task = async (key: string, extra: Record<string, unknown>) => {
        const row = await M.Task.create({
          organizationId: orgD,
          projectId: project.id,
          title: `Queue ${key}`,
          taskType: TaskType.TASK,
          statusId: statusD['Under Review'],
          assigneeId: employee.id,
          assignedBy: owner.id,
          createdBy: owner.id,
          priority: 'MEDIUM',
          progress: 0,
          ...extra,
        });
        tasks[key] = row.id;
        return row;
      };
      await task('over', { deadline: rules.shiftDay(today, -1) });
      await task('today', { deadline: today });
      await task('later', { deadline: rules.shiftDay(today, 3) });
      await task('sub', { parentTaskId: tasks.later, taskType: TaskType.SUBTASK, deadline: rules.shiftDay(today, 5) });
      await task('none', { deadline: null });

      // A design awaiting decision on the due-today task: one more obligation, separate from that task's own review.
      const deliverable = await M.Deliverable.create({
        organizationId: orgD,
        taskId: tasks.today,
        name: 'Queue design',
        requiresApproval: true,
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        latestVersionNumber: 1,
        createdBy: employee.id,
      });
      const version = await M.Version.create({
        organizationId: orgD,
        deliverableId: deliverable.id,
        versionNumber: 1,
        deliveryType: 'DESIGN',
        originalName: 'queue.png',
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        uploadedBy: employee.id,
        submittedBy: employee.id,
        submittedAt: new Date(),
      });
      design = { id: deliverable.id, versionId: version.id };
      // Records were written directly, not through the API, so nothing has cleared an earlier answer for them.
      obligationsModule.invalidateReviewObligations(orgD);
    });

    it('shows the owner and the manager the same numbers the sidebar shows', async () => {
      obligationsModule.invalidateReviewObligations(orgA);
      for (const [who, role, userId] of [
        ['owner', AppRole.OWNER, ids.owner],
        ['manager', AppRole.MANAGER, ids.manager],
      ] as const) {
        const dashboard = await view(role, userId, orgA);
        const sidebar = await api(who, 'GET', '/api/approvals/obligations');
        expect(sidebar.status).toBe(200);
        expect(dashboard.summary.awaitingMyReview).toBe(sidebar.body.data.total);
        expect(dashboard.summary.pendingApprovals).toBe(sidebar.body.data.taskReviews.total);
        expect(dashboard.summary.designsAwaitingMyReview).toBe(sidebar.body.data.designApprovals.total);
      }
    });

    it('gives an employee who is only assigned work nothing to decide, and keeps the queue inside its organization', async () => {
      const employeeView = await view(AppRole.EMPLOYEE, queue.employee, orgD);
      expect(employeeView.summary.awaitingMyReview).toBe(0);
      expect(employeeView.pendingApprovals).toEqual([]);

      const otherOrganization = await view(AppRole.OWNER, ids.otherOwner, orgB);
      expect(oursOf(otherOrganization.pendingApprovals.map((i: any) => i.taskId))).toEqual([]);

      const orgAOwner = await obligationsModule.reviewObligations(AppRole.OWNER, ids.owner, orgA);
      expect(oursOf(orgAOwner.taskReviewItems.map((i) => i.taskId))).toEqual([]);
    });

    it('lists the most urgent items first, subtasks and designs included, and says where each one opens', async () => {
      const d = await view(AppRole.OWNER, queue.owner, orgD);
      expect(d.summary.awaitingMyReview).toBe(6); // five task reviews (a subtask among them) and one design
      expect(d.summary.pendingApprovals).toBe(5);
      expect(d.summary.designsAwaitingMyReview).toBe(1);
      // Overdue, then due today (the task before its design), then later by date. The undated task is counted, not shown first.
      expect(d.pendingApprovals.map((i: any) => i.id)).toEqual([
        `TASK:${tasks.over}`,
        `TASK:${tasks.today}`,
        `DESIGN:${design.id}`,
        `TASK:${tasks.later}`,
        `TASK:${tasks.sub}`,
      ]);
      const [overdue, dueToday, designItem, later, subtask] = d.pendingApprovals;
      expect(overdue).toMatchObject({
        kind: 'TASK',
        taskId: tasks.over,
        taskTitle: 'Queue over',
        projectName: 'Queue project',
        timing: 'OVERDUE',
        deadline: rules.shiftDay(today, -1),
      });
      expect(dueToday).toMatchObject({ kind: 'TASK', taskId: tasks.today, timing: 'DUE_TODAY' });
      expect(designItem).toMatchObject({
        kind: 'DESIGN',
        deliverableId: design.id,
        taskId: tasks.today,
        designName: 'Queue design',
        taskTitle: 'Queue today',
        timing: 'DUE_TODAY',
      });
      expect(later).toMatchObject({ kind: 'TASK', taskId: tasks.later, parentTaskId: null, timing: 'LATER' });
      // A subtask keeps its parent, so the client can open it under that parent.
      expect(subtask).toMatchObject({ kind: 'TASK', taskId: tasks.sub, parentTaskId: tasks.later, timing: 'LATER' });
    });

    it('removes an obligation when it is rejected or its design is approved, and restores it when resubmitted', async () => {
      const awaiting = async () => (await view(AppRole.OWNER, queue.owner, orgD)).summary.awaitingMyReview;
      expect(await awaiting()).toBe(6);

      await reviews.rejectTask(AppRole.OWNER, queue.owner, orgD, tasks.over, 'Please revise');
      expect(await awaiting()).toBe(5);

      await reviews.submitForReview(AppRole.EMPLOYEE, queue.employee, orgD, tasks.over);
      expect(await awaiting()).toBe(6);

      await designs.approveVersion(AppRole.OWNER, queue.owner, orgD, tasks.today, design.id, design.versionId);
      const afterDesign = await view(AppRole.OWNER, queue.owner, orgD);
      expect(afterDesign.summary.designsAwaitingMyReview).toBe(0);
      expect(afterDesign.summary.awaitingMyReview).toBe(5);
    });

    it('shows nothing to review once every obligation is decided', async () => {
      await reviews.approveTask(AppRole.OWNER, queue.owner, orgD, tasks.none);
      await reviews.approveTask(AppRole.OWNER, queue.owner, orgD, tasks.over);
      await reviews.approveTask(AppRole.OWNER, queue.owner, orgD, tasks.today);
      await reviews.approveTask(AppRole.OWNER, queue.owner, orgD, tasks.sub);
      await reviews.approveTask(AppRole.OWNER, queue.owner, orgD, tasks.later);
      const cleared = await view(AppRole.OWNER, queue.owner, orgD);
      expect(cleared.summary.awaitingMyReview).toBe(0);
      expect(cleared.pendingApprovals).toEqual([]);
    });
  });

  describe('starting work, and what each row shows for approvals', () => {
    const SW = 'SWFX';
    const made: Record<string, string> = {};
    let inProgress = '';

    const rowFor = async (who: Who, title: string) => {
      const res = await api(who, 'GET', `/api/tasks?type=ALL&search=${encodeURIComponent(title)}`);
      expect(res.status).toBe(200);
      return (res.body.data.tasks as any[]).find((t) => t.title === title);
    };
    const taskRow = (title: string, fields: Record<string, unknown>) =>
      M.Task.create({
        organizationId: orgA,
        projectId: startProject,
        title,
        taskType: TaskType.TASK,
        statusId: statusIds.Assigned,
        assigneeId: ids.employee,
        assignedBy: ids.manager,
        createdBy: ids.manager,
        priority: 'MEDIUM',
        progress: 0,
        ...fields,
      });
    let startProject = '';

    beforeAll(async () => {
      inProgress = statusIds['In Progress'];
      startProject = await newProject('Start work project');
      const assigned = await taskRow(`${SW} assigned`, {});
      made.assigned = assigned.id;
      made.toStart = (await taskRow(`${SW} to start`, {})).id;
      made.ownByManager = (await taskRow(`${SW} manager own`, { assigneeId: ids.manager, assignedBy: ids.owner })).id;
      made.ownFresh = (await taskRow(`${SW} manager fresh`, { assigneeId: ids.manager, assignedBy: ids.owner })).id;
      made.unassigned = (
        await taskRow(`${SW} unassigned`, { assigneeId: null, assignedBy: null, statusId: statusIds.Pending })
      ).id;
      made.parent = (await taskRow(`${SW} parent`, {})).id;
      made.subMine = (
        await M.Task.create({
          organizationId: orgA, projectId: startProject, title: `${SW} sub mine`, taskType: TaskType.SUBTASK,
          parentTaskId: made.parent, statusId: statusIds.Assigned, assigneeId: ids.employee, assignedBy: ids.employee,
          createdBy: ids.manager, priority: 'MEDIUM', progress: 0,
        })
      ).id;
      made.subOther = (
        await M.Task.create({
          organizationId: orgA, projectId: startProject, title: `${SW} sub other`, taskType: TaskType.SUBTASK,
          parentTaskId: made.parent, statusId: statusIds.Assigned, assigneeId: ids.colleague, assignedBy: ids.employee,
          createdBy: ids.manager, priority: 'MEDIUM', progress: 0,
        })
      ).id;
      made.review = (await taskRow(`${SW} review`, {})).id;
      made.parentReview = (await taskRow(`${SW} parent review`, {})).id;
      made.subReview = (
        await M.Task.create({
          organizationId: orgA, projectId: startProject, title: `${SW} sub review`, taskType: TaskType.SUBTASK,
          parentTaskId: made.parentReview, statusId: statusIds.Assigned, assigneeId: ids.employee,
          assignedBy: ids.employee, createdBy: ids.manager, priority: 'MEDIUM', progress: 0,
        })
      ).id;
      made.design = (await taskRow(`${SW} design`, {})).id;
    });

    it('refuses the Owner and the Manager starting a task assigned to someone else, and changes nothing', async () => {
      const owner = await api('owner', 'PATCH', `/api/tasks/${made.assigned}`, { statusId: inProgress });
      expect(owner.status).toBe(403);
      const manager = await api('manager', 'PATCH', `/api/tasks/${made.assigned}`, { statusId: inProgress });
      expect(manager.status).toBe(403);
      expect(await statusOf(made.assigned)).toBe(statusIds.Assigned);
    });

    it('lets the actual assignee start their own task', async () => {
      const res = await api('employee', 'PATCH', `/api/tasks/${made.toStart}`, { statusId: inProgress });
      expect(res.status).toBe(200);
      expect(await statusOf(made.toStart)).toBe(inProgress);
    });

    it('lets a Manager who is personally assigned start their own work', async () => {
      const res = await api('manager', 'PATCH', `/api/tasks/${made.ownByManager}`, { statusId: inProgress });
      expect(res.status).toBe(200);
    });

    it('lets nobody start unassigned work', async () => {
      expect((await api('owner', 'PATCH', `/api/tasks/${made.unassigned}`, { statusId: inProgress })).status).toBe(403);
      expect((await api('employee', 'PATCH', `/api/tasks/${made.unassigned}`, { statusId: inProgress })).status).toBe(403);
      expect(await statusOf(made.unassigned)).toBe(statusIds.Pending);
    });

    it('refuses a parent assignee starting a subtask that belongs to someone else, but lets the subtask assignee start it', async () => {
      await expect(
        subtasks.updateSubtask(...actor('employee'), made.parent, made.subOther, { statusId: inProgress }),
      ).rejects.toThrow('Forbidden');
      await expect(
        subtasks.updateSubtask(...actor('owner'), made.parent, made.subMine, { statusId: inProgress }),
      ).rejects.toThrow('Forbidden');
      expect(await statusOf(made.subOther)).toBe(statusIds.Assigned);
      expect(await statusOf(made.subMine)).toBe(statusIds.Assigned);
      await subtasks.updateSubtask(...actor('employee'), made.parent, made.subMine, { statusId: inProgress });
      expect(await statusOf(made.subMine)).toBe(inProgress);
    });

    it('offers Start work to the assignee only, from the server, on work waiting to start', async () => {
      // Self-contained: each row's state is set here, not left by the tests above, so the order of the tests does not matter.
      const startable = async (who: Who, taskId: string) =>
        (await reviews.getTaskReviewPage(...actor(who), taskId)).permissions.canStartWork;
      const waitingForManager = (await taskRow(`${SW} offer manager`, { assigneeId: ids.manager, assignedBy: ids.owner })).id;
      const startedByManager = (
        await taskRow(`${SW} offer manager started`, { assigneeId: ids.manager, assignedBy: ids.owner, statusId: inProgress })
      ).id;
      const startedByEmployee = (await taskRow(`${SW} offer employee started`, { statusId: inProgress })).id;

      // The assignee may start work that is waiting; management who are not the assignee may not.
      expect(await startable('employee', made.assigned)).toBe(true);
      expect(await startable('owner', made.assigned)).toBe(false);
      expect(await startable('manager', made.assigned)).toBe(false);
      expect(await startable('manager', waitingForManager)).toBe(true);
      expect(await startable('owner', waitingForManager)).toBe(false);

      // Work already in progress is not offered again, to anyone.
      expect(await startable('manager', startedByManager)).toBe(false);
      expect(await startable('employee', startedByEmployee)).toBe(false);

      // Unassigned work is not offered to whoever can see it. An employee with no part in it cannot see its detail at all.
      expect(await startable('owner', made.unassigned)).toBe(false);
      await expect(reviews.getTaskReviewPage(...actor('employee'), made.unassigned)).rejects.toThrow('Forbidden');
    });

    it('marks no approval on work that has not been submitted, in any status, for anyone', async () => {
      const cases: Array<[Who, string]> = [
        ['owner', `${SW} assigned`],
        ['owner', `${SW} to start`],
        ['owner', `${SW} unassigned`],
        ['manager', `${SW} assigned`],
        ['employee', `${SW} assigned`],
        ['employee', `${SW} to start`],
      ];
      for (const [who, title] of cases) {
        const row = await rowFor(who, title);
        expect(row).toBeDefined();
        expect(row.canDecideReview).toBe(false);
        expect(row.reviewTiming).toBeNull();
        expect(row.designApproval).toBeNull();
      }
      expect(await statusOf(made.toStart)).toBe(inProgress);
    });

    it('marks a submitted task only for the viewer who may decide it, and clears the mark on send-back, resubmission and approval', async () => {
      await submit('employee', made.review);
      expect((await rowFor('owner', `${SW} review`)).canDecideReview).toBe(true);
      expect((await rowFor('employee', `${SW} review`)).canDecideReview).toBe(false); // their own work

      await reviews.rejectTask(...actor('owner'), made.review, 'Please revise');
      expect((await rowFor('owner', `${SW} review`)).canDecideReview).toBe(false);

      await submit('employee', made.review);
      expect((await rowFor('owner', `${SW} review`)).canDecideReview).toBe(true);

      await reviews.approveTask(...actor('owner'), made.review);
      expect((await rowFor('owner', `${SW} review`)).canDecideReview).toBe(false);
    });

    it('shows the parent its waiting subtask, not an approval of its own, and marks the subtask itself', async () => {
      await submit('employee', made.subReview);
      const parent = await rowFor('owner', `${SW} parent review`);
      expect(parent.canDecideReview).toBe(false);
      expect(parent.subtasksAwaitingReview).toBe(1);
      const sub = await rowFor('owner', `${SW} sub review`);
      expect(sub.canDecideReview).toBe(true);
    });

    it('marks a design approval on its own, separately from the task review', async () => {
      await submit('employee', made.design);
      const deliverable = await M.Deliverable.create({
        organizationId: orgA,
        taskId: made.design,
        name: 'SWFX design',
        requiresApproval: true,
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        latestVersionNumber: 1,
        createdBy: ids.employee,
      });
      await M.Version.create({
        organizationId: orgA,
        deliverableId: deliverable.id,
        versionNumber: 1,
        deliveryType: 'DESIGN',
        originalName: 'swfx.png',
        approvalStatus: DeliverableApprovalState.PENDING_APPROVAL,
        uploadedBy: ids.employee,
        submittedBy: ids.employee,
        submittedAt: new Date(),
      });
      (await import('../services/approval-obligations')).invalidateReviewObligations(orgA);
      const row = await rowFor('owner', `${SW} design`);
      expect(row.canDecideReview).toBe(true);
      expect(row.designApproval).toEqual({ count: 1, deliverableId: deliverable.id });
    });

    it('shows another organization none of these rows', async () => {
      const res = await api('otherOwner', 'GET', `/api/tasks?type=ALL&search=${SW}`);
      expect(res.status).toBe(200);
      expect(res.body.data.tasks).toEqual([]);
    });
  });
  describe('subtask deadlines never pass their parent, and a parent never moves before its subtasks', () => {
    let deadlineProject = '';
    const unique = (label: string) => `${label} ${crypto.randomBytes(3).toString('hex')}`;
    const parentWith = async (deadline: string | null) =>
      (
        await M.Task.create({
          organizationId: orgA,
          projectId: deadlineProject,
          title: unique('Deadline parent'),
          taskType: TaskType.TASK,
          statusId: statusIds.Assigned,
          assigneeId: ids.employee,
          assignedBy: ids.manager,
          createdBy: ids.manager,
          priority: 'MEDIUM',
          progress: 0,
          deadline,
        })
      ).id as string;
    const deadlineOf = async (id: string) => (await M.Task.findByPk(id))!.deadline as string | null;
    const childCount = (parentId: string) => M.Task.count({ where: { parentTaskId: parentId } });

    beforeAll(async () => {
      deadlineProject = await newProject('Deadline project');
    });

    it('accepts a subtask due before the parent, and on the same day as the parent', async () => {
      const parent = await parentWith('2026-12-10');
      const early = await subtasks.createSubtask(...actor('owner'), parent, { title: unique('Early'), deadline: '2026-12-08' });
      const same = await subtasks.createSubtask(...actor('owner'), parent, { title: unique('Same day'), deadline: '2026-12-10' });
      expect(await deadlineOf(early.id as string)).toBe('2026-12-08');
      expect(await deadlineOf(same.id as string)).toBe('2026-12-10');
    });

    it('refuses a subtask due after the parent, and creates nothing', async () => {
      const { SUBTASK_AFTER_PARENT } = await import('../services/subtask-deadline-rules');
      const parent = await parentWith('2026-12-10');
      await expect(
        subtasks.createSubtask(...actor('owner'), parent, { title: unique('Late'), deadline: '2026-12-12' }),
      ).rejects.toThrow(SUBTASK_AFTER_PARENT);
      expect(await childCount(parent)).toBe(0);
    });

    it('refuses the same when sent straight to the API, with a 400 and the message', async () => {
      const { SUBTASK_AFTER_PARENT } = await import('../services/subtask-deadline-rules');
      const parent = await parentWith('2026-12-10');
      const res = await api('owner', 'POST', `/api/tasks/${parent}/subtasks`, { title: unique('Bypass'), deadline: '2026-12-12' });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(SUBTASK_AFTER_PARENT);
      expect(await childCount(parent)).toBe(0);
    });

    it('refuses moving an existing subtask beyond its parent, and leaves its deadline as it was', async () => {
      const { SUBTASK_AFTER_PARENT } = await import('../services/subtask-deadline-rules');
      const parent = await parentWith('2026-12-10');
      const sub = await subtasks.createSubtask(...actor('owner'), parent, { title: unique('Movable'), deadline: '2026-12-08' });
      await expect(
        subtasks.updateSubtask(...actor('owner'), parent, sub.id as string, { deadline: '2026-12-12' }),
      ).rejects.toThrow(SUBTASK_AFTER_PARENT);
      expect(await deadlineOf(sub.id as string)).toBe('2026-12-08');
    });

    it('refuses a generic task edit that moves a subtask beyond its parent', async () => {
      const { SUBTASK_AFTER_PARENT } = await import('../services/subtask-deadline-rules');
      const parent = await parentWith('2026-12-10');
      const sub = await subtasks.createSubtask(...actor('owner'), parent, { title: unique('Generic'), deadline: '2026-12-08' });
      await expect(
        taskService.updateTask(...actor('owner'), sub.id as string, { deadline: '2026-12-12' }),
      ).rejects.toThrow(SUBTASK_AFTER_PARENT);
      expect(await deadlineOf(sub.id as string)).toBe('2026-12-08');
    });

    it('refuses shortening a parent below an existing subtask, names the conflict, and does not shorten the subtask', async () => {
      const parent = await parentWith('2026-12-10');
      const title = unique('Blocking');
      const sub = await subtasks.createSubtask(...actor('owner'), parent, { title, deadline: '2026-12-09' });
      await expect(taskService.updateTask(...actor('owner'), parent, { deadline: '2026-12-08' })).rejects.toThrow(
        `"${title}", which is due 2026-12-09`,
      );
      expect(await deadlineOf(parent)).toBe('2026-12-10');
      expect(await deadlineOf(sub.id as string)).toBe('2026-12-09');
    });

    it('refuses the same shortening through the API, with a 400', async () => {
      const parent = await parentWith('2026-12-10');
      await subtasks.createSubtask(...actor('owner'), parent, { title: unique('Api block'), deadline: '2026-12-10' });
      const res = await api('owner', 'PATCH', `/api/tasks/${parent}`, { deadline: '2026-12-08' });
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('cannot be earlier than the subtask');
      expect(await deadlineOf(parent)).toBe('2026-12-10');
    });

    it('allows valid parent changes: a later date, and an earlier one that still covers every subtask on its day', async () => {
      const parent = await parentWith('2026-12-10');
      await subtasks.createSubtask(...actor('owner'), parent, { title: unique('Covered'), deadline: '2026-12-09' });
      await taskService.updateTask(...actor('owner'), parent, { deadline: '2026-12-09' });
      expect(await deadlineOf(parent)).toBe('2026-12-09');
      await taskService.updateTask(...actor('owner'), parent, { deadline: '2026-12-20' });
      expect(await deadlineOf(parent)).toBe('2026-12-20');
    });

    it('allows a subtask with no deadline, and a parent with no deadline', async () => {
      const parent = await parentWith('2026-12-10');
      const open = await subtasks.createSubtask(...actor('owner'), parent, { title: unique('No date'), deadline: null });
      expect(await deadlineOf(open.id as string)).toBeNull();
      const undated = await parentWith(null);
      const child = await subtasks.createSubtask(...actor('owner'), undated, { title: unique('Under undated'), deadline: '2026-12-20' });
      expect(await deadlineOf(child.id as string)).toBe('2026-12-20');
    });

    it('does not rewrite an older subtask that already breaks the rule, while its other fields still save', async () => {
      const parent = await parentWith('2026-12-10');
      const legacy = await M.Task.create({
        organizationId: orgA, projectId: deadlineProject, title: unique('Legacy'), taskType: TaskType.SUBTASK,
        parentTaskId: parent, statusId: statusIds.Assigned, assigneeId: ids.employee, assignedBy: ids.employee,
        createdBy: ids.manager, priority: 'MEDIUM', progress: 0, deadline: '2026-12-15',
      });
      const renamed = await subtasks.updateSubtask(...actor('owner'), parent, legacy.id as string, { title: 'Legacy renamed' });
      expect(renamed).toBeTruthy();
      expect(await deadlineOf(legacy.id as string)).toBe('2026-12-15');
    });

    it('keeps the invariant when a parent shortening and a subtask extension race', async () => {
      const parent = await parentWith('2026-12-10');
      const sub = await subtasks.createSubtask(...actor('owner'), parent, { title: unique('Race'), deadline: '2026-12-09' });
      await Promise.allSettled([
        taskService.updateTask(...actor('owner'), parent, { deadline: '2026-12-08' }),
        subtasks.updateSubtask(...actor('owner'), parent, sub.id as string, { deadline: '2026-12-12' }),
      ]);
      const parentDue = (await deadlineOf(parent)) as string;
      const subDue = (await deadlineOf(sub.id as string)) as string;
      expect(subDue <= parentDue).toBe(true);
    });

    it('refuses a change made by someone outside the organization', async () => {
      const parent = await parentWith('2026-12-10');
      const res = await api('otherOwner', 'PATCH', `/api/tasks/${parent}`, { deadline: '2026-12-08' });
      expect(res.status).not.toBe(200);
      expect(await deadlineOf(parent)).toBe('2026-12-10');
    });

    it('lets an employee who has no part in the project not create a task there, and lets the manager create one', async () => {
      const denied = await api('outsider', 'POST', `/api/projects/${deadlineProject}/tasks`, {
        title: unique('Outsider task'),
        deadline: '2026-12-20',
        priority: 'MEDIUM',
      });
      expect(denied.status).toBe(403);
      const allowed = await api('manager', 'POST', `/api/projects/${deadlineProject}/tasks`, {
        title: unique('Manager task'),
        deadline: '2026-12-20',
        priority: 'MEDIUM',
      });
      expect(allowed.status).toBe(201);
      expect((await M.Task.findByPk(allowed.body.data.id))!.projectId).toBe(deadlineProject);
    });
  });
  describe('changing an approved design, and work on rejected designs', () => {
    type VersionView = { canChangeDecision: boolean };
    let seq = 0;
    /** A fresh task (optionally in a given project) with one design, decided as asked. Each test builds its own. */
    const decidedDesign = async (decision: 'approve' | 'reject' | 'none', inProject?: string) => {
      seq += 1;
      const taskId = await newTask('employee', `Design case ${seq} ${crypto.randomBytes(3).toString('hex')}`, inProject);
      const d = await draft('employee', taskId, `Poster ${seq}`);
      await submit('employee', taskId);
      if (decision === 'approve') await approve('manager', taskId, d);
      if (decision === 'reject') await designs.rejectVersion(...actor('manager'), taskId, d.id, d.versionId, 'Off brand');
      return { taskId, d };
    };
    const reopenUrl = (taskId: string, d: { id: string; versionId: string }) =>
      `/api/tasks/${taskId}/deliverables/${d.id}/versions/${d.versionId}/reopen`;
    const designStatus = async (id: string) => (await M.Deliverable.findByPk(id))!.approvalStatus;

    it('reopens an approved design for changes: the new decision is stored, the task goes back, and the earlier approval is kept in the log', async () => {
      const { taskId, d } = await decidedDesign('approve');
      expect(await statusOf(taskId)).toBe(statusIds['Under Review']);
      const res = await api('manager', 'POST', reopenUrl(taskId, d), {
        status: 'CHANGES_REQUESTED',
        reason: 'The logo is too small',
        expectedStatus: 'APPROVED',
      });
      expect(res.status).toBe(200);
      expect(await designStatus(d.id)).toBe(DeliverableApprovalState.CHANGES_REQUESTED);
      expect((await versionRow(d.versionId))!.approvalStatus).toBe(DeliverableApprovalState.CHANGES_REQUESTED);
      expect(await statusOf(taskId)).toBe(statusIds.Assigned);
      const { TaskActivityLog } = await import('../models/task-activity-log.model');
      const logs = await TaskActivityLog.findAll({ where: { taskId } });
      expect(
        logs.some((l) => l.details !== null && 'reopened' in l.details && l.details.reopened === true && 'previousStatus' in l.details && l.details.previousStatus === 'APPROVED'),
      ).toBe(true);
    });

    it('reopens an approved design for review again, so it returns to the reviewer queue, and an approval then clears it again', async () => {
      const { taskId, d } = await decidedDesign('approve');
      const res = await api('manager', 'POST', reopenUrl(taskId, d), {
        status: 'PENDING_APPROVAL',
        reason: 'Checking the colour again',
        expectedStatus: 'APPROVED',
      });
      expect(res.status).toBe(200);
      expect(await designStatus(d.id)).toBe(DeliverableApprovalState.PENDING_APPROVAL);
      const obligations = await import('../services/approval-obligations');
      expect((await obligations.reviewObligations(AppRole.OWNER, ids.owner, orgA)).designApprovalItems.map((i) => i.id)).toContain(d.id);

      await approve('manager', taskId, d);
      expect((await obligations.reviewObligations(AppRole.OWNER, ids.owner, orgA)).designApprovalItems.map((i) => i.id)).not.toContain(d.id);
    });

    it('moves an approved design to rejected, with the reason kept on the version', async () => {
      const { taskId, d } = await decidedDesign('approve');
      const res = await api('manager', 'POST', reopenUrl(taskId, d), {
        status: 'REJECTED',
        reason: 'Wrong brand palette',
        expectedStatus: 'APPROVED',
      });
      expect(res.status).toBe(200);
      expect((await versionRow(d.versionId))!.decisionComment).toBe('Wrong brand palette');
      expect(await designStatus(d.id)).toBe(DeliverableApprovalState.REJECTED);
    });

    it('requires a reason, through the API and the service', async () => {
      const { taskId, d } = await decidedDesign('approve');
      // Request validation refuses a blank reason before the service runs (422, as for other validation failures).
      const res = await api('manager', 'POST', reopenUrl(taskId, d), { status: 'REJECTED', reason: '   ', expectedStatus: 'APPROVED' });
      expect(res.status).toBe(422);
      const { REOPEN_REASON_REQUIRED } = await import('../services/design-reopen-rules');
      await expect(
        designs.reopenVersionDecision(...actor('manager'), taskId, d.id, d.versionId, { status: 'REJECTED', reason: 'no', expectedStatus: 'APPROVED' }),
      ).rejects.toThrow(REOPEN_REASON_REQUIRED);
      expect(await designStatus(d.id)).toBe(DeliverableApprovalState.APPROVED);
    });

    it('refuses a stale reopen, and a reopen by the assignee', async () => {
      const { REOPEN_STALE } = await import('../services/design-reopen-rules');
      const stale = await decidedDesign('approve');
      await expect(
        designs.reopenVersionDecision(...actor('manager'), stale.taskId, stale.d.id, stale.d.versionId, {
          status: 'REJECTED',
          reason: 'A later decision was made',
          expectedStatus: 'REJECTED',
        }),
      ).rejects.toThrow(REOPEN_STALE);

      const byAssignee = await decidedDesign('approve');
      const res = await api('employee', 'POST', reopenUrl(byAssignee.taskId, byAssignee.d), {
        status: 'REJECTED',
        reason: 'I want to change my own decision',
        expectedStatus: 'APPROVED',
      });
      expect(res.status).toBe(403);
      expect(await designStatus(byAssignee.d.id)).toBe(DeliverableApprovalState.APPROVED);
    });

    it('a completed task: refused without confirmation, refused to a Manager even when confirmed, and reopened with the design by the Owner', async () => {
      const { REOPEN_TASK_CONFIRM_REQUIRED, REOPEN_TASK_OWNER_ONLY } = await import('../services/design-reopen-rules');
      const done = await decidedDesign('approve');
      await reviews.approveTask(...actor('manager'), done.taskId);
      expect(await statusOf(done.taskId)).toBe(statusIds.Completed);
      const body = { status: 'CHANGES_REQUESTED', reason: 'The task needs another pass', expectedStatus: 'APPROVED' };

      const noConfirm = await api('owner', 'POST', reopenUrl(done.taskId, done.d), body);
      expect(noConfirm.status).toBe(400);
      expect(noConfirm.body.message).toBe(REOPEN_TASK_CONFIRM_REQUIRED);
      expect(await statusOf(done.taskId)).toBe(statusIds.Completed);

      const byManager = await api('manager', 'POST', reopenUrl(done.taskId, done.d), { ...body, reopenTask: true });
      expect(byManager.status).toBe(403);
      expect(byManager.body.message).toBe(REOPEN_TASK_OWNER_ONLY);
      expect(await statusOf(done.taskId)).toBe(statusIds.Completed);
      expect(await designStatus(done.d.id)).toBe(DeliverableApprovalState.APPROVED);

      const byOwner = await api('owner', 'POST', reopenUrl(done.taskId, done.d), { ...body, reopenTask: true });
      expect(byOwner.status).toBe(200);
      expect(await statusOf(done.taskId)).toBe(statusIds.Assigned);
      expect(await designStatus(done.d.id)).toBe(DeliverableApprovalState.CHANGES_REQUESTED);
      // A fresh work cycle starts at 0%, not at the 100% the completed task left behind; its history is kept, not erased.
      expect((await M.Task.findByPk(done.taskId)).progress).toBe(0);
      expect(await M.ActivityLog.count({ where: { taskId: done.taskId, action: 'COMPLETED' } })).toBe(1);
    });

    it('is atomic: when the design change fails after the task was reopened, the task stays completed and the design stays approved', async () => {
      const done = await decidedDesign('approve');
      await reviews.approveTask(...actor('manager'), done.taskId);
      const { TaskComment } = await import('../models/task-comment.model');
      const spy = jest.spyOn(TaskComment, 'create').mockRejectedValueOnce(new Error('comment store unavailable'));
      try {
        await expect(
          designs.reopenVersionDecision(...actor('owner'), done.taskId, done.d.id, done.d.versionId, {
            status: 'CHANGES_REQUESTED',
            reason: 'Logo needs a rework',
            expectedStatus: 'APPROVED',
            reopenTask: true,
          }),
        ).rejects.toThrow('comment store unavailable');
      } finally {
        spy.mockRestore();
      }
      expect(await statusOf(done.taskId)).toBe(statusIds.Completed);
      expect(await designStatus(done.d.id)).toBe(DeliverableApprovalState.APPROVED);
    });

    it('refuses a completed project with "reopen the project first", and an archived project with "restore the project first"', async () => {
      const { REOPEN_PROJECT_ARCHIVED, REOPEN_PROJECT_COMPLETED } = await import('../services/design-reopen-rules');
      const completedProject = await newProject('Closed for design');
      const closed = await decidedDesign('approve', completedProject);
      await M.Project.update({ status: ProjectStatusEnum.COMPLETED }, { where: { id: completedProject } });
      const closedRes = await api('owner', 'POST', reopenUrl(closed.taskId, closed.d), {
        status: 'REJECTED',
        reason: 'Closed project change',
        expectedStatus: 'APPROVED',
      });
      expect(closedRes.status).toBe(400);
      expect(closedRes.body.message).toBe(REOPEN_PROJECT_COMPLETED);

      const archivedProject = await newProject('Archived for design');
      const archived = await decidedDesign('approve', archivedProject);
      await M.Project.update({ archivedAt: new Date() }, { where: { id: archivedProject } });
      const archivedRes = await api('owner', 'POST', reopenUrl(archived.taskId, archived.d), {
        status: 'REJECTED',
        reason: 'Archived project change',
        expectedStatus: 'APPROVED',
      });
      expect(archivedRes.status).toBe(400);
      expect(archivedRes.body.message).toBe(REOPEN_PROJECT_ARCHIVED);
      expect(await designStatus(archived.d.id)).toBe(DeliverableApprovalState.APPROVED);
    });

    it('refuses to change a design version that a newer version replaced', async () => {
      const { REOPEN_NOT_LATEST } = await import('../services/design-reopen-rules');
      const { taskId, d } = await decidedDesign('approve');
      await api('manager', 'POST', reopenUrl(taskId, d), { status: 'CHANGES_REQUESTED', reason: 'Needs a new version', expectedStatus: 'APPROVED' });
      const second = await upload('employee', taskId, d.id, 'second.png');
      await submit('employee', taskId);
      await approve('manager', taskId, { id: d.id, versionId: second.id as string });
      const obsolete = await api('manager', 'POST', reopenUrl(taskId, d), { status: 'REJECTED', reason: 'Trying the old version', expectedStatus: 'APPROVED' });
      expect(obsolete.status).toBe(400);
      expect(obsolete.body.message).toBe(REOPEN_NOT_LATEST);
      expect(await designStatus(d.id)).toBe(DeliverableApprovalState.APPROVED);
    });

    it('lets only one of two simultaneous reopens of the same decision succeed', async () => {
      const { REOPEN_NOT_APPROVED, REOPEN_STALE } = await import('../services/design-reopen-rules');
      const { taskId, d } = await decidedDesign('approve');
      const attempt = (status: string) =>
        designs.reopenVersionDecision(...actor('manager'), taskId, d.id, d.versionId, {
          status,
          reason: `Simultaneous change ${status}`,
          expectedStatus: 'APPROVED',
        });
      const results = await Promise.allSettled([attempt('CHANGES_REQUESTED'), attempt('REJECTED')]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const failures: string[] = results.flatMap((r) => (r.status === 'rejected' && r.reason instanceof Error ? [r.reason.message] : []));
      expect(failures).toHaveLength(1);
      expect([REOPEN_STALE, REOPEN_NOT_APPROVED]).toContain(failures[0]);
    });

    it('reopens nothing for another organization', async () => {
      const { taskId, d } = await decidedDesign('approve');
      const res = await api('otherOwner', 'POST', reopenUrl(taskId, d), { status: 'REJECTED', reason: 'Trying from another company', expectedStatus: 'APPROVED' });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await designStatus(d.id)).toBe(DeliverableApprovalState.APPROVED);
    });

    it('a revised design is resubmitted and approved again through the existing flow', async () => {
      const { taskId, d } = await decidedDesign('reject');
      const revised = await upload('employee', taskId, d.id, 'revised.png');
      await submit('employee', taskId);
      await approve('manager', taskId, { id: d.id, versionId: revised.id as string });
      expect(await designStatus(d.id)).toBe(DeliverableApprovalState.APPROVED);
    });

    it('tells each viewer which decision actions they may use, from the server, and includes a completed task rule', async () => {
      const approved = await decidedDesign('approve');
      const asManager: VersionView[] = await designs.listVersions(...actor('manager'), approved.taskId, approved.d.id);
      expect(asManager[0].canChangeDecision).toBe(true);
      const asEmployee: VersionView[] = await designs.listVersions(...actor('employee'), approved.taskId, approved.d.id);
      expect(asEmployee[0].canChangeDecision).toBe(false);
      // The design list carries the same flags on its latest version, so Task Details can show the actions.
      const listed: Array<{ id: string; latestVersion: { canChangeDecision?: boolean } | null }> = await list('manager', approved.taskId);
      expect(listed.find((row) => row.id === approved.d.id)?.latestVersion?.canChangeDecision).toBe(true);
      const listedToEmployee: Array<{ id: string; latestVersion: { canChangeDecision?: boolean } | null }> = await list('employee', approved.taskId);
      expect(listedToEmployee.find((row) => row.id === approved.d.id)?.latestVersion?.canChangeDecision).toBeFalsy();

      const done = await decidedDesign('approve');
      await reviews.approveTask(...actor('manager'), done.taskId);
      const managerOnDone: VersionView[] = await designs.listVersions(...actor('manager'), done.taskId, done.d.id);
      expect(managerOnDone[0].canChangeDecision).toBe(false);
      const ownerOnDone: VersionView[] = await designs.listVersions(...actor('owner'), done.taskId, done.d.id);
      expect(ownerOnDone[0].canChangeDecision).toBe(true);

      const rejected = await decidedDesign('reject');
      const rejectedVersions: VersionView[] = await designs.listVersions(...actor('manager'), rejected.taskId, rejected.d.id);
      // A revision is asked for by whoever gives the work out, never by the person doing it.
      const revisable = async (who: Who) =>
        (await list(who, rejected.taskId)).find((row: { id: string }) => row.id === rejected.d.id).canRequestRevision;
      expect(await revisable('manager')).toBe(true);
      expect(await revisable('employee')).toBe(false);
      expect(rejectedVersions[0].canChangeDecision).toBe(false);
    });

    it('task-level Approve and Request Revision are offered only when every required design is approved', async () => {
      const { taskId, d } = await decidedDesign('none');
      const pending = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(pending.designGate.blockingCount).toBe(1);
      expect(pending.designGate.awaitingMyReviewCount).toBe(1);
      expect(pending.permissions.canApprove).toBe(false);
      expect(pending.permissions.canReject).toBe(false);
      await expect(reviews.approveTask(...actor('manager'), taskId)).rejects.toThrow(
        'Task cannot be approved until all required deliverables are approved.',
      );
      await expect(reviews.rejectTask(...actor('manager'), taskId, 'Please revise')).rejects.toThrow(
        'Designs must be approved before the task can be approved or sent back for changes.',
      );

      const assignee = await reviews.getTaskReviewPage(...actor('employee'), taskId);
      expect(assignee.designGate.awaitingMyReviewCount).toBe(0);
      expect(assignee.permissions.canApprove).toBe(false);

      await approve('manager', taskId, d);
      const cleared = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(cleared.designGate.satisfied).toBe(true);
      expect(cleared.permissions.canApprove).toBe(true);
    });

    it('a rejected design is reported as needing revision, not as awaiting review', async () => {
      const { taskId } = await decidedDesign('reject');
      const page = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(page.designGate.revisionRequiredCount).toBe(1);
      expect(page.designGate.awaitingMyReviewCount).toBe(0);
      expect(page.permissions.canApprove).toBe(false);
    });

    it('an optional design that is not approved does not block task-level approval', async () => {
      const taskId = await newTask('employee', 'Optional design task');
      const required = await draft('employee', taskId, 'Required poster');
      await draft('employee', taskId, 'Optional extra', false);
      await submit('employee', taskId);
      await approve('manager', taskId, required);
      const page = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(page.designGate.requiredCount).toBe(1);
      expect(page.designGate.satisfied).toBe(true);
      expect(page.permissions.canApprove).toBe(true);
      await expect(reviews.approveTask(...actor('manager'), taskId)).resolves.toBeDefined();
    });

    const withdrawUrl = (taskId: string, d: { id: string }) => `/api/tasks/${taskId}/deliverables/${d.id}/withdraw`;

    it('the assignee removes a rejected design: it no longer blocks approval, and its history stays', async () => {
      const { taskId, d } = await decidedDesign('reject');
      const before = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(before.designGate.blockingCount).toBe(1);

      const res = await api('employee', 'POST', withdrawUrl(taskId, d));
      expect(res.status).toBe(200);
      expect(res.body.data.withdrawn).toBe(true);

      const after = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(after.designGate.blockingCount).toBe(0);
      expect(after.designGate.satisfied).toBe(true);
      // The decision, its reason and the version are kept.
      const version = await versionRow(d.versionId);
      expect(version.approvalStatus).toBe(DeliverableApprovalState.REJECTED);
      expect(version.decisionComment).toBe('Off brand');
      const { TaskActivityLog } = await import('../models/task-activity-log.model');
      const logs = await TaskActivityLog.findAll({ where: { taskId } });
      expect(logs.some((l) => l.details !== null && 'type' in l.details && l.details.type === 'DESIGN_WITHDRAWN')).toBe(true);
    });

    it('the assignee removes a design whose changes were requested', async () => {
      const { taskId, d } = await decidedDesign('none');
      await designs.requestChangesVersion(...actor('manager'), taskId, d.id, d.versionId, 'Tighter');
      const res = await api('employee', 'POST', withdrawUrl(taskId, d));
      expect(res.status).toBe(200);
      expect((await versionRow(d.versionId)).approvalStatus).toBe(DeliverableApprovalState.CHANGES_REQUESTED);
      expect((await reviews.getTaskReviewPage(...actor('manager'), taskId)).designGate.blockingCount).toBe(0);
    });

    it('nobody but the actual assignee removes a design: the Owner, a Manager and an unrelated employee are refused', async () => {
      const { taskId, d } = await decidedDesign('reject');
      for (const who of ['owner', 'manager', 'colleague'] as const) {
        expect((await api(who, 'POST', withdrawUrl(taskId, d))).status).toBe(403);
      }
      expect((await M.Deliverable.findByPk(d.id)).withdrawnAt).toBeNull();
      expect((await reviews.getTaskReviewPage(...actor('manager'), taskId)).designGate.blockingCount).toBe(1);
    });

    it('an approved design can be removed by its assignee; its approval record is kept', async () => {
      const { taskId, d } = await decidedDesign('approve');
      const res = await api('employee', 'POST', withdrawUrl(taskId, d));
      expect(res.status).toBe(200);
      const version = await versionRow(d.versionId);
      expect(version.approvalStatus).toBe(DeliverableApprovalState.APPROVED);
      expect(version.decidedAt).not.toBeNull();
      expect((await M.Deliverable.findByPk(d.id)).withdrawnAt).not.toBeNull();
      expect(await statusOf(taskId)).not.toBe(statusIds.Completed);
    });

    it('withdrawing a design from review removes it from the reviewer obligations, and a decision on it is refused', async () => {
      const { WITHDRAWN_NO_DECISION } = await import('../services/design-withdrawal-rules');
      const { taskId, d } = await decidedDesign('none');
      const pending = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(pending.designGate.awaitingMyReviewCount).toBe(1);

      const res = await api('employee', 'POST', withdrawUrl(taskId, d));
      expect(res.status).toBe(200);
      const listed: Array<{ id: string; withdrawn: boolean; latestVersion: { canDecide?: boolean } | null }> = await list('manager', taskId);
      const row = listed.find((x) => x.id === d.id);
      expect(row?.withdrawn).toBe(true);
      expect(row?.latestVersion?.canDecide).toBe(false);
      const after = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(after.designGate.awaitingMyReviewCount).toBe(0);
      expect(after.designGate.blockingCount).toBe(0);
      await expect(approve('manager', taskId, d)).rejects.toThrow(WITHDRAWN_NO_DECISION);
    });

    it('a replacement version after removal is one obligation; the superseded version adds none', async () => {
      const { taskId, d } = await decidedDesign('reject');
      expect((await api('employee', 'POST', withdrawUrl(taskId, d))).status).toBe(200);
      await upload('employee', taskId, d.id, 'replacement.png');
      await submit('employee', taskId);
      const page = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(page.designGate.blockingCount).toBe(1);
      expect(page.designGate.revisionRequiredCount).toBe(0);
      expect(page.designGate.awaitingMyReviewCount).toBe(1);
      expect((await M.Deliverable.findByPk(d.id)).withdrawnAt).toBeNull();
    });

    it('when every submitted design is withdrawn, the reviewer is told so, and nothing is approved or completed automatically', async () => {
      const { taskId, d } = await decidedDesign('reject');
      const fresh = await newTask('employee', 'Task that never had designs');
      expect((await reviews.getTaskReviewPage(...actor('manager'), fresh)).designGate.allRequiredWithdrawn).toBe(false);
      expect((await api('employee', 'POST', withdrawUrl(taskId, d))).status).toBe(200);
      const page = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(page.designGate.allRequiredWithdrawn).toBe(true);
      expect(page.designGate.requiredCount).toBe(0);
      expect(page.designGate.satisfied).toBe(true);
      expect(await statusOf(taskId)).not.toBe(statusIds.Completed);
    });

    it('uploading a replacement draft keeps the removal until the new version is submitted', async () => {
      const { taskId, d } = await decidedDesign('reject');
      expect((await api('employee', 'POST', withdrawUrl(taskId, d))).status).toBe(200);
      await upload('employee', taskId, d.id, 'draft-only.png');
      expect((await M.Deliverable.findByPk(d.id)).withdrawnAt).not.toBeNull();
      await submit('employee', taskId);
      expect((await M.Deliverable.findByPk(d.id)).withdrawnAt).toBeNull();
    });

    it('a concurrent approval and withdrawal are serialised: each order is consistent, the approval record is never lost, and no deadlock', async () => {
      const { WITHDRAWN_NO_DECISION } = await import('../services/design-withdrawal-rules');
      const { taskId, d } = await decidedDesign('none');
      const outcomes = await Promise.allSettled([
        approve('manager', taskId, d),
        designs.withdrawDesign(...actor('employee'), taskId, d.id),
      ]);
      const refused = outcomes.flatMap((o) => (o.status === 'rejected' ? [o.reason] : []));
      for (const reason of refused) {
        expect(reason instanceof Error ? reason.message : '').not.toMatch(/deadlock/i);
      }
      const version = await versionRow(d.versionId);
      const deliverable = await M.Deliverable.findByPk(d.id);
      if (version.approvalStatus === DeliverableApprovalState.APPROVED) {
        // Approval first: the removal stood afterwards, and the approval record is kept.
        expect(outcomes.every((o) => o.status === 'fulfilled')).toBe(true);
        expect(version.decidedAt).not.toBeNull();
        expect(deliverable.withdrawnAt).not.toBeNull();
      } else {
        // Removal first: the decision was refused, the design is withdrawn and still pending.
        expect(refused).toHaveLength(1);
        expect(refused[0] instanceof Error ? refused[0].message : '').toBe(WITHDRAWN_NO_DECISION);
        expect(version.approvalStatus).toBe(DeliverableApprovalState.PENDING_APPROVAL);
        expect(deliverable.withdrawnAt).not.toBeNull();
      }
    });

    it('the migration adds three nullable columns to an existing table, twice, and leaves every existing row unchanged', async () => {
      // Existing data first, then the schema as it was before this feature.
      await decidedDesign('reject');
      const snapshot = `SELECT "id", "name", "approvalStatus", "latestVersionNumber", "requiresApproval" FROM "task_deliverables" ORDER BY "id"`;
      const before = await db.query(snapshot, { type: QueryTypes.SELECT });
      await owner.query(
        `ALTER TABLE "task_deliverables" DROP COLUMN IF EXISTS "withdrawnAt", DROP COLUMN IF EXISTS "withdrawnBy", DROP COLUMN IF EXISTS "withdrawnVersionNumber"`,
      );
      const migration = fs.readFileSync(path.resolve(__dirname, '../../migrations/add-design-withdrawal.sql'), 'utf8');
      await owner.query(migration);
      await owner.query(migration);
      const columns = await db.query<{ column_name: string; is_nullable: string }>(
        `SELECT column_name, is_nullable FROM information_schema.columns
          WHERE table_name = 'task_deliverables' AND column_name IN ('withdrawnAt', 'withdrawnBy', 'withdrawnVersionNumber')`,
        { type: QueryTypes.SELECT },
      );
      expect(columns).toHaveLength(3);
      expect(columns.every((c) => c.is_nullable === 'YES')).toBe(true);
      expect(await db.query(snapshot, { type: QueryTypes.SELECT })).toEqual(before);
    });

    it('each blocking design is named with its exact reason: unsubmitted, or pending while the task is not under review', async () => {
      const taskId = await newTask('employee', 'Exact reasons task');
      await draft('employee', taskId, 'Unsent poster');
      const unsent = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(unsent.designGate.blockingDesigns.map((b: { reason: string }) => b.reason)).toEqual(['NOT_SUBMITTED']);

      const { taskId: pendingTask } = await decidedDesign('none');
      await M.Task.update({ statusId: statusIds.Assigned }, { where: { id: pendingTask } });
      const stale = await reviews.getTaskReviewPage(...actor('manager'), pendingTask);
      expect(stale.designGate.blockingDesigns.map((b: { reason: string }) => b.reason)).toEqual(['PENDING_OUTSIDE_REVIEW']);
      expect(stale.designGate.awaitingMyReviewCount).toBe(0);
    });

    it('attribution names the original contributor and the latest submitter, and survives reassignment and removal', async () => {
      const { taskId, d } = await decidedDesign('reject');
      await M.Task.update({ assigneeId: ids.colleague }, { where: { id: taskId } });
      expect((await api('colleague', 'POST', withdrawUrl(taskId, d))).status).toBe(200);
      const listed: Array<{ id: string; attribution: { originalContributor: string | null; latestSubmittedBy: string | null } }> =
        await list('manager', taskId);
      const row = listed.find((x) => x.id === d.id);
      expect(row?.attribution.originalContributor).toBe('employee Test');
      expect(row?.attribution.latestSubmittedBy).toBe('employee Test');
    });

    /** A subtask under a parent assigned to the employee, with one design of the colleague's, decided as asked. */
    const subtaskUnderParent = async (decision: 'reject' | 'approve', parentAssignee: Who = 'employee') => {
      const parentId = await newTask(parentAssignee, 'Parent of a subtask design');
      const subId: string = (
        await M.Task.create({
          organizationId: orgA,
          projectId,
          title: 'Subtask under the parent',
          statusId: statusIds.Assigned,
          assigneeId: ids.colleague,
          assignedBy: ids.manager,
          createdBy: ids.manager,
          parentTaskId: parentId,
          taskType: TaskType.SUBTASK,
          priority: 'MEDIUM',
          progress: 0,
        })
      ).id;
      const d = await draft('colleague', subId, `Subtask design ${crypto.randomBytes(2).toString('hex')}`);
      await submit('colleague', subId);
      if (decision === 'reject') {
        await designs.rejectVersion(...actor('manager'), subId, d.id, d.versionId, 'Needs more contrast');
      } else {
        await approve('manager', subId, d);
      }
      return { parentId, subId, d };
    };

    it('the parent assignee uploads and submits a corrected version: attributed to them, the contributor keeps the earlier submission', async () => {
      const { subId, d } = await subtaskUnderParent('reject');
      const fixed = await upload('employee', subId, d.id, 'fixed.png');
      await reviews.submitForReview(...actor('employee'), subId);
      const corrected = await M.Version.findByPk(fixed.id);
      expect(corrected.uploadedBy).toBe(ids.employee);
      expect(corrected.submittedBy).toBe(ids.employee);
      const earlier = await versionRow(d.versionId);
      expect(earlier.submittedBy).toBe(ids.colleague);
      expect(earlier.approvalStatus).toBe(DeliverableApprovalState.REJECTED);
      const listed: Array<{ id: string; attribution: { originalContributor: string | null; latestSubmittedBy: string | null } }> =
        await list('manager', subId);
      const row = listed.find((x) => x.id === d.id);
      expect(row?.attribution.originalContributor).toBe('colleague Test');
      expect(row?.attribution.latestSubmittedBy).toBe('employee Test');
    });

    it('the parent assignee submits only the corrected design: an unrelated draft of the contributor is not published', async () => {
      const { subId, d } = await subtaskUnderParent('reject');
      const fixed = await upload('employee', subId, d.id, 'fixed-only.png');
      const other = await draft('colleague', subId, 'Unrelated colleague draft');
      await reviews.submitForReview(...actor('employee'), subId);
      expect((await M.Version.findByPk(fixed.id)).approvalStatus).toBe(DeliverableApprovalState.PENDING_APPROVAL);
      expect((await M.Version.findByPk(other.versionId)).approvalStatus).toBe(DeliverableApprovalState.DRAFT);
    });

    it('the parent assignee reads an eligible subtask design and lists it, but the subtask itself stays closed; a subtask of another parent task is refused', async () => {
      const { subId, d, parentId } = await subtaskUnderParent('reject');
      const other = await subtaskUnderParent('reject', 'recipient');
      const read = await api('employee', 'GET', `/api/tasks/${subId}/deliverables/${d.id}`);
      expect(read.status).toBe(200);
      expect(read.body.data.attribution.originalContributor).toBe('colleague Test');
      expect((await api('employee', 'GET', `/api/tasks/${subId}/deliverables`)).status).toBe(403);
      expect((await api('employee', 'GET', `/api/tasks/${subId}`)).status).toBeGreaterThanOrEqual(400);
      const listed = await api('employee', 'GET', `/api/tasks/${parentId}/subtask-revisions`);
      expect(listed.body.data.map((r: { design: { id: string } }) => r.design.id)).toContain(d.id);
      const elsewhere = await api('employee', 'GET', `/api/tasks/${other.subId}/deliverables/${other.d.id}`);
      expect(elsewhere.status).toBe(403);
      expect((await api('colleague', 'GET', `/api/tasks/${parentId}/subtask-revisions`)).body.data).toEqual([]);
    });

    it('a design read is refused across organizations', async () => {
      const { subId, d } = await subtaskUnderParent('reject');
      const res = await api('otherOwner', 'GET', `/api/tasks/${subId}/deliverables/${d.id}`);
      expect(res.status).toBeGreaterThanOrEqual(400);
    });

    it('the parent assignee returns a completed subtask through a controlled reopening, and the return is logged as a reopening', async () => {
      const { TaskActivityLog } = await import('../models/task-activity-log.model');
      const { subId, d } = await subtaskUnderParent('reject');
      await M.Task.update({ statusId: statusIds.Completed, progress: 100 }, { where: { id: subId } });
      const result = await designs.returnDesignToContributor(...actor('employee'), subId, d.id);
      expect(result.contributorId).toBe(ids.colleague);
      expect(await statusOf(subId)).toBe(statusIds.Assigned);
      // A fresh work cycle on the reopened subtask starts at 0%, not the 100% it completed at.
      expect((await M.Task.findByPk(subId)).progress).toBe(0);
      const logs = await TaskActivityLog.findAll({ where: { taskId: subId } });
      expect(logs.some((l) => l.details !== null && 'type' in l.details && l.details.type === 'SUBTASK_RETURNED' && 'reopened' in l.details && l.details.reopened === true)).toBe(true);
    });

    it('the parent assignee returns the subtask to its contributor: reopened, feedback carried, contributor notified, history kept', async () => {
      const { RETURN_ALREADY } = await import('../services/design-withdrawal-rules');
      const { TaskComment } = await import('../models/task-comment.model');
      const { subId, d } = await subtaskUnderParent('reject');
      const result = await designs.returnDesignToContributor(...actor('employee'), subId, d.id);
      expect(result.contributorId).toBe(ids.colleague);
      expect((await M.Task.findByPk(subId)).assigneeId).toBe(ids.colleague);
      expect(await statusOf(subId)).toBe(statusIds.Assigned);
      expect(await M.Version.count({ where: { deliverableId: d.id } })).toBe(1);
      expect((await versionRow(d.versionId)).decisionComment).toBe('Needs more contrast');
      expect(await TaskComment.count({ where: { taskId: subId } })).toBeGreaterThan(0);
      await settle();
      expect(await noticesFor(subId, 'TASK_ASSIGNED')).not.toHaveLength(0);
      await expect(designs.returnDesignToContributor(...actor('employee'), subId, d.id)).rejects.toThrow(RETURN_ALREADY);
    });

    it('the parent assignee removes a rejected subtask design, and its history is kept', async () => {
      const { subId, d } = await subtaskUnderParent('reject');
      expect((await api('employee', 'POST', withdrawUrl(subId, d))).status).toBe(200);
      expect((await versionRow(d.versionId)).decisionComment).toBe('Needs more contrast');
      expect(await M.Version.count({ where: { deliverableId: d.id } })).toBe(1);
    });

    it('only the parent assignee may revise a subtask design; the contributor, Manager and Owner are refused, and an approved design is not revisable', async () => {
      const rejected = await subtaskUnderParent('reject');
      await expect(designs.returnDesignToContributor(...actor('colleague'), rejected.subId, rejected.d.id)).rejects.toThrow('Forbidden');
      await expect(designs.returnDesignToContributor(...actor('manager'), rejected.subId, rejected.d.id)).rejects.toThrow('Forbidden');
      expect((await api('owner', 'POST', withdrawUrl(rejected.subId, rejected.d))).status).toBe(403);
      const approved = await subtaskUnderParent('approve');
      await expect(upload('employee', approved.subId, approved.d.id, 'nope.png')).rejects.toThrow('Forbidden');
      expect((await api('employee', 'POST', withdrawUrl(approved.subId, approved.d))).status).toBe(403);
    });

    it('production shape: a removed approved design leaves the obligations; an empty required design is named and resolved in review; the task is then approved', async () => {
      const { WITHDRAWN_NO_DECISION } = await import('../services/design-withdrawal-rules');
      const taskId = await newTask('employee', 'Production shaped task');
      const a = await draft('employee', taskId, 'Frame A');
      const b = await draft('employee', taskId, 'Frame B');
      const c = await draft('employee', taskId, 'Frame C');
      const empty = await designs.createDeliverable(...actor('employee'), taskId, { name: 'Empty design', requiresApproval: true });
      await submit('employee', taskId);
      for (const x of [a, b, c]) await approve('manager', taskId, x);
      let page = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(page.designGate.blockingDesigns).toEqual([{ name: 'Empty design', reason: 'NOT_SUBMITTED' }]);
      expect(page.permissions.canApprove).toBe(false);

      // Frame B is removed from the active submission: its approval record stays, and it is no longer an active item.
      expect((await api('employee', 'POST', `/api/tasks/${taskId}/deliverables/${b.id}/withdraw`)).status).toBe(200);
      const listed: Array<{ id: string; withdrawn: boolean; latestVersion: { approvalStatus: string; canDecide?: boolean } | null }> =
        await list('manager', taskId);
      const frameB = listed.find((x) => x.id === b.id);
      expect(frameB?.withdrawn).toBe(true);
      expect(frameB?.latestVersion?.approvalStatus).toBe(DeliverableApprovalState.APPROVED);
      expect(frameB?.latestVersion?.canDecide).toBe(false);
      expect((await versionRow(b.versionId)).decidedAt).not.toBeNull();
      await expect(approve('manager', taskId, b)).rejects.toThrow(WITHDRAWN_NO_DECISION);

      // The empty design is still named, and still blocks; nobody else can resolve it.
      page = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(page.designGate.blockingDesigns).toEqual([{ name: 'Empty design', reason: 'NOT_SUBMITTED' }]);
      await expect(reviews.approveTask(...actor('manager'), taskId)).rejects.toThrow('required deliverables');
      // A design the viewer cannot see is concealed with the same answer as an unknown one, and nothing is written.
      const versionsBefore = await M.Version.count({ where: { deliverableId: empty.id } });
      await expect(upload('colleague', taskId, empty.id, 'nope.png')).rejects.toThrow('Deliverable not found');
      expect(await M.Version.count({ where: { deliverableId: empty.id } })).toBe(versionsBefore);

      // The assignee resolves it while the task is under review: upload, then submit in review.
      const fixed = await upload('employee', taskId, empty.id, 'empty-now-designed.png');
      await reviews.submitForReview(...actor('employee'), taskId);
      expect(await statusOf(taskId)).toBe(statusIds['Under Review']);
      expect((await M.Version.findByPk(fixed.id)).approvalStatus).toBe(DeliverableApprovalState.PENDING_APPROVAL);
      page = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(page.designGate.blockingDesigns).toEqual([{ name: 'Empty design', reason: 'AWAITING_MY_DECISION' }]);

      await approve('manager', taskId, { id: empty.id, versionId: fixed.id });
      page = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(page.designGate.satisfied).toBe(true);
      expect(page.permissions.canApprove).toBe(true);
      await reviews.approveTask(...actor('manager'), taskId);
      expect(await statusOf(taskId)).toBe(statusIds.Completed);
      // History intact: Frame B's approval and Frame A's approval are still on record.
      expect((await versionRow(b.versionId)).approvalStatus).toBe(DeliverableApprovalState.APPROVED);
      expect((await versionRow(a.versionId)).approvalStatus).toBe(DeliverableApprovalState.APPROVED);
    });

    it('during a review the assignee may upload only the design that was never submitted, not a submitted one', async () => {
      const taskId = await newTask('employee', 'Recovery scope task');
      const submitted = await draft('employee', taskId, 'Submitted frame');
      const blocker = await designs.createDeliverable(...actor('employee'), taskId, { name: 'Blocking design', requiresApproval: true });
      await submit('employee', taskId);
      expect(await statusOf(taskId)).toBe(statusIds['Under Review']);
      // Recovery applies to the never-submitted design only.
      await expect(upload('employee', taskId, submitted.id, 'changed.png')).rejects.toThrow('This task is under review');
      expect(await M.Version.count({ where: { deliverableId: submitted.id } })).toBe(1);
      const recovered = await upload('employee', taskId, blocker.id, 'recovered.png');
      expect(recovered.id).toBeTruthy();
    });

    it('the assignee removes an empty required design during review; no one else can; another organization is refused', async () => {
      const taskId = await newTask('employee', 'Empty removal task');
      const solo = await draft('employee', taskId, 'Solo frame');
      const unneeded = await designs.createDeliverable(...actor('employee'), taskId, { name: 'Not needed', requiresApproval: true });
      await submit('employee', taskId);
      await approve('manager', taskId, solo);
      expect((await api('colleague', 'DELETE', `/api/tasks/${taskId}/deliverables/${unneeded.id}`)).status).toBe(403);
      expect((await api('otherOwner', 'DELETE', `/api/tasks/${taskId}/deliverables/${unneeded.id}`)).status).toBeGreaterThanOrEqual(400);
      expect((await api('employee', 'DELETE', `/api/tasks/${taskId}/deliverables/${unneeded.id}`)).status).toBe(200);
      const page = await reviews.getTaskReviewPage(...actor('manager'), taskId);
      expect(page.designGate.blockingCount).toBe(0);
      expect(page.permissions.canApprove).toBe(true);
      expect(await M.Deliverable.findByPk(unneeded.id)).toBeNull();
      expect((await versionRow(solo.versionId)).approvalStatus).toBe(DeliverableApprovalState.APPROVED);
    });

    it('a submitted design cannot be hard-deleted by its assignee, but logical removal of the same design still works; a non-assignee cannot submit into a review', async () => {
      const taskId = await newTask('employee', 'Submitted design removal task');
      const pending = await draft('employee', taskId, 'Pending frame');
      // Legitimate fixture: the colleague becomes the assignee, creates their own draft, and is then reassigned back.
      await M.Task.update({ assigneeId: ids.colleague }, { where: { id: taskId } });
      const colleagueDraft = await draft('colleague', taskId, 'Colleague frame');
      await M.Task.update({ assigneeId: ids.employee }, { where: { id: taskId } });
      await submit('employee', taskId);
      expect(await statusOf(taskId)).toBe(statusIds['Under Review']);
      // Hard deletion of a submitted design is refused by the existing rule.
      expect((await api('employee', 'DELETE', `/api/tasks/${taskId}/deliverables/${pending.id}`)).status).toBe(400);
      // Logical removal of the same submitted design remains available to its assignee.
      expect((await api('employee', 'POST', `/api/tasks/${taskId}/deliverables/${pending.id}/withdraw`)).status).toBe(200);
      expect((await M.Deliverable.findByPk(pending.id)).withdrawnAt).not.toBeNull();
      // The former assignee's unsubmitted draft cannot be submitted into the review by them: the unauthorized call is reached.
      await expect(reviews.submitForReview(...actor('colleague'), taskId)).rejects.toThrow('Forbidden');
      expect((await M.Version.findByPk(colleagueDraft.versionId)).approvalStatus).toBe(DeliverableApprovalState.DRAFT);
    });
  });

  describe('revising existing work: the same task, the same design, the next version', () => {
    const revise = (who: Who | 'otherOwner', taskId: string, body: Record<string, unknown> = {}) =>
      api(who, 'POST', `/api/tasks/${taskId}/revisions`, body);
    const history = async (who: Who, taskId: string) => {
      const res = await api(who, 'GET', `/api/tasks/${taskId}/work-history`);
      expect(res.status).toBe(200);
      return res.body.data;
    };
    const tasksInOrg = () => M.Task.count({ where: { organizationId: orgA } });
    const requestsOn = async (taskId: string) =>
      (await M.ActivityLog.findAll({ where: { taskId } })).filter((l: any) => l.details?.type === 'REVISION_REQUESTED' && !l.details.subtaskId);
    const numbers = async (deliverableId: string) =>
      (await M.Version.findAll({ where: { deliverableId }, order: [['versionNumber', 'ASC']] })).map((v: any) => v.versionNumber);

    /** A task whose design the Owner rejected. */
    async function rejectedTask(title: string) {
      const taskId = await newTask('employee', title);
      const d = await draft('employee', taskId, `${title} design`);
      await submit('employee', taskId);
      await designs.rejectVersion(...actor('owner'), taskId, d.id, d.versionId, 'Wrong colour');
      return { taskId, d };
    }

    /** A subtask finished and approved by its parent's assignee, whose design the Owner then rejected on the parent. */
    async function rejectedAbove(title: string) {
      const parentId = await newTask('employee', `${title} parent`);
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, { title: `${title} sub`, assigneeId: ids.recipient });
      await settle();
      const d = await draft('recipient', sub.id, `${title} art`);
      await submit('recipient', sub.id);
      await approve('employee', sub.id, d);
      await reviews.approveTask(...actor('employee'), sub.id);
      const { deliverableId } = await integration.integrateSubtaskDesign(...actor('employee'), sub.id, d.id, d.versionId);
      await submit('employee', parentId);
      const onParent = await M.Version.findOne({ where: { deliverableId } });
      await designs.rejectVersion(...actor('owner'), parentId, deliverableId, onParent.id, 'Logo too small');
      return { parentId, subId: sub.id as string, d, copyId: deliverableId as string, copyVersionId: onParent.id as string };
    }

    it('task: the manager gives the rejected work to someone else, who submits version 2 of the same design', async () => {
      const { taskId, d } = await rejectedTask('Reassigned revision');
      const before = await tasksInOrg();
      const asked = await revise('manager', taskId, { deliverableId: d.id, versionId: d.versionId, assigneeId: ids.colleague, instructions: 'Use the brand red' });
      expect(asked.status).toBe(201);
      expect(asked.body.data).toMatchObject({ taskId, assigneeId: ids.colleague, round: 1, created: true });
      expect(await tasksInOrg()).toBe(before);
      // A request is not a submission.
      expect(await numbers(d.id)).toEqual([1]);

      // The previous assignee is out at once, on every route.
      await expect(upload('employee', taskId, d.id, 'late.png')).rejects.toThrow('Forbidden');
      await expect(submit('employee', taskId)).rejects.toThrow('Forbidden');
      expect((await api('employee', 'PATCH', `/api/tasks/${taskId}`, { progress: 50 })).status).toBe(403);
      expect((await api('employee', 'POST', `/api/tasks/${taskId}/deliverables`, { name: 'Another' })).status).toBe(403);

      await expect(submit('colleague', taskId)).rejects.toThrow('Upload the corrected design');
      const v2 = await upload('colleague', taskId, d.id, 'v2.png');
      await submit('colleague', taskId);
      expect(await numbers(d.id)).toEqual([1, 2]);
      const first = await versionRow(d.versionId);
      expect(first).toMatchObject({ uploadedBy: ids.employee, submittedBy: ids.employee, decidedBy: ids.owner, approvalStatus: 'REJECTED' });
      expect(await versionRow(v2.id)).toMatchObject({ uploadedBy: ids.colleague, submittedBy: ids.colleague, approvalStatus: 'PENDING_APPROVAL' });
      await approve('owner', taskId, { id: d.id, versionId: v2.id });
      await reviews.approveTask(...actor('owner'), taskId);

      const told = await history('owner', taskId);
      expect(told.currentAssignee.id).toBe(ids.colleague);
      expect(told.originalContributor.id).toBe(ids.employee);
      expect(told.latestContributor.id).toBe(ids.colleague);
      expect(told.assignments.map((a: any) => [a.from?.id ?? null, a.to?.id])).toEqual([[ids.employee, ids.colleague]]);
      expect(told.designs).toHaveLength(1);
      expect(told.designs[0].versions.map((v: any) => [v.versionNumber, v.madeBy.id, v.decisions.map((x: any) => [x.decision, x.by.id])])).toEqual([
        [1, ids.employee, [['REJECTED', ids.owner]]],
        [2, ids.colleague, [['APPROVED', ids.owner]]],
      ]);
      expect(told.designs[0].revisions).toHaveLength(1);
      // Whose hands it changed: the history says who had it before, not only who has it now.
      expect(told.designs[0].revisions[0]).toMatchObject({ assignee: { id: ids.colleague }, previousAssignee: { id: ids.employee } });
      expect(told.reviews.filter((r: any) => r.kind === 'SUBMITTED_FOR_REVIEW')).toHaveLength(2);
    });

    it('task: the current assignee can be kept, and a retry or a double click opens one round', async () => {
      const { taskId, d } = await rejectedTask('Kept assignee');
      const ask = () => revise('manager', taskId, { deliverableId: d.id, versionId: d.versionId });
      const both = await Promise.all([ask(), ask()]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
      expect((await ask()).body.data).toMatchObject({ created: false, round: 1, assigneeId: ids.employee });
      expect(await requestsOn(taskId)).toHaveLength(1);
      // Kept with the same person: nothing changed hands, so there is no "previous" to name.
      const kept = (await history('manager', taskId)).designs[0].revisions[0];
      expect(kept).toMatchObject({ assignee: { id: ids.employee }, previousAssignee: null });
      // A different person for the same round is a reassignment, not a second round.
      expect((await revise('manager', taskId, { deliverableId: d.id, assigneeId: ids.colleague })).status).toBe(400);

      const v2 = await upload('employee', taskId, d.id, 'kept-v2.png');
      await submit('employee', taskId);
      await designs.requestChangesVersion(...actor('owner'), taskId, d.id, v2.id, 'Closer');
      expect((await ask()).body.data.created).toBe(false);
      const again = await revise('manager', taskId, { deliverableId: d.id, versionId: v2.id });
      expect(again.status).toBe(201);
      expect(again.body.data.round).toBe(2);
    });

    it('task: reassigning before any submission creates no task, version or revision, and the next submission is version 1', async () => {
      const taskId = await newTask('employee', 'Cannot do it');
      const d = await draft('employee', taskId, 'abandoned sketch');
      const before = await tasksInOrg();
      expect((await api('manager', 'PATCH', `/api/tasks/${taskId}`, { assigneeId: ids.colleague })).status).toBe(200);
      expect(await tasksInOrg()).toBe(before);
      expect(await requestsOn(taskId)).toEqual([]);
      await expect(upload('employee', taskId, d.id, 'late.png')).rejects.toThrow('Forbidden');
      await expect(submit('employee', taskId)).rejects.toThrow('Forbidden');
      // The sketch stays private to its author and takes no version number from the work that is submitted.
      expect(await list('colleague', taskId)).toEqual([]);
      const mine = await draft('colleague', taskId, 'real design');
      await submit('colleague', taskId);
      expect(await numbers(mine.id)).toEqual([1]);
      expect((await versionRow(d.versionId)).approvalStatus).toBe('DRAFT');
    });

    it("a former assignee's unsubmitted draft never leaves a gap in the submitted versions", async () => {
      const { taskId, d } = await rejectedTask('No gaps');
      const left = await upload('employee', taskId, d.id, 'left-behind.png');
      await revise('manager', taskId, { deliverableId: d.id, assigneeId: ids.colleague });
      const v2 = await upload('colleague', taskId, d.id, 'taken-over.png');
      await submit('colleague', taskId);
      expect((await versionRow(v2.id)).versionNumber).toBe(2);
      expect((await versionRow(left.id)).approvalStatus).toBe('DRAFT');
      expect((await designs.listVersions(...actor('owner'), taskId, d.id)).map((v: any) => v.versionNumber)).toEqual([1, 2]);
    });

    it('subtask: a rejection on the parent reopens the same subtask, and version 2 passes every approval again', async () => {
      const { parentId, subId, d, copyId, copyVersionId } = await rejectedAbove('Two levels');
      const before = await tasksInOrg();
      const shown = (await list('employee', parentId)).find((x: any) => x.id === copyId);
      expect(shown).toMatchObject({ canRequestRevision: true, fromSubtask: true, originSubtaskId: subId });

      const asked = await revise('employee', parentId, { deliverableId: copyId, versionId: copyVersionId, assigneeId: ids.colleague });
      expect(asked.status).toBe(201);
      expect(asked.body.data).toMatchObject({ taskId: subId, assigneeId: ids.colleague, created: true });
      expect((await revise('employee', parentId, { deliverableId: copyId, versionId: copyVersionId })).body.data.created).toBe(false);
      expect(await tasksInOrg()).toBe(before);
      expect(await M.Task.count({ where: { parentTaskId: parentId } })).toBe(1);
      expect(await statusOf(subId)).toBe(statusIds.Assigned);
      // Version 1 keeps the approval it had on the subtask and the rejection it had above.
      expect(await versionRow(d.versionId)).toMatchObject({ approvalStatus: 'APPROVED', decidedBy: ids.employee });
      expect(await versionRow(copyVersionId)).toMatchObject({ approvalStatus: 'REJECTED', decidedBy: ids.owner, uploadedBy: ids.recipient });
      // The subtask's own design still stands as approved there, the record kept; what it presents now follows the
      // Owner's rejection above and the open round it reopened, not that preserved record.
      const stillApprovedButReopened = (await list('owner', subId)).find((x: any) => x.id === d.id);
      expect(stillApprovedButReopened).toMatchObject({ approvalStatus: 'APPROVED', effectiveApprovalStatus: 'REJECTED' });

      // The person it was taken from: no changes, and only their own contribution to read.
      await expect(upload('recipient', subId, d.id, 'late.png')).rejects.toThrow('Forbidden');
      await expect(submit('recipient', subId)).rejects.toThrow('Forbidden');
      expect((await api('recipient', 'GET', `/api/tasks/${subId}/deliverables`)).status).toBe(403);
      const own = await history('recipient', subId);
      expect(own.ownContributionsOnly).toBe(true);
      expect(own.designs[0].versions.map((v: any) => v.versionNumber)).toEqual([1]);
      await expect(designs.downloadVersion(...actor('recipient'), subId, d.id, d.versionId)).resolves.toBeDefined();
      expect(await annotations.listAnnotations(...actor('recipient'), subId, d.id, d.versionId)).toEqual([]);

      // Nothing goes round the correction merely by submitting: a new version is still required, on whichever task.
      await expect(submit('colleague', subId)).rejects.toThrow('Upload the corrected design');
      await expect(submit('employee', parentId)).rejects.toThrow('Upload the corrected design');

      const v2 = await upload('colleague', subId, d.id, 'two-levels-v2.png');
      await submit('colleague', subId);
      expect((await versionRow(v2.id)).versionNumber).toBe(2);
      await expect(designs.downloadVersion(...actor('recipient'), subId, d.id, v2.id)).rejects.toThrow('Forbidden');
      expect((await history('recipient', subId)).designs[0].versions).toHaveLength(1);
      await expect(integration.integrateSubtaskDesign(...actor('employee'), subId, d.id, v2.id)).rejects.toThrow('Approve this design');
      await approve('employee', subId, { id: d.id, versionId: v2.id });
      await reviews.approveTask(...actor('employee'), subId);

      const added = await integration.integrateSubtaskDesign(...actor('employee'), subId, d.id, v2.id);
      expect(added.deliverableId).toBe(copyId);
      expect(await M.Deliverable.count({ where: { taskId: parentId } })).toBe(1);
      // Private until the parent is submitted, as any draft is; its assignee sees it.
      expect((await list('owner', parentId))[0].latestVersion.versionNumber).toBe(1);
      expect((await list('employee', parentId))[0].latestVersion.versionNumber).toBe(2);
      await submit('employee', parentId);
      const pending = (await list('owner', parentId))[0].latestVersion;
      expect(pending).toMatchObject({ versionNumber: 2, approvalStatus: 'PENDING_APPROVAL', uploadedBy: ids.colleague, submittedBy: ids.employee });
      // Approved again on the subtask, but the correction still awaits the Owner above: not green yet.
      const awaitingAbove = (await list('owner', subId)).find((x: any) => x.id === d.id);
      expect(awaitingAbove).toMatchObject({ approvalStatus: 'APPROVED', effectiveApprovalStatus: 'PENDING_APPROVAL' });
      await approve('owner', parentId, { id: copyId, versionId: pending.id });
      await reviews.approveTask(...actor('owner'), parentId);
      const satisfiedAtEveryStage = (await list('owner', subId)).find((x: any) => x.id === d.id);
      expect(satisfiedAtEveryStage).toMatchObject({ approvalStatus: 'APPROVED', effectiveApprovalStatus: 'APPROVED' });

      // One history, whichever page it is read from.
      const fromParent = (await history('owner', parentId)).designs;
      const fromSubtask = (await history('owner', subId)).designs;
      expect(fromParent).toEqual(fromSubtask);
      expect(fromParent[0].canonicalDeliverableId).toBe(d.id);
      expect(
        fromParent[0].versions.map((v: any) => [v.versionNumber, v.madeBy.id, v.decisions.map((x: any) => [x.stage, x.decision, x.by.id])]),
      ).toEqual([
        [1, ids.recipient, [['SUBTASK', 'APPROVED', ids.employee], ['PARENT', 'REJECTED', ids.owner]]],
        [2, ids.colleague, [['SUBTASK', 'APPROVED', ids.employee], ['PARENT', 'APPROVED', ids.owner]]],
      ]);
    });

    async function completedThenReopened(title: string) {
      const parentId = await newTask('employee', title);
      await M.Task.update({ assignedBy: ids.owner, createdBy: ids.owner }, { where: { id: parentId } });
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, { title: `${title} source`, assigneeId: ids.recipient });
      await settle();
      const d = await draft('recipient', sub.id, 'Original V1');
      await submit('recipient', sub.id);
      await approve('employee', sub.id, d);
      await reviews.approveTask(...actor('employee'), sub.id);
      const { deliverableId: copyId } = await integration.integrateSubtaskDesign(...actor('employee'), sub.id, d.id, d.versionId);
      await submit('employee', parentId);
      const copy = await M.Version.findOne({ where: { deliverableId: copyId } });
      await approve('owner', parentId, { id: copyId, versionId: copy.id });
      await reviews.approveTask(...actor('owner'), parentId);
      await reviews.rejectTask(...actor('owner'), parentId, 'Reopen whole task without rejecting its approved design');
      expect((await M.Task.findByPk(parentId)).progress).toBe(0);
      expect(await versionRow(copy.id)).toMatchObject({ approvalStatus: 'APPROVED' });
      return { parentId, subId: sub.id, d, copyId, copy };
    }

    it('completed parent reopened alone: its assignee reassigns the original subtask and every corrected approval is fresh', async () => {
      const { parentId, subId, d, copyId, copy } = await completedThenReopened('Production reopening');
      const before = await tasksInOrg();
      expect((await list('employee', parentId)).find((x: any) => x.id === copyId)).toMatchObject({ canRequestRevision: true, historicalApproval: true });
      const result = await revise('employee', parentId, { deliverableId: copyId, assigneeId: ids.colleague });
      expect(result.status).toBe(201);
      expect(result.body.data.taskId).toBe(subId);
      expect(await tasksInOrg()).toBe(before);
      expect(await M.Task.findByPk(subId)).toMatchObject({ assigneeId: ids.colleague, progress: 0, statusId: statusIds.Assigned });
      expect((await list('employee', parentId)).find((x: any) => x.id === copyId)).toMatchObject({ effectiveApprovalStatus: 'CHANGES_REQUESTED', historicalApproval: false });
      await expect(submit('employee', parentId)).rejects.toThrow();
      await expect(upload('recipient', subId, d.id, 'former.png')).rejects.toThrow('Forbidden');
      await expect(submit('recipient', subId)).rejects.toThrow('Forbidden');
      const v2 = await upload('colleague', subId, d.id, 'corrected.png');
      await submit('colleague', subId);
      expect(await versionRow(v2.id)).toMatchObject({ approvalStatus: 'PENDING_APPROVAL', uploadedBy: ids.colleague });
      await approve('employee', subId, { id: d.id, versionId: v2.id });
      await reviews.approveTask(...actor('employee'), subId);
      await expect(submit('employee', parentId)).rejects.toThrow();
      expect((await list('employee', parentId)).find((x: any) => x.id === copyId).effectiveApprovalStatus).toBe('CHANGES_REQUESTED');
      await integration.integrateSubtaskDesign(...actor('employee'), subId, d.id, v2.id);
      await submit('employee', parentId);
      const pending = (await list('employee', parentId)).find((x: any) => x.id === copyId).latestVersion;
      expect(pending.approvalStatus).toBe('PENDING_APPROVAL');
      await approve('owner', parentId, { id: copyId, versionId: pending.id });
      await reviews.approveTask(...actor('owner'), parentId);
      expect(await versionRow(d.versionId)).toMatchObject({ approvalStatus: 'APPROVED', uploadedBy: ids.recipient });
      expect(await versionRow(copy.id)).toMatchObject({ approvalStatus: 'APPROVED' });
      expect(await numbers(d.id)).toEqual([1, 2]);
      expect(await M.Task.count({ where: { parentTaskId: parentId } })).toBe(1);
    });

    it('completed parent reopened alone: return to original contributor or correct personally, without invalidating the completed source', async () => {
      const returned = await completedThenReopened('Return original');
      await designs.returnDesignToContributor(...actor('employee'), returned.parentId, returned.copyId);
      expect(await M.Task.findByPk(returned.subId)).toMatchObject({ assigneeId: ids.recipient, progress: 0, statusId: statusIds.Assigned });
      const personal = await completedThenReopened('Personal correction');
      await expect(designs.returnDesignToContributor(...actor('recipient'), personal.parentId, personal.copyId)).rejects.toThrow('Forbidden');
      const v2 = await upload('employee', personal.parentId, personal.copyId, 'personal-v2.png');
      expect(v2).toMatchObject({ uploadedBy: ids.employee, approvalStatus: 'DRAFT' });
      expect(await statusOf(personal.subId)).toBe(statusIds.Completed);
      await submit('employee', personal.parentId);
      const current = (await list('employee', personal.parentId)).find((x: any) => x.id === personal.copyId).latestVersion;
      expect(current).toMatchObject({ approvalStatus: 'PENDING_APPROVAL', uploadedBy: ids.employee });
      expect(await versionRow(personal.copy.id)).toMatchObject({ approvalStatus: 'APPROVED', uploadedBy: ids.recipient });
    });

    it('a parent reassignment immediately revokes the former parent assignee revision writes', async () => {
      const { parentId, copyId } = await completedThenReopened('Parent authority revoked');
      await M.Task.update({ assigneeId: ids.colleague }, { where: { id: parentId } });
      await expect(upload('employee', parentId, copyId, 'former-parent.png')).rejects.toThrow('Forbidden');
      await expect(designs.returnDesignToContributor(...actor('employee'), parentId, copyId)).rejects.toThrow('Forbidden');
      const denied = await revise('employee', parentId, { deliverableId: copyId, assigneeId: ids.recipient });
      expect(denied.status).toBe(403);
    });

    it("the main task's current assignee returns an integrated design to its original contributor directly from the parent, without a subtask-only route", async () => {
      const { RETURN_ALREADY } = await import('../services/design-withdrawal-rules');
      const { parentId, subId, d, copyId } = await rejectedAbove('Direct return');
      // The subtask's own assignee is not the main task's assignee, and may not call this from the parent.
      await expect(designs.returnDesignToContributor(...actor('recipient'), parentId, copyId)).rejects.toThrow('Forbidden');

      const result = await designs.returnDesignToContributor(...actor('employee'), parentId, copyId);
      expect(result).toMatchObject({ subtaskId: subId, deliverableId: d.id, contributorId: ids.recipient });
      expect(await statusOf(subId)).toBe(statusIds.Assigned);
      expect((await M.Task.findByPk(subId)).assigneeId).toBe(ids.recipient);
      // No duplicate subtask or design was created for this.
      expect(await M.Task.count({ where: { parentTaskId: parentId } })).toBe(1);
      expect(await M.Deliverable.count({ where: { taskId: parentId } })).toBe(1);
      // A second return for the same rejection is refused.
      await expect(designs.returnDesignToContributor(...actor('employee'), parentId, copyId)).rejects.toThrow(RETURN_ALREADY);
    });

    it('canReturn and canRevise flags are true on the parent page for a copy rejected there, and false on the unaffected subtask record', async () => {
      const { parentId, subId, copyId, d } = await rejectedAbove('Flag check');
      const onParent = (await list('employee', parentId)).find((x: any) => x.id === copyId);
      expect(onParent?.latestVersion).toMatchObject({ canReturn: true, canRevise: true });
      const onSubtask = (await list('employee', subId)).find((x: any) => x.id === d.id);
      expect(onSubtask?.latestVersion).toMatchObject({ canReturn: false, canRevise: false });
      const asOutsider = (await list('colleague', parentId)).find((x: any) => x.id === copyId);
      expect(asOutsider?.latestVersion).toMatchObject({ canReturn: false, canRevise: false });
    });

    it('reopening a completed task lets its assignee add a version to a design that stayed approved, with no rejection or revision request of its own', async () => {
      const taskId = await newTask('employee', 'Two designs reopened');
      const a = await draft('employee', taskId, 'Design A');
      const b = await draft('employee', taskId, 'Design B');
      await submit('employee', taskId);
      await approve('owner', taskId, a);
      await approve('owner', taskId, b);
      await reviews.approveTask(...actor('owner'), taskId);
      expect(await statusOf(taskId)).toBe(statusIds.Completed);

      // The Owner reopens the task by changing design A's decision; design B is untouched, and stays approved.
      await designs.reopenVersionDecision(...actor('owner'), taskId, a.id, a.versionId, {
        status: 'REJECTED',
        reason: 'Wrong direction after all',
        expectedStatus: 'APPROVED',
        reopenTask: true,
      });
      expect(await statusOf(taskId)).not.toBe(statusIds.Completed);
      expect((await versionRow(b.versionId)).approvalStatus).toBe('APPROVED');

      // Someone no longer on the task may not act on it...
      await expect(upload('colleague', taskId, b.id, 'not-assignee.png')).rejects.toThrow('Forbidden');
      // ...but design B's own record was never rejected and carries no revision request of its own; the current
      // assignee may still add a corrected version of it, simply because the work is reopened.
      const v2 = await upload('employee', taskId, b.id, 'design-b-v2.png');
      expect(v2).toMatchObject({ versionNumber: 2, uploadedBy: ids.employee, approvalStatus: 'DRAFT' });
      // The stale approval stands exactly as it was; the new version does not inherit or satisfy it.
      expect((await versionRow(b.versionId)).approvalStatus).toBe('APPROVED');
      expect((await M.Deliverable.findByPk(b.id)).latestVersionNumber).toBe(1);
    });

    it("the main task's current assignee personally corrects an integrated design after a rejection above, without delegating it back to the subtask", async () => {
      const { parentId, d, copyId, copyVersionId } = await rejectedAbove('Direct correction');

      // The subtask's own assignee, and someone with no part in either task, are both refused: this is the main
      // task's correction to make.
      await expect(upload('recipient', parentId, copyId, 'not-assignee.png')).rejects.toThrow('Forbidden');
      await expect(upload('colleague', parentId, copyId, 'not-assignee.png')).rejects.toThrow('Forbidden');

      // The main task's own assignee corrects it directly: no revision request, no detour through the subtask.
      const v2 = await upload('employee', parentId, copyId, 'direct-v2.png');
      expect(v2).toMatchObject({ versionNumber: 2, uploadedBy: ids.employee, approvalStatus: 'DRAFT' });
      expect(await M.Deliverable.count({ where: { taskId: parentId } })).toBe(1);
      expect(await M.Task.count({ where: { parentTaskId: parentId } })).toBe(1);

      await submit('employee', parentId);
      const pending = (await list('owner', parentId)).find((x: any) => x.id === copyId).latestVersion;
      expect(pending).toMatchObject({ versionNumber: 2, approvalStatus: 'PENDING_APPROVAL', uploadedBy: ids.employee, submittedBy: ids.employee });
      await approve('owner', parentId, { id: copyId, versionId: pending.id });
      await reviews.approveTask(...actor('owner'), parentId);

      // Version 1 is still Vidushi-the-contributor's, carrying the Owner's earlier rejection above, exactly as it was;
      // version 2, the correction, is Prashast-the-main-assignee's alone. The subtask's own design and its approval
      // there are untouched.
      expect(await versionRow(copyVersionId)).toMatchObject({ approvalStatus: 'REJECTED', uploadedBy: ids.recipient, decidedBy: ids.owner });
      expect(await versionRow(d.versionId)).toMatchObject({ approvalStatus: 'APPROVED', uploadedBy: ids.recipient, decidedBy: ids.employee });
      const historyDesigns = (await history('owner', parentId)).designs;
      expect(historyDesigns[0].canonicalDeliverableId).toBe(d.id);
      expect(historyDesigns[0].versions.map((v: any) => [v.versionNumber, v.madeBy.id])).toEqual([
        [1, ids.recipient],
        [2, ids.employee],
      ]);
    });

    it("version numbers never collide when the main task's assignee both personally corrects an integrated design and later delegates another correction on it", async () => {
      const { parentId, subId, d, copyId } = await rejectedAbove('Mixed correction');

      // The main assignee corrects it personally first, leaving an unsubmitted draft of their own.
      const personal = await upload('employee', parentId, copyId, 'personal-v2.png');
      expect(personal).toMatchObject({ versionNumber: 2, uploadedBy: ids.employee, approvalStatus: 'DRAFT' });

      // They then delegate a correction instead, reusing the original subtask rather than creating a new one.
      await designs.returnDesignToContributor(...actor('employee'), parentId, copyId);
      const delegated = await upload('recipient', subId, d.id, 'delegated-v2.png');
      await submit('recipient', subId);
      await approve('employee', subId, { id: d.id, versionId: delegated.id });
      await reviews.approveTask(...actor('employee'), subId);
      const added = await integration.integrateSubtaskDesign(...actor('employee'), subId, d.id, delegated.id);
      expect(added.deliverableId).toBe(copyId);

      // The delegated correction takes a version number past the personal draft left behind, so it is unambiguously
      // the one that gets submitted; the stray personal draft costs the design no place in the sequence.
      await submit('employee', parentId);
      const pending = (await list('owner', parentId)).find((x: any) => x.id === copyId).latestVersion;
      expect(pending).toMatchObject({ versionNumber: 3, uploadedBy: ids.recipient, submittedBy: ids.employee });
      expect(await M.Deliverable.count({ where: { taskId: parentId } })).toBe(1);
      expect(await M.Task.count({ where: { parentTaskId: parentId } })).toBe(1);
    });

    it('subtask: the Owner asks for changes twice after the parent assignee approved, and hands it on each time: one design, versions 1 to 3', async () => {
      const parentId = await newTask('employee', 'Three rounds parent');
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, { title: 'Three rounds sub', assigneeId: ids.recipient });
      const d = await draft('recipient', sub.id, 'Three rounds art');
      await submit('recipient', sub.id);
      await approve('employee', sub.id, d);
      await reviews.approveTask(...actor('employee'), sub.id);
      const { deliverableId: onParent } = await integration.integrateSubtaskDesign(...actor('employee'), sub.id, d.id, d.versionId);
      await submit('employee', parentId);
      const current = async () => M.Version.findOne({ where: { deliverableId: onParent }, order: [['versionNumber', 'DESC']] });
      await designs.requestChangesVersion(...actor('owner'), parentId, onParent, (await current()).id, 'Round 1');

      let previous: Who = 'recipient';
      for (const [round, who] of [[1, 'colleague'], [2, 'recipient']] as Array<[number, Who]>) {
        const asked = await revise('owner', parentId, { deliverableId: onParent, versionId: (await current()).id, assigneeId: ids[who] });
        expect(asked.status).toBe(201);
        expect(asked.body.data).toMatchObject({ taskId: sub.id, assigneeId: ids[who], round, created: true });
        expect(await statusOf(sub.id)).toBe(statusIds.Assigned);
        await expect(upload(previous, sub.id, d.id, 'late.png')).rejects.toThrow('Forbidden');

        const next = await upload(who, sub.id, d.id, `round-${round + 1}.png`);
        await submit(who, sub.id);
        // The approval of the earlier version does not carry over.
        await expect(integration.integrateSubtaskDesign(...actor('employee'), sub.id, d.id, next.id)).rejects.toThrow('Approve this design');
        await approve('employee', sub.id, { id: d.id, versionId: next.id });
        await reviews.approveTask(...actor('employee'), sub.id);
        const add = () => integration.integrateSubtaskDesign(...actor('employee'), sub.id, d.id, next.id);
        const twice = await Promise.allSettled([add(), add()]);
        expect(twice.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        await submit('employee', parentId);
        if (round === 1) await designs.requestChangesVersion(...actor('owner'), parentId, onParent, (await current()).id, 'Round 2');
        previous = who;
      }

      expect(await M.Deliverable.count({ where: { taskId: parentId } })).toBe(1);
      expect(await M.Task.count({ where: { parentTaskId: parentId } })).toBe(1);
      expect(await numbers(d.id)).toEqual([1, 2, 3]);
      expect(await numbers(onParent)).toEqual([1, 2, 3]);
      // The two versions sent back stay on record and hold nothing up.
      await approve('owner', parentId, { id: onParent, versionId: (await current()).id });
      await reviews.approveTask(...actor('owner'), parentId);
      expect(await statusOf(parentId)).toBe(statusIds.Completed);
      const told = (await history('owner', parentId)).designs;
      expect(told).toEqual((await history('owner', sub.id)).designs);
      expect(told).toHaveLength(1);
      expect(told[0].versions.map((v: any) => [v.versionNumber, v.madeBy.id, v.decisions.map((x: any) => `${x.stage} ${x.decision}`)])).toEqual([
        [1, ids.recipient, ['SUBTASK APPROVED', 'PARENT CHANGES_REQUESTED']],
        [2, ids.colleague, ['SUBTASK APPROVED', 'PARENT CHANGES_REQUESTED']],
        [3, ids.recipient, ['SUBTASK APPROVED', 'PARENT APPROVED']],
      ]);
    });

    it('a design integrated before this release takes its corrected version on the same parent design', async () => {
      const old = await rejectedAbove('Integrated earlier');
      // Earlier rows did not share the id of the version they created.
      await owner.query('UPDATE "task_integrations" SET "id" = gen_random_uuid() WHERE "deliverableId" = :id', { replacements: { id: old.copyId } });
      expect((await revise('employee', old.parentId, { deliverableId: old.copyId })).body.data).toMatchObject({ taskId: old.subId, created: true });
      const v2 = await upload('recipient', old.subId, old.d.id, 'earlier-v2.png');
      await submit('recipient', old.subId);
      await approve('employee', old.subId, { id: old.d.id, versionId: v2.id });
      const added = await integration.integrateSubtaskDesign(...actor('employee'), old.subId, old.d.id, v2.id);
      expect(added.deliverableId).toBe(old.copyId);
      expect(await M.Deliverable.count({ where: { taskId: old.parentId } })).toBe(1);
      expect(await numbers(old.copyId)).toEqual([1, 2]);
    });

    it('a second parent copy made before this release does not trap the parent: its assignee removes the rejected one', async () => {
      const old = await rejectedAbove('Copied twice');
      const second = await M.Deliverable.create({
        organizationId: orgA,
        taskId: old.parentId,
        name: 'Copied twice art',
        requiresApproval: true,
        approvalStatus: null,
        latestVersionNumber: null,
        sortOrder: 5,
        createdBy: ids.employee,
      });
      const copy = await upload('employee', old.parentId, second.id, 'second-copy.png');
      expect((await api('employee', 'POST', `/api/tasks/${old.parentId}/deliverables/${old.copyId}/withdraw`)).status).toBe(200);
      await submit('employee', old.parentId);
      await approve('owner', old.parentId, { id: second.id, versionId: copy.id });
      await reviews.approveTask(...actor('owner'), old.parentId);
      expect(await statusOf(old.parentId)).toBe(statusIds.Completed);
    });

    it('a removed design is not revised, and the person given a revision is told once', async () => {
      const { WITHDRAWN_NO_REVISION } = await import('../services/design-withdrawal-rules');
      const removed = await rejectedTask('Removed design');
      expect((await api('employee', 'POST', `/api/tasks/${removed.taskId}/deliverables/${removed.d.id}/withdraw`)).status).toBe(200);
      const refused = await revise('manager', removed.taskId, { deliverableId: removed.d.id, versionId: removed.d.versionId });
      expect(refused.status).toBe(400);
      expect(refused.body.message).toBe(WITHDRAWN_NO_REVISION);
      expect(await requestsOn(removed.taskId)).toEqual([]);

      const { taskId, d } = await rejectedTask('Told once');
      const ask = () => revise('manager', taskId, { deliverableId: d.id, versionId: d.versionId, assigneeId: ids.colleague });
      expect((await ask()).status).toBe(201);
      expect((await ask()).status).toBe(200);
      await settle();
      expect((await noticesFor(taskId, 'TASK_ASSIGNED')).filter((n: any) => n.userId === ids.colleague)).toHaveLength(1);
    });

    it('revision subtasks made before this release stay listed, and removing the design keeps them', async () => {
      const { DesignRevisionSubtask } = await import('../models/design-revision-subtask.model');
      const { taskId, d } = await rejectedTask('Earlier revision subtask');
      const sub = await subtasks.createSubtask(...actor('employee'), taskId, { title: 'Earlier revision', assigneeId: ids.colleague });
      await DesignRevisionSubtask.create({
        organizationId: orgA,
        taskId,
        deliverableId: d.id,
        versionId: d.versionId,
        subtaskId: sub.id,
        idempotencyKey: crypto.randomBytes(12).toString('hex'),
        createdBy: ids.employee,
      });
      const listed = async () =>
        (await api('manager', 'GET', `/api/tasks/${taskId}/deliverables/${d.id}/revision-subtasks`)).body.data.map((r: any) => r.subtaskId);
      expect(await listed()).toEqual([sub.id]);
      expect((await api('employee', 'POST', `/api/tasks/${taskId}/deliverables/${d.id}/withdraw`)).status).toBe(200);
      expect(await listed()).toEqual([sub.id]);
    });

    it('subtask: its assignee can be kept, or the parent assignee can take the revision over', async () => {
      const kept = await rejectedAbove('Kept below');
      expect((await revise('employee', kept.parentId, { deliverableId: kept.copyId })).body.data).toMatchObject({ taskId: kept.subId, assigneeId: ids.recipient });
      await expect(upload('recipient', kept.subId, kept.d.id, 'kept-v2.png')).resolves.toMatchObject({ versionNumber: 2 });

      const taken = await rejectedAbove('Taken over');
      expect((await revise('employee', taken.parentId, { deliverableId: taken.copyId, assigneeId: ids.employee })).status).toBe(201);
      const v2 = await upload('employee', taken.subId, taken.d.id, 'taken-v2.png');
      await submit('employee', taken.subId);
      // Nobody approves their own work.
      await expect(approve('employee', taken.subId, { id: taken.d.id, versionId: v2.id })).rejects.toThrow('Forbidden');
      await approve('manager', taken.subId, { id: taken.d.id, versionId: v2.id });
      const added = await integration.integrateSubtaskDesign(...actor('employee'), taken.subId, taken.d.id, v2.id);
      expect(added.deliverableId).toBe(taken.copyId);
    });

    it('is refused to the person doing the work, to unrelated people, to other organizations, and for work not sent back', async () => {
      const { taskId, d } = await rejectedTask('Not theirs');
      const body = { deliverableId: d.id, versionId: d.versionId, assigneeId: ids.colleague };
      for (const who of ['employee', 'colleague', 'outsider', 'superadmin'] as const) {
        expect((await revise(who, taskId, body)).status).toBe(403);
      }
      expect((await revise('otherOwner', taskId, body)).status).toBe(404);
      expect((await api('outsider', 'GET', `/api/tasks/${taskId}/work-history`)).status).toBe(403);
      expect(await requestsOn(taskId)).toEqual([]);

      const fresh = await newTask('employee', 'Not sent back');
      const pending = await draft('employee', fresh, 'pending one');
      expect((await revise('manager', fresh)).status).toBe(400);
      await submit('employee', fresh);
      expect((await revise('manager', fresh, { deliverableId: pending.id })).status).toBe(400);
      await approve('manager', fresh, pending);
      expect((await revise('manager', fresh, { deliverableId: pending.id })).status).toBe(400);

      const above = await rejectedAbove('Not the subtask assignee');
      expect((await revise('recipient', above.parentId, { deliverableId: above.copyId })).status).toBe(403);
    });

    it('keeps a closed project closed', async () => {
      const id = await newProject('Closed for revision');
      const taskId = await newTask('employee', 'In a closed project', id);
      const d = await draft('employee', taskId, 'closed design');
      await submit('employee', taskId);
      await designs.rejectVersion(...actor('owner'), taskId, d.id, d.versionId, 'No');
      await M.Project.update({ status: ProjectStatusEnum.ARCHIVED, archivedAt: new Date() }, { where: { id } });
      const res = await revise('owner', taskId, { deliverableId: d.id });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Restore the project first/);
    });

    it('work without designs: sent back, given to someone else and submitted again, as a task and as a finished subtask', async () => {
      const taskId = await newTask('employee', 'Plain work');
      await submit('employee', taskId);
      await reviews.rejectTask(...actor('owner'), taskId, 'Not complete');
      expect((await history('manager', taskId)).canRequestRevision).toBe(true);
      expect((await revise('manager', taskId, { assigneeId: ids.colleague })).status).toBe(201);
      expect((await revise('manager', taskId, { assigneeId: ids.colleague })).body.data.created).toBe(false);
      expect((await history('manager', taskId)).canRequestRevision).toBe(false);
      await expect(submit('employee', taskId)).rejects.toThrow('Forbidden');
      await submit('colleague', taskId);
      await reviews.approveTask(...actor('owner'), taskId);
      const told = await history('owner', taskId);
      expect([told.originalContributor.id, told.latestContributor.id]).toEqual([ids.employee, ids.colleague]);
      expect(told.reviews.map((r: any) => r.kind)).toEqual(['SUBMITTED_FOR_REVIEW', 'REJECTED', 'SUBMITTED_FOR_REVIEW', 'APPROVED']);

      const parentId = await newTask('employee', 'Plain parent');
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, { title: 'Plain sub', assigneeId: ids.recipient });
      await submit('recipient', sub.id);
      await reviews.approveTask(...actor('employee'), sub.id);
      expect((await revise('employee', sub.id)).status).toBe(400);
      await submit('employee', parentId);
      await reviews.rejectTask(...actor('owner'), parentId, 'The copy is wrong');
      expect((await revise('employee', sub.id)).body.data).toMatchObject({ taskId: sub.id, assigneeId: ids.recipient, created: true });
      expect((await revise('employee', sub.id)).body.data.created).toBe(false);
      expect(await statusOf(sub.id)).toBe(statusIds.Assigned);
      expect(await M.Task.count({ where: { parentTaskId: parentId } })).toBe(1);
      await submit('recipient', sub.id);
      expect(await statusOf(sub.id)).toBe(statusIds['Under Review']);
    });

    it('when a parent task changes hands, so does the review of the subtasks its assignee gave out', async () => {
      const parentId = await newTask('employee', 'Handed over');
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, { title: 'Handed over sub', assigneeId: ids.recipient });
      await taskService.updateTask(...actor('manager'), parentId, { assigneeId: ids.colleague });
      await submit('recipient', sub.id);
      await expect(reviews.approveTask(...actor('employee'), sub.id)).rejects.toThrow('Forbidden');
      await reviews.approveTask(...actor('colleague'), sub.id);
      expect(await statusOf(sub.id)).toBe(statusIds.Completed);
    });

    it('a subtask reassignment is recorded once, and keeping the same person records nothing', async () => {
      const parentId = await newTask('employee', 'Recorded parent');
      const sub = await subtasks.createSubtask(...actor('employee'), parentId, { title: 'Recorded sub', assigneeId: ids.recipient });
      await subtasks.updateSubtask(...actor('employee'), parentId, sub.id, { assigneeId: ids.recipient });
      await subtasks.updateSubtask(...actor('employee'), parentId, sub.id, { assigneeId: ids.colleague });
      const told = await history('employee', sub.id);
      expect(told.assignments.map((a: any) => [a.from?.id ?? null, a.to?.id, a.by.id])).toEqual([
        [null, ids.recipient, ids.employee],
        [ids.recipient, ids.colleague, ids.employee],
      ]);
    });

    it('removing an account keeps the credit for what that person made', async () => {
      const role = (await M.Role.findOne({ where: { name: 'Employee', isSystem: true } }))!.id;
      const leaver = await M.User.create({
        firstName: 'leaver',
        lastName: 'Test',
        name: 'Leaver Test',
        phoneNumber: `+${crypto.randomBytes(8).toString('hex')}`,
        email: `leaver-${crypto.randomBytes(4).toString('hex')}@design.test`,
        organizationId: orgA,
        roleId: role,
        status: 'ACTIVE',
      });
      const taskId = await newTask('employee', 'Outlives its author');
      await M.Task.update({ assigneeId: leaver.id }, { where: { id: taskId } });
      const as = [AppRole.EMPLOYEE, leaver.id, orgA] as const;
      const made = await designs.createDeliverable(...as, taskId, { name: 'Last work', requiresApproval: true });
      const v1 = await designs.createVersion(...as, taskId, made.id, { file: file('last.png'), deliveryType: 'DESIGN' });
      await reviews.submitForReview(...as, taskId);
      await designs.rejectVersion(...actor('owner'), taskId, made.id, v1.id, 'Again');
      await revise('manager', taskId, { deliverableId: made.id, assigneeId: ids.colleague });
      const { reassignWorkAndDeleteUser } = await import('../services/deletion.service');
      await db.transaction((t) => reassignWorkAndDeleteUser(leaver, ids.owner, t));
      const told = await history('manager', taskId);
      expect(told.originalContributor.name).toBe('Leaver Test');
      expect(told.designs[0].versions[0].decisions[0].by.id).toBe(ids.owner);
    });
  });
});
