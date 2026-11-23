import { Router } from 'express';
import * as controller from '../controllers/upgrade-request.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { validate } from '../middlewares/validation.middleware';
import * as validation from '../validations/upgrade-request.validation';
import { Role } from '../types';

// UNTESTED and INACTIVE (Step 7). NOTHING MOUNTS THESE ROUTERS YET. Mounting them is an approved activation step:
//   - organizationUpgradeRouter: mount at /api/organization BEFORE the organization router, the same way the
//     WorkZen routes are mounted in routes/index.ts (the organization router authenticates every request).
//   - adminUpgradeRouter: mount under /api/admin.
// Both routers carry their own guards too, so mounting them is the only way they become reachable.

/** Tenant: any member may read the state; only the Owner may submit. */
export const organizationUpgradeRouter = Router();
organizationUpgradeRouter.get('/upgrade-requests/WORKZEN', authenticate, controller.getWorkzenRequest);
organizationUpgradeRouter.post(
  '/upgrade-requests/WORKZEN',
  authenticate,
  authorize(Role.OWNER),
  validation.tenantRequestValidation,
  validate,
  controller.createWorkzenRequest,
);

/** Super Admin only. */
export const adminUpgradeRouter = Router();
adminUpgradeRouter.use(authenticate, authorize(Role.SUPER_ADMIN));
adminUpgradeRouter.get('/upgrade-requests', validation.listUpgradeRequestsValidation, validate, controller.listRequests);
adminUpgradeRouter.get('/upgrade-requests/:id', validation.requestIdParam, validate, controller.getRequest);
adminUpgradeRouter.post(
  '/upgrade-requests/:id/approve',
  validation.approveUpgradeRequestValidation,
  validate,
  controller.approveRequest,
);
adminUpgradeRouter.post(
  '/upgrade-requests/:id/reject',
  validation.rejectUpgradeRequestValidation,
  validate,
  controller.rejectRequest,
);
