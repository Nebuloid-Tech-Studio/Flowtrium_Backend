import jwt, { SignOptions } from 'jsonwebtoken';
import { JwtPayload } from '../types';

function requireSecret(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} must be set in the environment`);
  }
  return value;
}

const ACCESS_SECRET = requireSecret('JWT_ACCESS_SECRET');
const REFRESH_SECRET = requireSecret('JWT_REFRESH_SECRET');
const ACCESS_EXPIRY = (process.env.JWT_ACCESS_EXPIRY || '15m') as unknown as number;
const REFRESH_EXPIRY = (process.env.JWT_REFRESH_EXPIRY || '7d') as unknown as number;

export function generateAccessToken(payload: JwtPayload): string {
  return jwt.sign({ ...payload } as object, ACCESS_SECRET, { expiresIn: ACCESS_EXPIRY } as SignOptions);
}

export function generateRefreshToken(payload: JwtPayload): string {
  return jwt.sign({ ...payload } as object, REFRESH_SECRET, { expiresIn: REFRESH_EXPIRY } as SignOptions);
}

export function verifyAccessToken(token: string): JwtPayload {
  const decoded = jwt.verify(token, ACCESS_SECRET) as JwtPayload;
  return decoded;
}

export function verifyRefreshToken(token: string): JwtPayload {
  const decoded = jwt.verify(token, REFRESH_SECRET) as JwtPayload;
  return decoded;
}
