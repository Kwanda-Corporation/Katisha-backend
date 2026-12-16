import { Request, Response } from 'express';
import { AuthRequest } from '../middlewares/auth';
import { sendSuccess, sendError } from '../utils/response';
import {
  getAdminMatrix,
  getDestinationRequirements,
  getPublicOptions,
  lookupRequirements,
  resetOverride,
  upsertOverride,
} from '../services/TravelRequirementService';
import {
  generateDestinationRequirementsPdf,
  generateTravelRequirementsPdf,
} from '../utils/pdfTravelRequirements';

/** GET /api/travel-requirements/options — public picker data. */
export const getOptions = async (_req: Request, res: Response) => {
  try {
    return sendSuccess(res, getPublicOptions());
  } catch (error: any) {
    return sendError(res, error?.message || 'Failed to load travel requirement options', 500);
  }
};

/** GET /api/travel-requirements/lookup?nationality=KE&destination=ZM */
export const lookup = async (req: Request, res: Response) => {
  try {
    const nationality = String(req.query.nationality || req.query.nationalityCode || '').trim();
    const destination = String(req.query.destination || req.query.destinationCode || '').trim();
    if (!nationality || !destination) {
      return sendError(res, 'Nationality and destination are required', 400);
    }
    const result = await lookupRequirements(nationality, destination);
    if (!result.ok) return sendError(res, result.error, 400);
    return sendSuccess(res, result.data);
  } catch (error: any) {
    return sendError(res, error?.message || 'Failed to load travel requirements', 500);
  }
};

/**
 * GET /api/travel-requirements/destination?destination=ZM
 * All nationality-group rules for a destination (used by the viewer now that
 * the booking flow no longer asks for nationality).
 */
export const getDestination = async (req: Request, res: Response) => {
  try {
    const destination = String(req.query.destination || req.query.destinationCode || '').trim();
    if (!destination) return sendError(res, 'Destination is required', 400);
    const result = await getDestinationRequirements(destination);
    if (!result.ok) return sendError(res, result.error, 400);
    return sendSuccess(res, result.data);
  } catch (error: any) {
    return sendError(res, error?.message || 'Failed to load travel requirements', 500);
  }
};

/**
 * GET /api/travel-requirements/download?destination=ZM[&nationality=KE] — PDF.
 * With a nationality it returns that traveller's personalised sheet; without
 * one it returns the all-nationalities requirements for the destination.
 */
export const download = async (req: Request, res: Response) => {
  try {
    const nationality = String(req.query.nationality || req.query.nationalityCode || '').trim();
    const destination = String(req.query.destination || req.query.destinationCode || '').trim();
    if (!destination) {
      return sendError(res, 'Destination is required', 400);
    }
    if (!nationality) {
      const result = await getDestinationRequirements(destination);
      if (!result.ok) return sendError(res, result.error, 400);
      const pdf = await generateDestinationRequirementsPdf(result.data);
      const filename = `Katisha-Travel-Requirements-${result.data.destination.code}-all-nationalities.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', String(pdf.length));
      return res.send(pdf);
    }
    const result = await lookupRequirements(nationality, destination);
    if (!result.ok) return sendError(res, result.error, 400);
    const pdf = await generateTravelRequirementsPdf(result.data);
    const filename = `Katisha-Travel-Requirements-${result.data.nationality.code}-to-${result.data.destination.code}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(pdf.length));
    return res.send(pdf);
  } catch (error: any) {
    return sendError(res, error?.message || 'Failed to generate travel requirements PDF', 500);
  }
};

/** GET /api/travel-requirements/admin — full destination × group matrix. */
export const adminList = async (_req: Request, res: Response) => {
  try {
    return sendSuccess(res, await getAdminMatrix());
  } catch (error: any) {
    return sendError(res, error?.message || 'Failed to load travel requirements', 500);
  }
};

/** PUT /api/travel-requirements/admin — create/update an override for one cell. */
export const adminUpsert = async (req: Request, res: Response) => {
  try {
    const { destinationCode, group, ...payload } = req.body || {};
    if (!destinationCode || !group) {
      return sendError(res, 'Destination and nationality group are required', 400);
    }
    const result = await upsertOverride(
      String(destinationCode),
      String(group),
      payload,
      (req as AuthRequest).user?.userId,
    );
    if (!result.ok) return sendError(res, result.error, 400);
    return sendSuccess(res, result.data, 'Travel requirement saved');
  } catch (error: any) {
    if (error?.name === 'ValidationError') {
      return sendError(res, error.message || 'Invalid travel requirement', 400);
    }
    return sendError(res, error?.message || 'Failed to save travel requirement', 500);
  }
};

/** DELETE /api/travel-requirements/admin/:destinationCode/:group — reset to default. */
export const adminReset = async (req: Request, res: Response) => {
  try {
    const ok = await resetOverride(String(req.params.destinationCode), String(req.params.group));
    if (!ok) return sendError(res, 'Unknown destination or nationality group', 400);
    return sendSuccess(res, { reset: true }, 'Travel requirement reset to default');
  } catch (error: any) {
    return sendError(res, error?.message || 'Failed to reset travel requirement', 500);
  }
};
