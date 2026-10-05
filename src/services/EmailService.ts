import nodemailer from 'nodemailer';
import { env } from '../config/env';

let transporter: nodemailer.Transporter | null = null;

function getTransporter() {
  if (transporter) return transporter;
  if (env.smtp.host && env.smtp.user && env.smtp.pass) {
    transporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.secure,
      auth: { user: env.smtp.user, pass: env.smtp.pass },
    });
    console.log('[Email] SMTP configured');
  } else {
    console.log('[Email] SMTP not configured — emails will be logged to console');
  }
  return transporter;
}

export async function sendEmail(to: string, subject: string, html: string) {
  const t = getTransporter();
  if (t) {
    try {
      await t.sendMail({ from: env.smtp.from || 'noreply@katisha.today', to, subject, html });
      console.log(`[Email] Sent to ${to}: ${subject}`);
      return true;
    } catch (err) {
      console.error(`[Email] Failed to send to ${to}:`, err);
      return false;
    }
  }
  console.log(`[Email] [STUB] To: ${to} | Subject: ${subject}`);
  console.log(`[Email] [STUB] Body: ${html.substring(0, 200)}...`);
  return true;
}

export function buildSetupEmail(name: string, setupUrl: string): string {
  return `
    <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
      <h2>Welcome to Katisha!</h2>
      <p>Hi ${name},</p>
      <p>An account has been created for you. Click the button below to set your username and password:</p>
      <a href="${setupUrl}" style="display: inline-block; padding: 12px 24px; background: #1D4ED8; color: white; text-decoration: none; border-radius: 6px; margin: 16px 0;">
        Set Up Account
      </a>
      <p style="color: #64748b; font-size: 13px;">This link expires in 7 days.</p>
    </div>
  `;
}

export function buildResetEmail(name: string, code: string): string {
  return `
    <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
      <h2>Password Reset</h2>
      <p>Hi ${name},</p>
      <p>Use the code below to reset your password:</p>
      <div style="font-size: 28px; font-weight: bold; letter-spacing: 6px; text-align: center; padding: 16px; background: #f1f5f9; border-radius: 6px; margin: 16px 0; user-select: all; -webkit-user-select: all;">
        ${code}
      </div>
      <div style="text-align: center; margin-bottom: 16px;">
        <button type="button" onclick="navigator.clipboard.writeText('${code}').then(function(){this.innerText='Copied!'}.bind(this))" style="padding: 10px 20px; background: #1D4ED8; color: white; border: none; border-radius: 6px; cursor: pointer; font-size: 14px;">
          Copy Code
        </button>
      </div>
      <p style="color: #64748b; font-size: 13px;">This code expires in 15 minutes.</p>
    </div>
  `;
}
