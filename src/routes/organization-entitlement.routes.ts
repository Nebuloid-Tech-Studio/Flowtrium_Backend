import { Router } from 'express';
import * as controller from '../controllers/organization-entitlement.controller';
import { authenticate } from '../middlewares/auth.middleware';

// UNTESTED. Mounted at /api/organization in routes/index.ts, BEFORE the organization router, the same position the
// WorkZen routes use (the organization router authenticates every request). It needs the entitlement table and the
// registered model; without them it answers 503, which the frontend reads as "unavailable", never as "disabled".
export const organizationEntitlementRouter = Router();
organizationEntitlementRouter.get('/entitlements/WORKZEN', authenticate, controller.getWorkzenEntitlement);
