import jwt from 'jsonwebtoken';
import { err } from '../utils/responses.js';

export function notFound(_req, res) {
  return err(res, 'Not found', 404);
}

export function errorHandler(error, _req, res, _next) {
  if (error instanceof SyntaxError && 'body' in error) return err(res, 'Invalid JSON request', 400);
  if (error instanceof jwt.TokenExpiredError || error instanceof jwt.JsonWebTokenError) return err(res, 'Invalid token', 401);
  if (error?.code === '23505') return err(res, 'A record with those details already exists', 409);
  if (error?.code === '23503' || error?.code === '23514') return err(res, 'The request conflicts with existing records', 422);
  if (error?.type === 'entity.too.large') return err(res, 'That upload is too large', 413);
  console.error('Unhandled API error', error);
  return err(res, 'Something went wrong on our side', 500);
}
