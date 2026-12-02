import jwt, { SignOptions } from "jsonwebtoken";
import config from "../config";

export interface AccessPayload {
  sub: string;
  email?: string;
  role?: string;
}

export interface RefreshPayload {
  sub: string;
  jti: string;
}

function getSignOptions(expiresIn: string): SignOptions {
  return { expiresIn: expiresIn as SignOptions["expiresIn"] };
}

export function signAccessToken(payload: AccessPayload) {
  return jwt.sign(payload, config.jwt.accessSecret, getSignOptions(config.jwt.accessExpiresIn));
}

export function signRefreshToken(payload: RefreshPayload) {
  return jwt.sign(payload, config.jwt.refreshSecret, getSignOptions(config.jwt.refreshExpiresIn));
}

export function verifyAccessToken(token: string) {
  return jwt.verify(token, config.jwt.accessSecret) as AccessPayload;
}

export function verifyRefreshToken(token: string) {
  return jwt.verify(token, config.jwt.refreshSecret) as RefreshPayload;
}