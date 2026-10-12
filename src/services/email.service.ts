import nodemailer from 'nodemailer';
import { Resend } from 'resend';

const resendKey = process.env.RESEND_API_KEY && process.env.RESEND_API_KEY !== 'none' ? process.env.RESEND_API_KEY : null;
const resend = resendKey ? new Resend(resendKey) : null;

// Created whenever SMTP credentials exist so it can act as the fallback when Resend fails.
const nodemailerTransporter = process.env.SMTP_USER ? nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: Number(process.env.SMTP_PORT) || 587,
  secure: process.env.SMTP_SECURE === 'true',
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASSWORD,
  },
}) : null;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function sendPasswordSetupEmail(
  email: string,
  firstName: string,
  resetToken: string,
  userId: number,
): Promise<void> {
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const passwordSetupLink = `${frontendUrl}/auth/set-password?token=${resetToken}&userId=${userId}`;

  const htmlContent = `
    <h2>Welcome to Flowtrium, ${escapeHtml(firstName)}!</h2>
    <p>Your access request has been approved. Please set your password to activate your account.</p>
    <p>
      <a href="${passwordSetupLink}" style="display: inline-block; padding: 10px 20px; background: #667eea; color: white; text-decoration: none; border-radius: 4px;">
        Set Your Password
      </a>
    </p>
    <p>Or copy this link: ${passwordSetupLink}</p>
    <p style="color: #999; font-size: 12px;">This link expires in 24 hours.</p>
  `;

  // Try Resend first if available
  if (resend) {
    try {
      await resend.emails.send({
        from: process.env.RESEND_FROM || 'noreply@flowtrium.com',
        to: email,
        subject: 'Flowtrium - Set Your Password',
        html: htmlContent,
      });
      return;
    } catch (err) {
      console.error('Resend failed, falling back to Nodemailer:', err);
    }
  }

  // Fallback to Nodemailer
  if (nodemailerTransporter) {
    await nodemailerTransporter.sendMail({
      from: process.env.SMTP_FROM || 'noreply@flowtrium.com',
      to: email,
      subject: 'Flowtrium - Set Your Password',
      html: htmlContent,
    });
    return;
  }

  throw new Error('No email service configured (Resend API key or SMTP credentials required)');
}

export async function sendApprovalNotificationEmail(
  email: string,
  firstName: string,
  role: string,
): Promise<void> {
  const htmlContent = `
    <h2>Access Request Approved!</h2>
    <p>Hi ${escapeHtml(firstName)},</p>
    <p>Your access request for the <strong>${escapeHtml(role)}</strong> role has been approved.</p>
    <p>Check your email for the password setup link to activate your account.</p>
  `;

  if (resend) {
    try {
      await resend.emails.send({
        from: process.env.RESEND_FROM || 'noreply@flowtrium.com',
        to: email,
        subject: 'Flowtrium - Access Approved',
        html: htmlContent,
      });
      return;
    } catch (err) {
      console.error('Resend failed, falling back to Nodemailer:', err);
    }
  }

  if (nodemailerTransporter) {
    await nodemailerTransporter.sendMail({
      from: process.env.SMTP_FROM || 'noreply@flowtrium.com',
      to: email,
      subject: 'Flowtrium - Access Approved',
      html: htmlContent,
    });
    return;
  }

  throw new Error('No email service configured');
}

export async function sendRejectionEmail(
  email: string,
  firstName: string,
  rejectionReason: string,
): Promise<void> {
  const htmlContent = `
    <h2>Access Request Decision</h2>
    <p>Hi ${escapeHtml(firstName)},</p>
    <p>Unfortunately, your access request has been rejected.</p>
    <p><strong>Reason:</strong> ${escapeHtml(rejectionReason)}</p>
    <p>Please contact support if you have any questions.</p>
  `;

  if (resend) {
    try {
      await resend.emails.send({
        from: process.env.RESEND_FROM || 'noreply@flowtrium.com',
        to: email,
        subject: 'Flowtrium - Access Request Decision',
        html: htmlContent,
      });
      return;
    } catch (err) {
      console.error('Resend failed, falling back to Nodemailer:', err);
    }
  }

  if (nodemailerTransporter) {
    await nodemailerTransporter.sendMail({
      from: process.env.SMTP_FROM || 'noreply@flowtrium.com',
      to: email,
      subject: 'Flowtrium - Access Request Decision',
      html: htmlContent,
    });
    return;
  }

  throw new Error('No email service configured');
}

export async function sendAccessRequestNotificationToAdmin(
  firstName: string,
  lastName: string,
  email: string,
  phoneNumber: string,
  requestedRole: string,
  companyName?: string,
): Promise<void> {
  const adminEmail = process.env.ADMIN_EMAIL || 'nebuloidbusinessteam@gmail.com';
  const htmlContent = `
    <h2>New Access Request</h2>
    <p>A new access request has been submitted for your review.</p>
    <ul>
      <li><strong>Name:</strong> ${escapeHtml(firstName)} ${escapeHtml(lastName)}</li>
      <li><strong>Email:</strong> ${escapeHtml(email)}</li>
      <li><strong>Phone:</strong> ${escapeHtml(phoneNumber)}</li>
      <li><strong>Requested Role:</strong> ${escapeHtml(requestedRole)}</li>
      ${companyName ? `<li><strong>Company:</strong> ${escapeHtml(companyName)}</li>` : ''}
    </ul>
    <p>Please log in to the admin dashboard to review and approve or reject this request.</p>
    <p><a href="${process.env.FRONTEND_URL || 'http://localhost:3000'}/super-admin" style="display: inline-block; padding: 10px 20px; background: #667eea; color: white; text-decoration: none; border-radius: 4px;">View in Admin Dashboard</a></p>
  `;

  if (resend) {
    try {
      await resend.emails.send({
        from: process.env.RESEND_FROM || 'noreply@flowtrium.com',
        to: adminEmail,
        subject: `Flowtrium - New Access Request: ${firstName} ${lastName}`,
        html: htmlContent,
      });
      return;
    } catch (err) {
      console.error('Resend failed, falling back to Nodemailer:', err);
    }
  }

  if (nodemailerTransporter) {
    await nodemailerTransporter.sendMail({
      from: process.env.SMTP_FROM || 'noreply@flowtrium.com',
      to: adminEmail,
      subject: `Flowtrium - New Access Request: ${firstName} ${lastName}`,
      html: htmlContent,
    });
    return;
  }

  throw new Error('No email service configured');
}

export async function sendPasswordResetEmail(
  email: string,
  firstName: string,
  resetToken: string,
  userId: number,
): Promise<void> {
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const resetLink = `${frontendUrl}/auth/set-password?token=${resetToken}&userId=${userId}`;

  const htmlContent = `
    <h2>Reset your Flowtrium password</h2>
    <p>Hi ${escapeHtml(firstName)},</p>
    <p>A password reset was requested for your account. Click below to choose a new password.</p>
    <p>
      <a href="${resetLink}" style="display: inline-block; padding: 10px 20px; background: #667eea; color: white; text-decoration: none; border-radius: 4px;">
        Reset Password
      </a>
    </p>
    <p>Or copy this link: ${resetLink}</p>
    <p style="color: #999; font-size: 12px;">This link expires in 24 hours. If you did not expect this email, you can ignore it — your current password still works.</p>
  `;

  if (resend) {
    try {
      await resend.emails.send({
        from: process.env.RESEND_FROM || 'noreply@flowtrium.com',
        to: email,
        subject: 'Flowtrium - Reset Your Password',
        html: htmlContent,
      });
      return;
    } catch (err) {
      console.error('Resend failed, falling back to Nodemailer:', err);
    }
  }

  if (nodemailerTransporter) {
    await nodemailerTransporter.sendMail({
      from: process.env.SMTP_FROM || 'noreply@flowtrium.com',
      to: email,
      subject: 'Flowtrium - Reset Your Password',
      html: htmlContent,
    });
    return;
  }

  throw new Error('No email service configured');
}


async function deliverEmail(to: string, subject: string, html: string): Promise<void> {
  if (resend) {
    try {
      await resend.emails.send({ from: process.env.RESEND_FROM || 'noreply@flowtrium.com', to, subject, html });
      return;
    } catch (err) {
      console.error('Resend failed, falling back to Nodemailer:', err);
    }
  }

  if (nodemailerTransporter) {
    await nodemailerTransporter.sendMail({ from: process.env.SMTP_FROM || 'noreply@flowtrium.com', to, subject, html });
    return;
  }

  throw new Error('No email service configured');
}

export async function sendInvitationEmail(
  email: string,
  organizationName: string,
  roleName: string,
  inviterName: string,
  token: string,
): Promise<void> {
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const inviteLink = `${frontendUrl}/auth/accept-invite?token=${token}`;

  const htmlContent = `
    <h2>You're invited to join ${escapeHtml(organizationName)} on Flowtrium</h2>
    <p>${escapeHtml(inviterName)} has invited you to join <strong>${escapeHtml(organizationName)}</strong> as a <strong>${escapeHtml(roleName)}</strong>.</p>
    <p>
      <a href="${inviteLink}" style="display: inline-block; padding: 10px 20px; background: #667eea; color: white; text-decoration: none; border-radius: 4px;">
        Accept Invitation
      </a>
    </p>
    <p>Or copy this link: ${inviteLink}</p>
    <p style="color: #999; font-size: 12px;">This invitation expires in 7 days. If you were not expecting it, you can ignore this email.</p>
  `;

  await deliverEmail(email, `You're invited to join ${organizationName} on Flowtrium`, htmlContent);
}
