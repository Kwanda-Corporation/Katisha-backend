import { Response } from 'express';
import { AuthRequest } from '../middlewares/auth';
import { sendError, sendSuccess } from '../utils/response';
import BusLayout from '../models/BusLayout';
import { buildSeatLayout, seatLabelsOf, validateSeatLayout } from '../utils/seatLayout';
import { SYSTEM_LAYOUT_PRESETS } from '../services/SeatService';

function scopeFilter(req: AuthRequest): any {
  const roles = req.user?.roles?.length ? req.user.roles : [req.user?.role];
  const isSystem = roles.includes('system_admin');
  if (isSystem) return {};
  // Agency admins see their own templates plus the shared system presets.
  return { $or: [{ agency: req.user?.agency }, { isSystem: true }] };
}

/**
 * Resolves the layout payload from a request body, accepting either an explicit
 * `layout` JSON or a compact `config` the service expands via buildSeatLayout.
 */
function resolveLayoutPayload(body: any): { rows: any[]; totalSeats: number; config?: any } {
  if (body?.layout) {
    const v = validateSeatLayout(body.layout);
    if (!v.ok || !v.layout) throw new Error(v.error || 'Invalid layout');
    return { rows: v.layout.rows, totalSeats: v.totalSeats };
  }
  if (body?.config) {
    const {
      leftSeats = 2,
      rightSeats = 2,
      rows = 10,
      backRow = 0,
      labelPrefix = '',
      doorAfterRow = 0,
    } = body.config || {};
    const layout = buildSeatLayout({
      leftSeats: Number(leftSeats),
      rightSeats: Number(rightSeats),
      rows: Number(rows),
      backRow: Number(backRow),
      labelPrefix: String(labelPrefix || ''),
      doorAfterRow: Number(doorAfterRow || 0),
    });
    return {
      rows: layout.rows,
      totalSeats: seatLabelsOf(layout).length,
      config: {
        leftSeats: Number(leftSeats),
        rightSeats: Number(rightSeats),
        rowCount: Number(rows),
        backRow: Number(backRow),
        labelPrefix: String(labelPrefix || ''),
        doorAfterRow: Number(doorAfterRow || 0),
      },
    };
  }
  throw new Error('Provide either layout or config');
}

/** GET /api/v1/admin/bus-layouts */
export async function listBusLayouts(req: AuthRequest, res: Response) {
  try {
    const layouts = await BusLayout.find(scopeFilter(req)).sort({ isSystem: -1, createdAt: -1 });
    return sendSuccess(res, { layouts });
  } catch (err: any) {
    return sendError(res, err.message || 'Unable to list layouts', 500);
  }
}

/** GET /api/v1/admin/bus-layouts/presets */
export async function listPresets(_req: AuthRequest, res: Response) {
  return sendSuccess(res, {
    presets: SYSTEM_LAYOUT_PRESETS.map((p) => ({ name: p.name, description: p.description, config: p.config })),
  });
}

/** GET /api/v1/admin/bus-layouts/:id */
export async function getBusLayout(req: AuthRequest, res: Response) {
  try {
    const layout = await BusLayout.findOne({ _id: req.params.id, ...scopeFilter(req) });
    if (!layout) return sendError(res, 'Layout not found', 404);
    return sendSuccess(res, { layout });
  } catch (err: any) {
    return sendError(res, err.message || 'Unable to load layout', 500);
  }
}

/** POST /api/v1/admin/bus-layouts */
export async function createBusLayout(req: AuthRequest, res: Response) {
  try {
    const { name, description, isSystem } = req.body || {};
    if (!name?.trim()) return sendError(res, 'Layout name is required');
    let payload;
    try {
      payload = resolveLayoutPayload(req.body);
    } catch (e: any) {
      return sendError(res, e.message);
    }
    const roles = req.user?.roles?.length ? req.user.roles : [req.user?.role];
    const globalTemplate = roles.includes('system_admin') && isSystem === true;
    const layout = await BusLayout.create({
      name: name.trim(),
      description,
      agency: globalTemplate ? undefined : req.user?.agency,
      totalSeats: payload.totalSeats,
      rows: payload.rows,
      config: payload.config,
      isSystem: globalTemplate,
      isActive: true,
      createdBy: req.user?.userId,
    });
    return sendSuccess(res, { layout }, 'Layout created', 201);
  } catch (err: any) {
    return sendError(res, err.message || 'Unable to create layout', 500);
  }
}

/** PUT /api/v1/admin/bus-layouts/:id */
export async function updateBusLayout(req: AuthRequest, res: Response) {
  try {
    const layout = await BusLayout.findOne({ _id: req.params.id, ...scopeFilter(req) });
    if (!layout) return sendError(res, 'Layout not found', 404);
    if (layout.isSystem && !(req.user?.roles || []).includes('system_admin')) {
      return sendError(res, 'System templates can only be edited by a system admin', 403);
    }
    const { name, description, isActive } = req.body || {};
    if (name?.trim()) layout.name = name.trim();
    if (description !== undefined) layout.description = description;
    if (typeof isActive === 'boolean') layout.isActive = isActive;
    if (req.body?.layout || req.body?.config) {
      try {
        const payload = resolveLayoutPayload(req.body);
        layout.rows = payload.rows as any;
        layout.totalSeats = payload.totalSeats;
        if (payload.config) layout.config = payload.config;
      } catch (e: any) {
        return sendError(res, e.message);
      }
    }
    await layout.save();
    return sendSuccess(res, { layout }, 'Layout updated');
  } catch (err: any) {
    return sendError(res, err.message || 'Unable to update layout', 500);
  }
}

/** DELETE /api/v1/admin/bus-layouts/:id */
export async function deleteBusLayout(req: AuthRequest, res: Response) {
  try {
    const layout = await BusLayout.findOne({ _id: req.params.id, ...scopeFilter(req) });
    if (!layout) return sendError(res, 'Layout not found', 404);
    if (layout.isSystem) return sendError(res, 'System templates cannot be deleted', 403);
    // Soft delete keeps it referenced by historical trips without breaking them.
    layout.isActive = false;
    await layout.save();
    return sendSuccess(res, { layout }, 'Layout deactivated');
  } catch (err: any) {
    return sendError(res, err.message || 'Unable to delete layout', 500);
  }
}
