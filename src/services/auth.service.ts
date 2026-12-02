import { Types } from "mongoose";
import User from "../models/user.model";
import { RefreshTokenModel } from "../models/refreshToken.model";
import { createCrudService } from "./crud.service";
import { AppError } from "../utils/AppError";
import { signAccessToken, signRefreshToken, verifyRefreshToken } from "../utils/jwt";
import bcrypt from "bcryptjs";

const base = createCrudService(User, {
  defaultSort: "-createdAt",
  searchFields: ["name", "email"],
  allowedFilterFields: ["role", "restricted", "department"],
  defaultPopulate: [
    { path: "role", select: "name permissions" },
    { path: "department", select: "name" },
  ],
});

export const authService = {
  ...base,

  async registerUser(data: { email: string; password: string; name: string; roleId?: string; department?: string }) {
    const existing = await User.findOne({ email: data.email, deletedAt: { $exists: false } });
    if (existing) {
      throw new Error("Email already registered");
    }

    const user = await User.create({
      email: data.email,
      password: data.password,
      name: data.name,
      role: data.roleId,
      department: data.department,
      restricted: false,
    });

    const { accessToken, refreshToken } = await this.generateTokens(user);

    return {
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        department: user.department,
        restricted: user.restricted,
      },
      accessToken,
      refreshToken,
    };
  },

  async loginUser(data: { email: string; password: string }) {
    const user = await User.findOne({ email: data.email, deletedAt: { $exists: false } })
      .populate("role", "name permissions")
      .populate("department", "name")
      .lean();

    if (!user) {
      throw new Error("Invalid email or password");
    }

    if (user.restricted) {
      throw new Error("Your account is restricted. Please contact admin.");
    }

    const isMatch = await bcrypt.compare(data.password, user.password);
    if (!isMatch) {
      throw new Error("Invalid email or password");
    }

    const { accessToken, refreshToken } = await this.generateTokens(user);

    return {
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        department: user.department,
        restricted: user.restricted,
        profileImageUrl: user.profileImageUrl,
      },
      accessToken,
      refreshToken,
    };
  },

  async generateTokens(user: any) {
    const accessToken = signAccessToken({
      sub: user._id.toString(),
      email: user.email,
      role: user.role?.toString() || "",
    });

    const jti = new Types.ObjectId().toString();
    const refreshToken = signRefreshToken({
      sub: user._id.toString(),
      jti,
    });

    await RefreshTokenModel.create({
      user: user._id,
      token: refreshToken,
      jti,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });

    return { accessToken, refreshToken };
  },

  async me(userId: string) {
    const user = await User.findById(userId)
      .populate("role", "name permissions")
      .populate("department", "name")
      .lean();

    if (!user) {
      throw new Error("User not found");
    }

    return {
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      department: user.department,
      restricted: user.restricted,
      profileImageUrl: user.profileImageUrl,
    };
  },

  async rotateRefreshToken(refreshToken: string) {
    try {
      const payload = verifyRefreshToken(refreshToken) as any;
      const stored = await RefreshTokenModel.findOne({ jti: payload.jti, revoked: false }).lean();

      if (!stored) {
        throw new Error("Refresh token revoked or not found");
      }

      if (new Date(stored.expiresAt) < new Date()) {
        await RefreshTokenModel.findByIdAndUpdate(stored._id, { revoked: true });
        throw new Error("Refresh token expired");
      }

      const user = await User.findById(payload.sub).lean();
      if (!user) {
        throw new Error("User not found");
      }

      if (user.restricted) {
        throw new Error("User is inactive");
      }

      // revoke old refresh token
      stored.revoked = true;
      stored.replacedBy = new Types.ObjectId().toString();
      await RefreshTokenModel.findByIdAndUpdate(stored._id, { revoked: true, replacedBy: stored.replacedBy });

      // new tokens
      const { accessToken, refreshToken: newRefreshToken } = await this.generateTokens(user);

      return { accessToken, refreshToken: newRefreshToken };
    } catch (err) {
      throw new Error("Invalid refresh token");
    }
  },

  async logoutByRefreshToken(refreshToken?: string, userId?: string) {
    if (refreshToken) {
      try {
        const payload = verifyRefreshToken(refreshToken) as any;
        await RefreshTokenModel.findOneAndUpdate(
          { jti: payload.jti },
          { revoked: true },
        );
      } catch {
        // ignore
      }
    } else if (userId) {
      await RefreshTokenModel.updateMany(
        { user: userId, revoked: false },
        { revoked: true },
      );
    }
  },

  async requestPasswordReset(email: string) {
    const user = await User.findOne({ email, deletedAt: { $exists: false } });
    if (!user) {
      // Don't reveal if email exists
      return { ok: true };
    }

    // In a real app, you'd send an email with a reset token
    // For now, return a dev token
    const resetToken = new Types.ObjectId().toString();
    return { ok: true, resetToken: `dev-reset-${resetToken}` };
  },

  async resetPassword(token: string, password: string) {
    // In a real app, you'd verify the token and find the user
    // For now, this is a placeholder
    return { ok: true };
  },

  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    const user = await User.findById(userId);
    if (!user) {
      throw new Error("User not found");
    }

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) {
      throw new Error("Current password is incorrect");
    }

    user.password = newPassword;
    await user.save();

    // revoke all refresh tokens
    await RefreshTokenModel.updateMany(
      { user: userId, revoked: false },
      { revoked: true },
    );

    return { message: "Password changed successfully" };
  },
};

export const registerUser = authService.registerUser;
export const loginUser = authService.loginUser;
export const generateTokens = authService.generateTokens;
export const me = authService.me;
export const rotateRefreshToken = authService.rotateRefreshToken;
export const logoutByRefreshToken = authService.logoutByRefreshToken;
export const requestPasswordReset = authService.requestPasswordReset;
export const resetPassword = authService.resetPassword;
export const changePassword = authService.changePassword;

export type AuthService = typeof authService;