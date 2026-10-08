import { Request, Response, NextFunction } from 'express';
import * as accessRequestService from '../services/access-request.service';
import { AccessRequestError } from '../services/access-request.service';
import * as authService from '../services/auth.service';
import * as emailService from '../services/email.service';
import { AuthRequest } from '../types';
import { sendSuccess, sendError } from '../utils/response';

function handleError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof AccessRequestError) {
    sendError(res, err.message, err.statusCode);
    return;
  }
  next(err);
}

export async function requestAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { firstName, lastName, phoneNumber, email, requestedRole, companyName } = req.body;

    const request = await accessRequestService.createAccessRequest(
      firstName,
      lastName,
      phoneNumber,
      email,
      requestedRole,
      companyName,
    );

    try {
      await emailService.sendAccessRequestNotificationToAdmin(
        firstName,
        lastName,
        email,
        phoneNumber,
        requestedRole,
        companyName,
      );
    } catch (emailErr) {
      console.error('Failed to send admin notification email:', emailErr);
    }

    sendSuccess(res, { id: request.id, status: request.status }, 'Access request submitted. Waiting for approval.', 201);
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function getAccessRequests(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { status } = req.query;
    const requests = await accessRequestService.getAccessRequests(status as string | undefined);
    sendSuccess(res, requests, 'Access requests retrieved');
  } catch (err) {
    next(err);
  }
}

export async function approveAccess(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const requestId = Number(req.params.requestId);
    const user = await accessRequestService.approveAccessRequest(requestId, req.user!.userId);
    const resetToken = await authService.generatePasswordResetToken(user.id);

    let emailSent = true;
    try {
      await emailService.sendPasswordSetupEmail(user.email, user.firstName, resetToken, user.id);
    } catch (emailErr) {
      emailSent = false;
      console.error('Failed to send password setup email:', emailErr);
    }

    sendSuccess(
      res,
      {
        user: { id: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName },
        emailSent,
      },
      emailSent
        ? 'Access approved. Password setup email sent.'
        : 'Access approved, but the password setup email could not be sent.',
      201,
    );
  } catch (err) {
    handleError(err, res, next);
  }
}

export async function rejectAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const requestId = Number(req.params.requestId);
    const { rejectionReason } = req.body;

    const request = await accessRequestService.rejectAccessRequest(requestId, rejectionReason);

    try {
      await emailService.sendRejectionEmail(request.email, request.firstName, rejectionReason);
    } catch (emailErr) {
      console.error('Failed to send rejection email:', emailErr);
    }

    sendSuccess(res, request, 'Access request rejected');
  } catch (err) {
    handleError(err, res, next);
  }
}
