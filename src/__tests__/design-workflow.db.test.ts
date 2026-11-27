import 'reflect-metadata';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { Server } from 'http';
import { PassThrough, Readable } from 'stream';
import zlib from 'zlib';
import { Sequelize } from 'sequelize';
import { DeliverableApprovalState, ProjectStatus as ProjectStatusEnum, Role as AppRole, TaskType } from '../types';

// Opt-in: needs DESIGN_WORKFLOW_DB_TESTS=1 and a LOCAL PostgreSQL server. It creates and removes an isolated database
// and never touches an application database. Real services, routes and SQL run against it; files use local storage in
// a temporary directory. Synthetic data only.
const live = process.env.DESIGN_WORKFLOW_DB_TESTS === '1' ? describe : describe.skip;

jest.setTimeout(120_000);

type Who = 'owner' | 'manager' | 'employee' | 'colleague' | 'recipient' | 'outsider';

live('private design drafts, explicit submission and review rounds (PostgreSQL)', () => {
  const database = `design_workflow_${crypto.randomBytes(6).toString('hex')}`;
  const originalEnv = { ...process.env };
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowtrium-design-'));

  let admin: Sequelize;
  let db: Sequelize;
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
  };
  const actor = (who: Who) => [roleOf[who], ids[who], orgA] as const;

  async function newTask(assignee: Who | null = 'employee', title = 'Landing page'): Promise<string> {
    const task = await M.Task.create({
      organizationId: orgA,
      projectId,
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
    app.use('/api/projects', (await import('../routes/project.routes')).default);
    app.use('/api/users', (await import('../routes/user.routes')).default);
    app.use('/api/roles', (await import('../routes/role.routes')).default);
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
    if (created) await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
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

  // Last: it removes the earlier designs so that only its own are waiting for Drive.
  describe('with Google Drive connected', () => {
    const drive = {
      files: [] as Array<{ id: string; name: string; key: string | null; body: Buffer }>,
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
          return { data: { files: drive.files.filter((f) => f.key === key).map((f) => ({ id: f.id })) } };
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
          const found = drive.files.find((f) => f.id === fileId)!;
          return alt === 'media'
            ? { data: Readable.from([found.body]) }
            : { data: { mimeType: 'image/png', name: found.name } };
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
});
