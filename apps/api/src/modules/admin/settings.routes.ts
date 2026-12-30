import { Router, type Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env';
import { audit } from '../../lib/audit';
import { decryptField, encryptField, verifyPassword } from '../../lib/crypto';
import { HttpError, badRequest } from '../../lib/errors';
import {
  getRazorpayCredentials,
  invalidatePaymentConfig,
  modeOf,
  verifyRazorpayCredentials,
  type StoredRazorpaySettings,
} from '../../lib/payments/config';
import {
  ADSENSE_PUBLISHER_ID,
  ADSENSE_SLOT_ID,
  GA_MEASUREMENT_ID,
  META_PIXEL_ID,
  getAdsenseSettings,
  getAnalyticsSettings,
  getMetaPixelSettings,
  invalidateSiteConfig,
  type StoredAdsenseSettings,
  type StoredAnalyticsSettings,
  type StoredMetaPixelSettings,
} from '../../lib/site-config';
import { sensitiveLimiter } from '../../middleware/rateLimit';
import { parse } from '../../middleware/validate';
import { SETTING_KEYS, Setting } from '../../models/Setting';
import { User } from '../../models/User';

export const adminSettingsRouter = Router();

const last4 = (value: string) => (value.length > 4 ? value.slice(-4) : '••••');

/**
 * Changing where payments go is high-risk, so every write re-checks the admin's password
 * (step-up authentication) on top of the admin session.
 */
async function confirmPassword(req: Request, password: string | undefined): Promise<void> {
  const user = await User.findById(req.auth!.user._id).select('+passwordHash');
  if (!password || !(await verifyPassword(password, user?.passwordHash))) {
    throw badRequest('Your password is incorrect', { currentPassword: ['Your password is incorrect'] });
  }
}

async function paymentSettingsDto() {
  const [creds, stored] = await Promise.all([getRazorpayCredentials(), Setting.findOne({ key: SETTING_KEYS.razorpay })]);
  const updatedBy = stored?.updatedBy ? await User.findById(stored.updatedBy).select('email') : null;
  return {
    mode: modeOf(creds?.keyId),
    source: creds?.source ?? 'none',
    keyId: creds?.keyId ?? null,
    keySecretLast4: creds ? last4(creds.keySecret) : null,
    webhookSecretSet: Boolean(creds?.webhookSecret),
    webhookUrl: `${env.APP_URL}/api/v1/webhooks/razorpay`,
    webhookEvents: ['payment.captured', 'order.paid', 'payment.failed', 'refund.created', 'refund.processed', 'refund.failed'],
    environmentConfigured: Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET),
    savedInDashboard: Boolean(stored),
    updatedAt: stored?.updatedAt?.toISOString() ?? null,
    updatedBy: updatedBy?.email ?? null,
  };
}

adminSettingsRouter.get('/payments', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ payments: await paymentSettingsDto() });
});

const KEY_ID = /^rzp_(test|live)_[A-Za-z0-9]{6,40}$/;

const saveBody = z.object({
  keyId: z.string().trim().regex(KEY_ID, 'Key ID looks like rzp_test_… or rzp_live_…'),
  /** Leave empty to keep the saved secret (only allowed when the Key ID is unchanged). */
  keySecret: z.string().trim().max(200).default(''),
  /** Leave empty to keep the saved webhook secret; send `clearWebhookSecret` to remove it. */
  webhookSecret: z.string().trim().max(200).default(''),
  clearWebhookSecret: z.boolean().default(false),
  currentPassword: z.string().max(128).optional(),
});

adminSettingsRouter.put('/payments', sensitiveLimiter, async (req, res) => {
  const input = parse(saveBody, req.body);
  await confirmPassword(req, input.currentPassword);

  const existing = (await Setting.findOne({ key: SETTING_KEYS.razorpay }))?.value as StoredRazorpaySettings | undefined;
  let keySecret = input.keySecret;
  if (!keySecret) {
    if (!existing || existing.keyId !== input.keyId) {
      throw badRequest('Enter the Key Secret for this Key ID', { keySecret: ['Enter the Key Secret for this Key ID'] });
    }
    keySecret = decryptField(existing.keySecretEnc);
  }

  // Never save keys Razorpay does not accept: a typo would silently break every checkout.
  const check = await verifyRazorpayCredentials(input.keyId, keySecret);
  if (!check.ok) {
    throw new HttpError(check.reason === 'rejected' ? 400 : 502, 'INVALID_CREDENTIALS', check.message, {
      keySecret: [check.message],
    });
  }

  const webhookSecretEnc = input.clearWebhookSecret
    ? null
    : input.webhookSecret
      ? encryptField(input.webhookSecret)
      : (existing?.webhookSecretEnc ?? null);
  const value: StoredRazorpaySettings = { keyId: input.keyId, keySecretEnc: encryptField(keySecret), webhookSecretEnc };

  await Setting.updateOne(
    { key: SETTING_KEYS.razorpay },
    { $set: { value, updatedBy: req.auth!.user._id } },
    { upsert: true },
  );
  invalidatePaymentConfig();
  await audit({
    action: 'settings.payments_updated',
    entityType: 'Setting',
    meta: {
      keyId: input.keyId,
      mode: modeOf(input.keyId),
      keyIdChanged: existing?.keyId !== input.keyId,
      keySecretChanged: Boolean(input.keySecret),
      webhookSecretChanged: Boolean(input.webhookSecret) || input.clearWebhookSecret,
    },
    req,
  });
  res.json({ payments: await paymentSettingsDto() });
});

/** Checks the currently effective keys against Razorpay without changing anything. */
adminSettingsRouter.post('/payments/test', sensitiveLimiter, async (_req, res) => {
  const creds = await getRazorpayCredentials();
  if (!creds) throw new HttpError(409, 'PAYMENTS_NOT_CONFIGURED', 'No Razorpay keys are configured yet');
  const check = await verifyRazorpayCredentials(creds.keyId, creds.keySecret);
  res.json({ ok: check.ok, message: check.ok ? `Connected to Razorpay (${modeOf(creds.keyId)} mode)` : check.message });
});

const removeBody = z.object({ currentPassword: z.string().max(128).optional() });

/** Removes keys saved in the dashboard; environment variables (if any) take effect again. */
adminSettingsRouter.delete('/payments', sensitiveLimiter, async (req, res) => {
  const { currentPassword } = parse(removeBody, req.body ?? {});
  await confirmPassword(req, currentPassword);
  await Setting.deleteOne({ key: SETTING_KEYS.razorpay });
  invalidatePaymentConfig();
  await audit({ action: 'settings.payments_removed', entityType: 'Setting', req });
  res.json({ payments: await paymentSettingsDto() });
});

// ─── Google Analytics ────────────────────────────────────────────────
// The Measurement ID is public (it ships in every page), so no password step-up is needed.

async function analyticsSettingsDto() {
  const [settings, stored] = await Promise.all([getAnalyticsSettings(), Setting.findOne({ key: SETTING_KEYS.analytics })]);
  const updatedBy = stored?.updatedBy ? await User.findById(stored.updatedBy).select('email') : null;
  return {
    ...settings,
    updatedAt: stored?.updatedAt?.toISOString() ?? null,
    updatedBy: updatedBy?.email ?? null,
  };
}

adminSettingsRouter.get('/analytics', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ analytics: await analyticsSettingsDto() });
});

const analyticsBody = z
  .object({
    measurementId: z
      .string()
      .trim()
      .toUpperCase()
      .refine((v) => v === '' || GA_MEASUREMENT_ID.test(v), 'Measurement ID looks like G-XXXXXXXXXX'),
    enabled: z.boolean(),
  })
  .refine((v) => !v.enabled || v.measurementId !== '', {
    path: ['measurementId'],
    message: 'Enter the Measurement ID to turn tracking on',
  });

adminSettingsRouter.put('/analytics', async (req, res) => {
  const input = parse(analyticsBody, req.body);
  const value: StoredAnalyticsSettings = { measurementId: input.measurementId || null, enabled: input.enabled };
  await Setting.updateOne(
    { key: SETTING_KEYS.analytics },
    { $set: { value, updatedBy: req.auth!.user._id } },
    { upsert: true },
  );
  invalidateSiteConfig();
  await audit({ action: 'settings.analytics_updated', entityType: 'Setting', meta: { ...value }, req });
  res.json({ analytics: await analyticsSettingsDto() });
});

// ─── Meta Pixel ──────────────────────────────────────────────────────
// Like the Measurement ID, the Pixel ID is public, so no password step-up is needed.

async function metaPixelSettingsDto() {
  const [settings, stored] = await Promise.all([getMetaPixelSettings(), Setting.findOne({ key: SETTING_KEYS.metaPixel })]);
  const updatedBy = stored?.updatedBy ? await User.findById(stored.updatedBy).select('email') : null;
  return {
    ...settings,
    updatedAt: stored?.updatedAt?.toISOString() ?? null,
    updatedBy: updatedBy?.email ?? null,
  };
}

adminSettingsRouter.get('/meta-pixel', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ metaPixel: await metaPixelSettingsDto() });
});

const metaPixelBody = z
  .object({
    pixelId: z
      .string()
      .trim()
      .refine((v) => v === '' || META_PIXEL_ID.test(v), 'The Pixel ID is a number of 10 to 20 digits'),
    enabled: z.boolean(),
  })
  .refine((v) => !v.enabled || v.pixelId !== '', {
    path: ['pixelId'],
    message: 'Enter the Pixel ID to turn tracking on',
  });

adminSettingsRouter.put('/meta-pixel', async (req, res) => {
  const input = parse(metaPixelBody, req.body);
  const value: StoredMetaPixelSettings = { pixelId: input.pixelId || null, enabled: input.enabled };
  await Setting.updateOne(
    { key: SETTING_KEYS.metaPixel },
    { $set: { value, updatedBy: req.auth!.user._id } },
    { upsert: true },
  );
  invalidateSiteConfig();
  await audit({ action: 'settings.meta_pixel_updated', entityType: 'Setting', meta: { ...value }, req });
  res.json({ metaPixel: await metaPixelSettingsDto() });
});

// ─── Google AdSense ──────────────────────────────────────────────────
// Both IDs are public in the page that shows the ad, so no password step-up is needed.

async function adsenseSettingsDto() {
  const [settings, stored] = await Promise.all([getAdsenseSettings(), Setting.findOne({ key: SETTING_KEYS.adsense })]);
  const updatedBy = stored?.updatedBy ? await User.findById(stored.updatedBy).select('email') : null;
  return {
    ...settings,
    updatedAt: stored?.updatedAt?.toISOString() ?? null,
    updatedBy: updatedBy?.email ?? null,
  };
}

adminSettingsRouter.get('/adsense', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ adsense: await adsenseSettingsDto() });
});

const adsenseBody = z
  .object({
    // AdSense shows the ID as "pub-…" in the account and as "ca-pub-…" in its code; both are accepted.
    publisherId: z
      .string()
      .trim()
      .toLowerCase()
      .transform((v) => (v.startsWith('pub-') ? `ca-${v}` : v))
      .refine((v) => v === '' || ADSENSE_PUBLISHER_ID.test(v), 'Publisher ID looks like pub- followed by 16 digits'),
    homeSlotId: z
      .string()
      .trim()
      .refine((v) => v === '' || ADSENSE_SLOT_ID.test(v), 'The ad slot is a number of about 10 digits'),
    enabled: z.boolean(),
  })
  .refine((v) => !v.enabled || v.publisherId !== '', {
    path: ['publisherId'],
    message: 'Enter the Publisher ID to turn AdSense on',
  });

adminSettingsRouter.put('/adsense', async (req, res) => {
  const input = parse(adsenseBody, req.body);
  const value: StoredAdsenseSettings = {
    publisherId: input.publisherId || null,
    homeSlotId: input.homeSlotId || null,
    enabled: input.enabled,
  };
  await Setting.updateOne(
    { key: SETTING_KEYS.adsense },
    { $set: { value, updatedBy: req.auth!.user._id } },
    { upsert: true },
  );
  invalidateSiteConfig();
  await audit({ action: 'settings.adsense_updated', entityType: 'Setting', meta: { ...value }, req });
  res.json({ adsense: await adsenseSettingsDto() });
});
