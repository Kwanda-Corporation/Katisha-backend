import { Response } from 'express';
import User from '../models/User';
import Route from '../models/Route';
import { AuthRequest } from '../middlewares/auth';

export const getUsers = async (req: AuthRequest, res: Response) => {
  try {
    const { role, agency } = req.query;
    const filter: any = {};
    if (role) filter.role = role;
    if (agency) filter.agency = agency;
    else if (req.user?.role === 'agency_admin') {
      filter.agency = req.user.agency;
    }
    const users = await User.find(filter).select('-password -refreshToken -resetPasswordToken -resetPasswordExpires -setupToken -setupTokenExpires');
    return res.json({ success: true, data: { users } });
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
