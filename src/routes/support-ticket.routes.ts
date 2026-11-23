import { Router } from 'express';
import * as controller from '../controllers/support-ticket.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/authorize.middleware';
import { Role } from '../types';

// UNTESTED and INACTIVE (Step 9). NOTHING MOUNTS THESE ROUTERS YET. Mount only after the migration and model
// registration are applied, and approval is given:
//   - supportTenantRouter: mount at /api/support.
//   - supportAdminRouter: mount at /api/admin (it carries its own authenticate and SUPER_ADMIN guard too).
// Tenant routes do not restrict by role at the route level: the service decides what each user may see, so an
// Owner sees the organization's tickets and everyone else sees only their own.

export const supportTenantRouter = Router();
supportTenantRouter.use(authenticate);
supportTenantRouter.get('/tickets', controller.listMine);
supportTenantRouter.post('/tickets', controller.createTicket);
supportTenantRouter.get('/tickets/:id', controller.getMine);
supportTenantRouter.post('/tickets/:id/messages', controller.replyMine);

export const supportAdminRouter = Router();
supportAdminRouter.use(authenticate, authorize(Role.SUPER_ADMIN));
supportAdminRouter.get('/support/tickets', controller.listAll);
supportAdminRouter.get('/support/tickets/:id', controller.getAny);
supportAdminRouter.post('/support/tickets/:id/messages', controller.replyAny);
supportAdminRouter.patch('/support/tickets/:id/status', controller.changeStatus);
