import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import axios from 'axios';
import User from '../models/User';
import Agency from '../models/Agency';
import AuditLog from '../models/AuditLog';
import { generateAccessToken, generateRefreshToken, verifyRefreshToken } from '../utils/jwt';
import { sendSuccess, sendError } from '../utils/response';
import { toAuthUser, effectiveRoles } from '../utils/authUser';
import { normalizeRwPhone, rwPhoneLookupVariants } from '../utils/phone';
import { AuthRequest } from '../middlewares/auth';
import { sendEmail, buildSetupEmail, buildResetEmail } from '../services/EmailService';
import { env } from '../config/env';

export async function register(req: Request, res: Response) {
  try {
    const { username: inputUsername, password, name, phone, language } = req.body;
    const username = inputUsername || String(phone ?? '').replace(/\D/g, '');

    if (!password || !name || !phone) {
      return sendError(res, 'Password, name, and phone are required');
    }

    // Store one canonical spelling so duplicate checks and logins agree.
    const canonicalPhone = normalizeRwPhone(phone) || String(phone).trim();

    const phoneVariants = rwPhoneLookupVariants(canonicalPhone);

    const existing = await User.findOne({
      $or: [
        { username: username.toLowerCase() },
        ...(phoneVariants.length ? [{ phone: { $in: phoneVariants } }] : [{ phone: canonicalPhone }]),
      ],
    });
    if (existing) {
      return sendError(res, 'Username or phone already registered');
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    const user = await User.create({
      username: username.toLowerCase(),
      password: hashedPassword,
      name,
      phone: canonicalPhone,
      role: 'user',
      language: language || 'en',
    });

    const payload = { userId: user._id.toString(), role: user.role, email: user.email || '' };
    const accessToken = generateAccessToken(payload);
    const refreshToken = generateRefreshToken(payload);

    user.refreshToken = refreshToken;
    await user.save();

    return sendSuccess(res, {
      user: toAuthUser(user),
      accessToken,
      refreshToken,
    }, 'Account created successfully', 201);
  } catch (error: any) {
    return sendError(res, 'Registration failed', 500);
  }
}

export async function googleAuth(req: Request, res: Response) {
  try {
    const credential = req.body?.credential;
    const googleAccessToken = req.body?.accessToken ? String(req.body.accessToken).trim() : '';

    if (!credential && !googleAccessToken) return sendError(res, 'Google credential is required');

    if (!env.googleClientId) return sendError(res, 'Google Sign-In is not configured on the server', 500);

    let email = '';
    let name: string | undefined;

    if (googleAccessToken) {
      // Popup OAuth flow: the client hands us a Google access token. Resolve the
      // identity via the userinfo endpoint. The token is opaque, short-lived and
      // issued only to the signed-in Google account, so it can't be forged.
      try {
        const { data: info } = await axios.get('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${googleAccessToken}` },
        });
        if (!info?.email) return sendError(res, 'Invalid Google token');
        email = info.email;
        name = info.name;
      } catch (verifyError: any) {
        console.error('[GoogleAuth] Access token verification failed:', verifyError?.message);
        return sendError(res, 'Google token verification failed. Please try again.', 400);
      }
    } else {
      // Legacy id_token (credential) path — kept for the mobile app and any
      // existing clients still posting a JWT credential.
      const token = credential.toString().replace(/\s+/g, '').trim();

      // Validate token format before verification
      const parts = token.split('.');
      if (parts.length !== 3) {
        console.error(`[GoogleAuth] Invalid token format: ${parts.length} segments, token length: ${token.length}`);
        console.error(`[GoogleAuth] Token preview: ${token.substring(0, 100)}...`);
        return sendError(res, 'Invalid Google token format', 400);
      }

      // Check if token appears truncated (signature segment should be present)
      if (parts[2].length < 10) {
        console.error(`[GoogleAuth] Token signature segment too short: ${parts[2].length} chars`);
        return sendError(res, 'Invalid Google token - appears truncated', 400);
      }

      const client = new OAuth2Client(env.googleClientId);
      let ticket;
      try {
        ticket = await client.verifyIdToken({
          idToken: token,
          audience: env.googleClientId,
        });
      } catch (verifyError: any) {
        console.error('[GoogleAuth] Token verification failed:', verifyError.message);
        console.error('[GoogleAuth] Token length:', token.length);
        return sendError(res, 'Google token verification failed. Please try again.', 400);
      }

      const payload = ticket.getPayload();
      if (!payload || !payload.email) return sendError(res, 'Invalid Google token');

      email = payload.email;
      name = payload.name;
    }

    let user = await User.findOne({ email: email.toLowerCase() });

    if (!user) {
      const randomPassword = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12);
      const baseUsername = email.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
      let username = baseUsername;
      let counter = 1;
      while (await User.findOne({ username })) {
        username = `${baseUsername}${counter}`;
        counter++;
      }

      user = await User.create({
        email: email.toLowerCase(),
        username,
        password: randomPassword,
        name: name || email.split('@')[0],
        phone: '',
        role: 'user',
        isActive: true,
        language: 'en',
      });
    }

    const tokenPayload = { userId: user._id.toString(), role: user.role, email: user.email || '' };
    const accessToken = generateAccessToken(tokenPayload);
    const refreshTokenVal = generateRefreshToken(tokenPayload);

    user.refreshToken = refreshTokenVal;
    await user.save();

    let agency = null;
    if (user.agency) {
      agency = await Agency.findById(user.agency).select('name email phone');
    }

    return sendSuccess(res, {
      user: { ...toAuthUser(user), agency, loyaltyPoints: user.loyaltyPoints, freeTickets: user.freeTickets, bookingCount: user.bookingCount },
      accessToken,
      refreshToken: refreshTokenVal,
      needsProfile: !user.phone,
    }, 'Google sign-in successful');
  } catch (error: any) {
    return sendError(res, error.message || 'Google authentication failed', 500);
  }
}

export async function completeProfile(req: AuthRequest, res: Response) {
  try {
    const { phone } = req.body;
    if (!phone) return sendError(res, 'Phone number is required');

    const normalizedPhone = phone.replace(/^0+/, '').replace(/\D/g, '');
    if (normalizedPhone.length < 9) return sendError(res, 'Invalid phone number');

    const user = await User.findById(req.user?.userId);
    if (!user) return sendError(res, 'User not found', 404);

    const variants = rwPhoneLookupVariants(normalizedPhone);
    const existingPhone = await User.findOne({
      _id: { $ne: user._id },
      ...(variants.length ? { phone: { $in: variants } } : { phone: normalizedPhone }),
    });
    if (existingPhone) {
      return sendError(res, 'This phone number is already registered');
    }

    user.phone = normalizeRwPhone(normalizedPhone) || normalizedPhone;
    user.role = 'user';
    await user.save();

    const tokenPayload = { userId: user._id.toString(), role: user.role, email: user.email || '' };
    const accessToken = generateAccessToken(tokenPayload);
    const refreshTokenVal = generateRefreshToken(tokenPayload);
    user.refreshToken = refreshTokenVal;
    await user.save();

    let agency = null;
    if (user.agency) {
      agency = await Agency.findById(user.agency).select('name email phone');
    }

    return sendSuccess(res, {
      user: { ...toAuthUser(user), agency, loyaltyPoints: user.loyaltyPoints, freeTickets: user.freeTickets, bookingCount: user.bookingCount },
      accessToken,
      refreshToken: refreshTokenVal,
    }, 'Profile completed successfully');
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to complete profile', 500);
  }
}

export async function createUserWithInvite(req: AuthRequest, res: Response) {
  try {
    const { name, email, phone, role, agencyId } = req.body;

    if (!name || !email || !role) {
      return sendError(res, 'Name, email, and role are required');
    }

    const INVITABLE_ROLES = ['system_admin', 'agency_admin', 'agent', 'pickup_agent', 'promoter', 'user'];
    if (!INVITABLE_ROLES.includes(role)) {
      return sendError(res, `Role must be one of: ${INVITABLE_ROLES.join(', ')}`);
    }

    const existing = await User.findOne({ email: email.toLowerCase() });
    if (existing) {
      return sendError(res, 'A user with this email already exists');
    }

    const setupToken = crypto.randomBytes(32).toString('hex');
    const setupTokenExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    const tempUsername = `pending_${crypto.randomBytes(4).toString('hex')}`;
    const tempPassword = await bcrypt.hash(crypto.randomBytes(16).toString('hex'), 12);

    // Agents are a distinct case: they can be platform-independent (no agency,
    // routes assigned later) or bound to one agency. An agency admin can only
    // create agents inside their own agency. System admins and normal users are
    // always agency-less; 'promoter' is agency-less by design.
    let agency: string | undefined;
    if (role === 'agent') {
      agency = req.user?.role === 'agency_admin' ? req.user.agency : (agencyId || undefined);
    } else if (role === 'agency_admin' || role === 'pickup_agent') {
      agency = agencyId || req.user?.agency;
      if (req.user?.role === 'system_admin' && !agency) {
        return sendError(res, 'An agency is required for this role');
      }
    }

    const user = await User.create({
      name,
      email: email.toLowerCase(),
      phone: phone || '',
      username: tempUsername,
      password: tempPassword,
      role,
      isActive: false,
      setupToken,
      setupTokenExpires,
      agency,
    });

    const setupUrl = `${env.frontendUrl}/set-password?token=${setupToken}`;
    const emailSent = await sendEmail(email, 'Set up your Katisha account', buildSetupEmail(name, setupUrl));

    return sendSuccess(res, {
      user: { id: user._id, name: user.name, email: user.email, role: user.role, roles: effectiveRoles(user), agency: agency || null },
      setupUrl,
      setupToken,
      emailSent,
      message: emailSent
        ? 'Account created and setup email sent.'
        : 'Account created, but the setup email could not be sent. Use the setup link below or resend it later.',
    }, emailSent ? 'Account created' : 'Account created — email delivery failed', 201);
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to create user', 500);
  }
}

/** Regenerates an account-setup link and emails it again (admin only). */
export async function resendSetupEmail(req: AuthRequest, res: Response) {
  try {
    const userId = req.body?.userId || req.params?.id;
    if (!userId) return sendError(res, 'userId is required');

    const user = await User.findById(userId);
    if (!user) return sendError(res, 'User not found', 404);
    if (user.isActive) return sendError(res, 'This account has already been set up');

    if (req.user?.role === 'agency_admin' && user.agency?.toString() !== req.user.agency?.toString()) {
      return sendError(res, 'Forbidden', 403);
    }

    const setupToken = crypto.randomBytes(32).toString('hex');
    user.setupToken = setupToken;
    user.setupTokenExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await user.save();

    const setupUrl = `${env.frontendUrl}/set-password?token=${setupToken}`;
    const emailSent = await sendEmail(
      user.email || '',
      'Set up your Katisha account',
      buildSetupEmail(user.name, setupUrl),
    );

    return sendSuccess(
      res,
      { emailSent, setupUrl, setupToken },
      emailSent ? 'Setup email resent.' : 'Email delivery failed. You can copy the setup link below.',
    );
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to resend setup email', 500);
  }
}

export async function verifySetupToken(req: Request, res: Response) {
  try {
    const { token } = req.query;
    if (!token) return sendError(res, 'Token is required');

    const user = await User.findOne({
      setupToken: token as string,
      setupTokenExpires: { $gt: new Date() },
    });

    if (!user) return sendError(res, 'Invalid or expired setup token');

    return sendSuccess(res, {
      valid: true,
      name: user.name,
      email: user.email,
    }, 'Token is valid');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function setupAccount(req: Request, res: Response) {
  try {
    const { token, username, phone, password } = req.body;

    if (!token || !username || !password) {
      return sendError(res, 'Token, username, and password are required');
    }

    const user = await User.findOne({
      setupToken: token,
      setupTokenExpires: { $gt: new Date() },
    });

    if (!user) {
      return sendError(res, 'Invalid or expired setup token');
    }

    const existing = await User.findOne({ username: username.toLowerCase() });
    if (existing && existing._id.toString() !== user._id.toString()) {
      return sendError(res, 'Username already taken');
    }

    user.username = username.toLowerCase();
    user.password = await bcrypt.hash(password, 12);
    if (phone) user.phone = phone;
    user.isActive = true;
    user.setupToken = undefined;
    user.setupTokenExpires = undefined;
    await user.save();

    const payload = { userId: user._id.toString(), role: user.role, email: user.email || '' };
    const accessToken = generateAccessToken(payload);
    const refreshTokenVal = generateRefreshToken(payload);

    user.refreshToken = refreshTokenVal;
    await user.save();

    return sendSuccess(res, {
      user: toAuthUser(user),
      accessToken,
      refreshToken: refreshTokenVal,
    }, 'Account setup complete', 201);
  } catch (error: any) {
    return sendError(res, error.message || 'Account setup failed', 500);
  }
}

export async function login(req: Request, res: Response) {
  try {
    const { identifier, password } = req.body;

    if (!identifier || !password) {
      return sendError(res, 'Phone and password are required');
    }

    // Sign-in accepts any spelling of the number (`788000007`, `0788000007`,
    // `250788000007`, `+250 788 000 007`), so match every stored form.
    const phoneVariants = rwPhoneLookupVariants(identifier);
    const trimmed = String(identifier).trim();

    const user = await User.findOne({
      isActive: true,
      $or: [
        ...(phoneVariants.length ? [{ phone: { $in: phoneVariants } }] : []),
        { username: trimmed.toLowerCase() },
        { email: trimmed.toLowerCase() },
      ],
    });
    if (!user) {
      return sendError(res, 'Invalid credentials');
    }

    // Check if account is locked due to too many failed attempts
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const minutesLeft = Math.ceil((user.lockedUntil.getTime() - Date.now()) / (1000 * 60));
      return sendError(res, `Account is temporarily locked. Try again in ${minutesLeft} minutes.`, 423);
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      // Increment failed login attempts
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      
      // Lock account after 5 failed attempts for 15 minutes
      if (user.failedLoginAttempts >= 5) {
        user.lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
        user.failedLoginAttempts = 0;
      }
      await user.save();
      
      return sendError(res, 'Invalid credentials');
    }

    // Reset failed attempts on successful login
    if (user.failedLoginAttempts > 0) {
      user.failedLoginAttempts = 0;
      user.lockedUntil = undefined;
      await user.save();
    }

    const payload = { userId: user._id.toString(), role: user.role, email: user.email || '' };
    const accessToken = generateAccessToken(payload);
    const refreshTokenVal = generateRefreshToken(payload);

    user.refreshToken = refreshTokenVal;
    await user.save();

    let agency = null;
    if (user.agency) {
      agency = await Agency.findById(user.agency).select('name email phone');
    }

    return sendSuccess(res, {
      user: { ...toAuthUser(user), agency, loyaltyPoints: user.loyaltyPoints, freeTickets: user.freeTickets, bookingCount: user.bookingCount },
      accessToken,
      refreshToken: refreshTokenVal,
    }, 'Login successful');
  } catch (error: any) {
    return sendError(res, 'Login failed', 500);
  }
}

export async function refreshToken(req: Request, res: Response) {
  try {
    const { refreshToken: token } = req.body;
    if (!token) {
      return sendError(res, 'Refresh token is required');
    }

    const decoded = verifyRefreshToken(token);
    const user = await User.findById(decoded.userId);
    if (!user || user.refreshToken !== token) {
      return sendError(res, 'Invalid refresh token', 401);
    }

    const payload = { userId: user._id.toString(), role: user.role, email: user.email };
    const newAccessToken = generateAccessToken(payload);
    const newRefreshToken = generateRefreshToken(payload);

    user.refreshToken = newRefreshToken;
    await user.save();

    return sendSuccess(res, { accessToken: newAccessToken, refreshToken: newRefreshToken });
  } catch (error: any) {
    return sendError(res, 'Invalid refresh token', 401);
  }
}

export async function getProfile(req: AuthRequest, res: Response) {
  try {
    const user = await User.findById(req.user?.userId).select('-password -refreshToken -resetPasswordToken -resetPasswordExpires');
    if (!user) {
      return sendError(res, 'User not found', 404);
    }
    return sendSuccess(res, { user });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getRewards(req: AuthRequest, res: Response) {
  try {
    const user = await User.findById(req.user?.userId).select('loyaltyPoints freeTickets bookingCount');
    if (!user) return sendError(res, 'User not found', 404);
    return sendSuccess(res, { loyaltyPoints: user.loyaltyPoints, freeTickets: user.freeTickets, bookingCount: user.bookingCount });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function updateProfile(req: AuthRequest, res: Response) {
  try {
    const { name, email, phone, language } = req.body;
    const updateData: any = {};
    if (name !== undefined) updateData.name = name;
    if (email !== undefined) {
      const existing = await User.findOne({ email: email.toLowerCase(), _id: { $ne: req.user?.userId } });
      if (existing) return sendError(res, 'Email already in use');
      updateData.email = email.toLowerCase();
    }
    if (phone !== undefined) updateData.phone = phone;
    if (language !== undefined) updateData.language = language;

    if (Object.keys(updateData).length === 0) return sendError(res, 'No fields to update');

    const user = await User.findByIdAndUpdate(req.user?.userId, updateData, { new: true }).select('-password -refreshToken');
    if (!user) {
      return sendError(res, 'User not found', 404);
    }
    return sendSuccess(res, { user }, 'Profile updated');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * PATCH /auth/change-password
 *
 * Requires the current password so a stolen session token alone cannot lock the
 * real owner out. On success the refresh token is rotated, which invalidates any
 * session that is already in flight elsewhere, and returns a fresh access token
 * so the caller stays signed in without a re-login.
 */
export async function changePassword(req: AuthRequest, res: Response) {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body || {};

    if (!currentPassword || !newPassword) {
      return sendError(res, 'Your current password and a new password are required');
    }
    if (String(newPassword).length < 8) {
      return sendError(res, 'New password must be at least 8 characters');
    }
    if (String(newPassword).length > 128) {
      return sendError(res, 'New password must be at most 128 characters');
    }
    if (confirmPassword !== undefined && confirmPassword !== newPassword) {
      return sendError(res, 'The two new passwords do not match');
    }
    if (currentPassword === newPassword) {
      return sendError(res, 'Your new password must be different from the current one');
    }

    const user = await User.findById(req.user?.userId);
    if (!user) return sendError(res, 'Account not found', 404);
    if (!user.isActive) return sendError(res, 'This account has been deactivated', 403);

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) {
      return sendError(res, 'Your current password is incorrect', 401);
    }

    user.password = await bcrypt.hash(String(newPassword), 12);
    // Floored to the second so the access token minted below is not treated as
    // stale by `authenticate` on its very first request.
    user.passwordChangedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    // Clear the failed-attempt lock state so a legitimately signed-in user is
    // not left locked out by earlier typos.
    user.failedLoginAttempts = 0;
    user.lockedUntil = undefined;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;

    const payload = { userId: user._id.toString(), role: user.role, email: user.email || '' };
    const accessToken = generateAccessToken(payload);
    // Rotating the refresh token logs out every other session for this account.
    user.refreshToken = generateRefreshToken(payload);
    await user.save();

    await AuditLog.create({
      action: 'auth.password_changed',
      entityType: 'User',
      entityId: user._id,
      actor: user._id,
      subject: user.username,
      ip: req.ip,
    }).catch(() => {});

    return sendSuccess(
      res,
      { accessToken, refreshToken: user.refreshToken },
      'Password changed successfully'
    );
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to change password', 500);
  }
}

export async function forgotPassword(req: Request, res: Response) {
  try {
    const { email } = req.body;
    if (!email) {
      return sendError(res, 'Email is required');
    }

    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user) {
      return sendSuccess(res, null, 'If the email exists, a reset code has been sent');
    }

    const resetCode = crypto.randomInt(0, 1000000).toString().padStart(6, '0');
    user.resetPasswordToken = resetCode;
    user.resetPasswordExpires = new Date(Date.now() + 15 * 60 * 1000);
    await user.save();

    const sent = await sendEmail(email, 'Your Katisha password reset code', buildResetEmail(user.name, resetCode));
    if (!sent) {
      if (env.nodeEnv === 'production') {
        // Never leave a live reset code behind when its email could not be sent.
        user.resetPasswordToken = undefined;
        user.resetPasswordExpires = undefined;
        await user.save();
        return sendError(res, 'Could not send the reset email right now. Please try again later.', 502);
      }
      // Local development convenience (SMTP not configured / rejected): keep the
      // code valid and print it in the API console instead of emailing it.
      console.warn(`[auth] Reset email could not be sent. Development code for ${email}: ${resetCode}`);
      return sendSuccess(res, { email, devCodeLogged: true }, 'If the email exists, a reset code has been sent');
    }

    return sendSuccess(res, { email }, 'If the email exists, a reset code has been sent');
  } catch (error: any) {
    return sendError(res, 'Failed to process request', 500);
  }
}

export async function verifyCode(req: Request, res: Response) {
  try {
    const { email, code } = req.body;
    if (!email || !code) {
      return sendError(res, 'Email and code are required');
    }

    const user = await User.findOne({
      email: email.toLowerCase(),
      resetPasswordToken: code,
      resetPasswordExpires: { $gt: new Date() },
    });

    if (!user) {
      return sendError(res, 'Invalid or expired reset code');
    }

    return sendSuccess(res, { resetToken: code, email: user.email }, 'Code verified');
  } catch (error: any) {
    return sendError(res, 'Failed to verify code', 500);
  }
}

export async function resetPassword(req: Request, res: Response) {
  try {
    const { email, code, password } = req.body;
    if (!email || !code || !password) {
      return sendError(res, 'Email, code, and new password are required');
    }

    const user = await User.findOne({
      email: email.toLowerCase(),
      resetPasswordToken: code,
      resetPasswordExpires: { $gt: new Date() },
    });

    if (!user) {
      return sendError(res, 'Invalid or expired reset code');
    }

    user.password = await bcrypt.hash(password, 12);
    // A reset is usually a response to a compromised account, so it must end
    // existing sessions too — not just the refresh token.
    user.passwordChangedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    await user.save();

    return sendSuccess(res, null, 'Password reset successful');
  } catch (error: any) {
    return sendError(res, 'Failed to reset password', 500);
  }
}

/**
 * Registers (or refreshes) the FCM token for the current device. Called after
 * login and whenever Firebase rotates the token.
 */
export async function registerDeviceToken(req: AuthRequest, res: Response) {
  try {
    const token = String(req.body?.token ?? '').trim();
    const platform = ['android', 'ios', 'web'].includes(req.body?.platform)
      ? (req.body.platform as 'android' | 'ios' | 'web')
      : 'android';

    if (!token) return sendError(res, 'Device token is required');
    if (token.length > 4096) return sendError(res, 'Invalid device token');

    const user = await User.findById(req.user!.userId);
    if (!user) return sendError(res, 'User not found', 404);

    // A phone that signs into another account must stop receiving the previous
    // account's pushes, so silently detach this token from every other user.
    await User.updateMany(
      { _id: { $ne: user._id }, 'deviceTokens.token': token },
      { $pull: { deviceTokens: { token } } },
    );

    // A token identifies one install, so remove it from this account first and
    // keep only the most recent devices. Without the cap a client that keeps
    // requesting tokens could grow the document without bound.
    const existing = (user.deviceTokens || []).filter((entry) => entry.token !== token);
    existing.push({ token, platform, updatedAt: new Date() });
    user.deviceTokens = existing.slice(-10) as any;
    await user.save();

    return sendSuccess(res, { registered: true }, 'Device registered for push notifications');
  } catch (error: any) {
    return sendError(res, 'Could not register device', 500);
  }
}

/** Removes a device token, e.g. on logout so the phone stops receiving pushes. */
export async function unregisterDeviceToken(req: AuthRequest, res: Response) {
  try {
    const token = String(req.body?.token ?? '').trim();
    if (!token) return sendError(res, 'Device token is required');

    await User.updateOne(
      { _id: req.user!.userId },
      { $pull: { deviceTokens: { token } } },
    );

    return sendSuccess(res, null, 'Device unregistered');
  } catch (error: any) {
    return sendError(res, 'Could not unregister device', 500);
  }
}
