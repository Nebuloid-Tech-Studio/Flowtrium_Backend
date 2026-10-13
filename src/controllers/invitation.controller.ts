import { Request, Response, NextFunction } from 'express';
import * as invitationService from '../services/invitation.service';
import { InvitationError } from '../services/invitation.service';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';

function handleError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof InvitationError) {
    sendError(res, err.message, err.statusCode);
    return;
  }
  next(err);
}

export async function list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    sendSuccess(res, await invitationService.listPendingInvitations(req.user!.orgId, req.user!.role), 'Invitations retrieved');
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function roles(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const invitable = await invitationService.getInvitableRoles(req.user!);
    sendSuccess(res, { roles: invitable.map((role) => role.name) }, 'Roles retrieved');
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const invitation = await invitationService.createInvitation(req.user!, req.body.email, req.body.role);
    sendSuccess(res, invitation, `Invitation sent to ${invitation.email}`, 201);
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function resend(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await invitationService.resendInvitation(req.user!, req.params.id as string);
    sendSuccess(res, result, 'Invitation resent');
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function cancel(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await invitationService.cancelInvitation(req.user!, req.params.id as string);
    sendSuccess(res, result, 'Invitation cancelled');
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function getByToken(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    sendSuccess(res, await invitationService.getInvitationDetails(req.params.token as string), 'Invitation details');
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function accept(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { token, firstName, lastName, phoneNumber, password } = req.body;
    const tokens = await invitationService.acceptInvitation({ token, firstName, lastName, phoneNumber, password });
    sendSuccess(res, tokens, 'Welcome to Flowtrium!', 201);
  } catch (err) {
    handleError(err, res, next);
  }
}
