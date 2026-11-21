import { Response } from 'express';
import User from '../models/User';
import Route from '../models/Route';
import { AuthRequest } from '../middlewares/auth';

const SAFE_USER_FIELDS = '-password -refreshToken -resetPasswordToken -resetPasswordExpires -setupToken -setupTokenExpires';

/** Escapes user input before using it in a Mongo regex (search must not be a query injection). */
function regexEscape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const getUsers = async (req: AuthRequest, res: Response) => {
  try {
    const { role, agency, search, status } = req.query;
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;

    // Base filter excludes the role/status chips: role counts describe what is
    // available under the current search, not just the current page.
    const baseFilter: any = {};
    if (agency) baseFilter.agency = agency;
    else if (req.user?.role === 'agency_admin') baseFilter.agency = req.user.agency;

    if (status === 'active') baseFilter.isActive = true;
    else if (status === 'inactive' || status === 'suspended') baseFilter.isActive = false;

    if (typeof search === 'string' && search.trim()) {
      const expression = new RegExp(regexEscape(search.trim()), 'i');
      baseFilter.$or = [
        { name: expression },
        { email: expression },
        { username: expression },
        { phone: expression },
      ];
    }

    const filter: any = { ...baseFilter };
    if (role) filter.role = role;

    const [users, total, roleCounts] = await Promise.all([
      User.find(filter)
        .select(SAFE_USER_FIELDS)
        .populate('agency', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      User.countDocuments(filter),
      Promise.all(
        ['system_admin', 'agency_admin', 'agent', 'pickup_agent', 'promoter', 'user'].map(async (r) => ({
          role: r,
          count: await User.countDocuments({ ...baseFilter, role: r }),
        })),
      ),
    ]);

    return res.json({
      success: true,
      data: {
        users,
        pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
        roleCounts: roleCounts.reduce<Record<string, number>>((acc, item) => {
          acc[item.role] = item.count;
          return acc;
        }, {}),
      },
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const toggleUserStatus = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { isActive } = req.body;
    const user = await User.findById(id);
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });
    if (req.user?.role === 'agency_admin' && user.agency?.toString() !== req.user.agency?.toString()) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    user.isActive = isActive;
    await user.save();
    const sanitized: any = user.toObject();
    delete sanitized.password;
    delete sanitized.refreshToken;
    delete sanitized.resetPasswordToken;
    delete sanitized.resetPasswordExpires;
    delete sanitized.setupToken;
    delete sanitized.setupTokenExpires;
    return res.json({ success: true, data: { user: sanitized } });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const deleteUser = async (req: AuthRequest, res: Response) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });
    if (req.user?.role === 'agency_admin' && user.agency?.toString() !== req.user.agency?.toString()) {
      return res.status(403).json({ success: false, message: 'Cannot delete users outside your agency' });
    }
    if (req.user?.role === 'agency_admin' && user.role === 'system_admin') {
      return res.status(403).json({ success: false, message: 'Cannot delete system administrators' });
    }
    await User.findByIdAndDelete(req.params.id);
    return res.json({ success: true, data: null, message: 'User deleted successfully' });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const getAgentAssignedRoutes = async (req: AuthRequest, res: Response) => {
  try {
    const user = await User.findById(req.params.id)
      .populate('assignedRoutes', 'origin destination type status')
      .select('assignedRoutes name');
    if (!user) return res.status(404).json({ success: false, message: 'Agent not found' });
    if (req.user?.role === 'agency_admin' && user.agency?.toString() !== req.user.agency?.toString()) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    return res.json({ success: true, data: { assignedRoutes: user.assignedRoutes || [] } });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const updateAgentAssignedRoutes = async (req: AuthRequest, res: Response) => {
  try {
    const { routeIds } = req.body;
    if (!Array.isArray(routeIds)) {
      return res.status(400).json({ success: false, message: 'routeIds must be an array' });
    }
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ success: false, message: 'Agent not found' });
    if (user.role !== 'agent' && user.role !== 'pickup_agent') {
      return res.status(400).json({ success: false, message: 'User is not an agent' });
    }
    if (req.user?.role === 'agency_admin' && user.agency?.toString() !== req.user.agency?.toString()) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    if (routeIds.length > 0) {
      const validRoutes = await Route.find({ _id: { $in: routeIds }, status: 'active' }).select('_id');
      user.assignedRoutes = validRoutes.map(r => r._id);
    } else {
      user.assignedRoutes = [];
    }
    await user.save();
    const updated = await User.findById(user._id)
      .populate('assignedRoutes', 'origin destination type status')
      .select('assignedRoutes');
    return res.json({ success: true, data: { assignedRoutes: updated?.assignedRoutes || [] } });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
